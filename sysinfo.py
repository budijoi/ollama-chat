"""Metrik sistem ringan (CPU, RAM, suhu) tanpa dependensi eksternal.

Hanya memakai API bawaan macOS lewat ctypes:
  - CPU  : Mach host_statistics(HOST_CPU_LOAD_INFO)
  - RAM  : Mach host_statistics64(HOST_VM_INFO64)
  - Suhu : AppleSMC via IOKit (tanpa sudo)

Di platform lain, snapshot() tetap berjalan dan mengembalikan nilai None.
"""

from __future__ import annotations

import ctypes
import ctypes.util
import os
import platform
import threading
import time

_LOCK = threading.Lock()
_prev_cpu = None          # ([ticks...], timestamp)
_total_mem = None
_smc = None               # dict berisi koneksi + daftar key
_smc_failed = False

# --------------------------------------------------------------------------
# Mach (CPU + RAM)
# --------------------------------------------------------------------------

HOST_CPU_LOAD_INFO = 3
HOST_VM_INFO64 = 4

CPU_STATE_USER = 0
CPU_STATE_SYSTEM = 1
CPU_STATE_IDLE = 2
CPU_STATE_NICE = 3


class _CpuLoad(ctypes.Structure):
    _fields_ = [("cpu_ticks", ctypes.c_uint32 * 4)]


class _VmStats64(ctypes.Structure):
    _fields_ = [
        ("free_count", ctypes.c_uint32),
        ("active_count", ctypes.c_uint32),
        ("inactive_count", ctypes.c_uint32),
        ("wire_count", ctypes.c_uint32),
        ("zero_fill_count", ctypes.c_uint64),
        ("reactivations", ctypes.c_uint64),
        ("pageins", ctypes.c_uint64),
        ("pageouts", ctypes.c_uint64),
        ("faults", ctypes.c_uint64),
        ("cow_faults", ctypes.c_uint64),
        ("lookups", ctypes.c_uint64),
        ("hits", ctypes.c_uint64),
        ("purges", ctypes.c_uint64),
        ("purgeable_count", ctypes.c_uint32),
        ("speculative_count", ctypes.c_uint32),
        ("decompressions", ctypes.c_uint64),
        ("compressions", ctypes.c_uint64),
        ("swapins", ctypes.c_uint32),
        ("swapouts", ctypes.c_uint32),
        ("compressor_page_count", ctypes.c_uint32),
        ("throttled_count", ctypes.c_uint32),
        ("external_page_count", ctypes.c_uint32),
        ("internal_page_count", ctypes.c_uint32),
        ("total_uncompressed_pages_in_compressor", ctypes.c_uint64),
    ]


def _load_libc():
    try:
        libc = ctypes.CDLL(ctypes.util.find_library("c") or "/usr/lib/libSystem.dylib")
    except OSError:
        return None
    libc.mach_host_self.restype = ctypes.c_uint32
    libc.mach_host_self.argtypes = []
    libc.host_statistics.restype = ctypes.c_int
    libc.host_statistics.argtypes = [
        ctypes.c_uint32, ctypes.c_int, ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)
    ]
    libc.host_statistics64.restype = ctypes.c_int
    libc.host_statistics64.argtypes = [
        ctypes.c_uint32, ctypes.c_int, ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)
    ]
    libc.host_page_size.restype = ctypes.c_int
    libc.host_page_size.argtypes = [ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32)]
    return libc


_LIBC = _load_libc() if platform.system() == "Darwin" else None


def _cpu_ticks():
    if _LIBC is None:
        return None
    info = _CpuLoad()
    count = ctypes.c_uint32(4)
    rc = _LIBC.host_statistics(
        _LIBC.mach_host_self(), HOST_CPU_LOAD_INFO,
        ctypes.byref(info), ctypes.byref(count),
    )
    if rc != 0:
        return None
    return list(info.cpu_ticks)


def _cpu_percent(sample_seconds=0.25):
    """Persentase CPU sejak panggilan sebelumnya (atau sampel singkat pertama kali)."""
    global _prev_cpu
    now = time.time()
    first = _cpu_ticks()
    if first is None:
        return None

    prev = _prev_cpu
    if prev is None:
        time.sleep(sample_seconds)
        prev = (first, now)
        first = _cpu_ticks()
        if first is None:
            return None

    prev_ticks = prev[0]
    delta = [max(0, a - b) for a, b in zip(first, prev_ticks)]
    total = sum(delta)
    _prev_cpu = (first, time.time())
    if total <= 0:
        return None
    busy = total - delta[CPU_STATE_IDLE]
    return round(busy * 100.0 / total, 1)


def _total_memory():
    global _total_mem
    if _total_mem is not None:
        return _total_mem
    try:
        if _LIBC is not None:
            value = ctypes.c_uint64(0)
            size = ctypes.c_size_t(ctypes.sizeof(value))
            _LIBC.sysctlbyname(
                b"hw.memsize", ctypes.byref(value), ctypes.byref(size), None, 0
            )
            if value.value:
                _total_mem = value.value
                return _total_mem
    except Exception:
        pass
    try:
        _total_mem = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (ValueError, OSError, AttributeError):
        _total_mem = 0
    return _total_mem


def _memory():
    total = _total_memory()
    if _LIBC is None or not total:
        return {"used": None, "total": total or None, "percent": None}

    stats = _VmStats64()
    count = ctypes.c_uint32(ctypes.sizeof(stats) // 4)
    host = _LIBC.mach_host_self()
    page = ctypes.c_uint32(0)
    _LIBC.host_page_size(host, ctypes.byref(page))
    rc = _LIBC.host_statistics64(
        host, HOST_VM_INFO64, ctypes.byref(stats), ctypes.byref(count)
    )
    if rc != 0 or not page.value:
        return {"used": None, "total": total, "percent": None}

    # Mirip "Memory Used" di Activity Monitor: aktif + wired + terkompresi.
    used = (stats.active_count + stats.wire_count + stats.compressor_page_count) * page.value
    used = min(used, total)
    return {
        "used": used,
        "total": total,
        "percent": round(used * 100.0 / total, 1),
    }


# --------------------------------------------------------------------------
# AppleSMC (suhu)
# --------------------------------------------------------------------------

class _SMCVers(ctypes.Structure):
    _fields_ = [
        ("major", ctypes.c_char), ("minor", ctypes.c_char),
        ("build", ctypes.c_char), ("reserved", ctypes.c_char),
        ("release", ctypes.c_uint16),
    ]


class _SMCLimit(ctypes.Structure):
    _fields_ = [
        ("version", ctypes.c_uint16), ("length", ctypes.c_uint16),
        ("cpuPLimit", ctypes.c_uint32), ("gpuPLimit", ctypes.c_uint32),
        ("memPLimit", ctypes.c_uint32),
    ]


class _SMCKeyInfo(ctypes.Structure):
    _fields_ = [
        ("dataSize", ctypes.c_uint32), ("dataType", ctypes.c_uint32),
        ("dataAttributes", ctypes.c_char),
    ]


class _SMCKeyData(ctypes.Structure):
    _fields_ = [
        ("key", ctypes.c_uint32),
        ("vers", _SMCVers),
        ("pLimitData", _SMCLimit),
        ("keyInfo", _SMCKeyInfo),
        ("result", ctypes.c_char),
        ("status", ctypes.c_char),
        ("data8", ctypes.c_char),
        ("data32", ctypes.c_uint32),
        ("bytes", ctypes.c_uint8 * 32),
    ]


SMC_READ_BYTES = 5
SMC_READ_KEY_INFO = 9
SMC_GET_KEY_BY_INDEX = 8


def _smc_open():
    """Buka koneksi AppleSMC sekali saja; object di-cache."""
    global _smc, _smc_failed
    if _smc is not None or _smc_failed:
        return _smc
    if platform.system() != "Darwin":
        _smc_failed = True
        return None

    try:
        iokit = ctypes.CDLL("/System/Library/Frameworks/IOKit.framework/IOKit")
        libc = ctypes.CDLL(ctypes.util.find_library("c") or "/usr/lib/libSystem.B.dylib")

        iokit.IOServiceMatching.restype = ctypes.c_void_p
        iokit.IOServiceMatching.argtypes = [ctypes.c_char_p]
        iokit.IOServiceGetMatchingService.restype = ctypes.c_uint32
        iokit.IOServiceGetMatchingService.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
        iokit.IOServiceOpen.restype = ctypes.c_int
        iokit.IOServiceOpen.argtypes = [
            ctypes.c_uint32, ctypes.c_uint32, ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32)
        ]
        iokit.IOConnectCallStructMethod.restype = ctypes.c_int
        iokit.IOConnectCallStructMethod.argtypes = [
            ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_size_t,
            ctypes.c_void_p, ctypes.POINTER(ctypes.c_size_t),
        ]

        task_self = ctypes.c_uint32.in_dll(libc, "mach_task_self_").value
        service = iokit.IOServiceGetMatchingService(0, iokit.IOServiceMatching(b"AppleSMC"))
        if not service:
            _smc_failed = True
            return None
        conn = ctypes.c_uint32(0)
        rc = iokit.IOServiceOpen(service, task_self, 0, ctypes.byref(conn))
        if rc != 0:
            _smc_failed = True
            return None
        _smc = {"iokit": iokit, "conn": conn.value, "keys": None}
        return _smc
    except Exception:
        _smc_failed = True
        return None


def _smc_call(handle, payload, data8, key="", data32=0):
    out = _SMCKeyData()
    payload.data8 = bytes([data8])
    if key:
        payload.key = int.from_bytes(key.encode("latin1"), "big")
    if data32:
        payload.data32 = data32
    size = ctypes.c_size_t(ctypes.sizeof(out))
    rc = handle["iokit"].IOConnectCallStructMethod(
        handle["conn"], 2, ctypes.byref(payload), ctypes.sizeof(payload),
        ctypes.byref(out), ctypes.byref(size),
    )
    if rc != 0 or out.result[0] != 0:
        return None
    return out


def _smc_key_info(handle, key):
    info = _smc_call(handle, _SMCKeyData(), SMC_READ_KEY_INFO, key=key)
    if info is None or info.keyInfo.dataSize == 0:
        return None
    return info.keyInfo


def _smc_read_float(handle, key):
    info = _smc_key_info(handle, key)
    if info is None:
        return None
    dtype = info.dataType.to_bytes(4, "big")
    if dtype != b"flt " or info.dataSize != 4:
        return None
    payload = _SMCKeyData()
    payload.key = int.from_bytes(key.encode("latin1"), "big")
    payload.keyInfo = info
    value = _smc_call(handle, payload, SMC_READ_BYTES)
    if value is None:
        return None
    raw = bytes(value.bytes[:4])
    return ctypes.c_float.from_buffer_copy(raw).value


def _smc_temp_keys(handle):
    """Kumpulkan key sensor suhu CPU (Tp*/Te*/TCM*) sekali saja."""
    if handle["keys"] is not None:
        return handle["keys"]

    keys = []
    info = _smc_key_info(handle, "#KEY")
    if info is not None:
        payload = _SMCKeyData()
        payload.key = int.from_bytes(b"#KEY", "big")
        payload.keyInfo = info
        value = _smc_call(handle, payload, SMC_READ_BYTES)
        if value is not None:
            count = int.from_bytes(bytes(value.bytes[:4]), "big")
            for index in range(min(count, 4096)):
                out = _smc_call(handle, _SMCKeyData(), SMC_GET_KEY_BY_INDEX, data32=index)
                if out is None:
                    continue
                name = out.key.to_bytes(4, "big").decode("latin1")
                if name.startswith(("Tp", "Te", "TCM")):
                    keys.append(name)
    handle["keys"] = keys
    return keys


def _temperature():
    handle = _smc_open()
    if handle is None:
        return None
    try:
        readings = []
        for key in _smc_temp_keys(handle):
            value = _smc_read_float(handle, key)
            if value is not None and 1.0 < value < 125.0:
                readings.append(value)
        if not readings:
            return None
        # Sensor terpanas mendekati suhu CPU sesungguhnya.
        return round(max(readings), 1)
    except Exception:
        return None


# --------------------------------------------------------------------------
# API publik
# --------------------------------------------------------------------------

def snapshot():
    """Ambil snapshot metrik sistem. Aman dipanggil berulang."""
    with _LOCK:
        cpu = None
        temp = None
        try:
            cpu = _cpu_percent()
        except Exception:
            cpu = None
        try:
            ram = _memory()
        except Exception:
            ram = {"used": None, "total": None, "percent": None}
        try:
            temp = _temperature()
        except Exception:
            temp = None

    try:
        load = [round(x, 2) for x in os.getloadavg()]
    except (OSError, AttributeError):
        load = None

    return {
        "cpu": cpu,
        "cores": os.cpu_count(),
        "ram": ram,
        "temp": temp,
        "load": load,
    }
