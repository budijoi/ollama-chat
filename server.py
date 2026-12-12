#!/usr/bin/env python3
"""
Ollama Web Client - server tanpa dependensi eksternal.

Fitur:
  - Deteksi model dari Ollama (/api/tags + /api/ps)
  - Proxy streaming chat (/api/chat)
  - Riwayat & sesi tersimpan di data/sessions.json
  - Upload dokumen (PDF, DOCX, XLSX, PPTX, ODT, teks/kode) + ekstraksi teks

Jalankan:  python3 server.py
Env:       PORT=8080  HOST=127.0.0.1  OLLAMA_HOST=http://127.0.0.1:11434
"""

import html as html_mod
import io
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
import zlib
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import sysinfo
import docgen

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DATA = ROOT / "data"
DATA.mkdir(exist_ok=True)
SESSIONS_FILE = DATA / "sessions.json"

OLLAMA = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").strip().rstrip("/")
if not OLLAMA.startswith("http"):
    OLLAMA = "http://" + OLLAMA
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8080"))

MAX_JSON_BODY = 32 * 1024 * 1024
MAX_UPLOAD = 25 * 1024 * 1024
MAX_FILE_CHARS = 120_000
MAX_SESSIONS = 500

SID_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")
STORE_LOCK = threading.Lock()

TEXT_EXT = {
    "txt", "text", "md", "markdown", "mdx", "rst", "adoc", "log", "csv", "tsv",
    "json", "jsonl", "ndjson", "yaml", "yml", "toml", "ini", "cfg", "conf", "env",
    "xml", "html", "htm", "xhtml", "css", "scss", "sass", "less", "svg",
    "js", "jsx", "mjs", "cjs", "ts", "tsx", "vue", "svelte", "php", "rb", "py",
    "pyi", "ipynb", "go", "rs", "java", "kt", "kts", "scala", "swift", "m", "mm",
    "c", "h", "cc", "cpp", "cxx", "hpp", "hh", "cs", "fs", "fsx", "lua", "pl",
    "r", "jl", "dart", "ex", "exs", "erl", "hrl", "clj", "cljs", "hs", "elm",
    "zig", "nim", "v", "sol", "asm", "s", "sh", "bash", "zsh", "fish", "ps1",
    "bat", "cmd", "sql", "graphql", "gql", "proto", "diff", "patch", "tex",
    "bib", "srt", "vtt", "sub", "properties", "gitignore", "dockerfile", "makefile",
    "gradle", "lock", "map", "webmanifest", "plist", "rtf",
}
OFFICE_EXT = {"pdf", "docx", "xlsx", "pptx", "odt", "odp", "ods"}
BLOCKED_EXT = {
    # gambar
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif",
    "avif", "ico", "psd", "raw", "cr2", "nef", "svgz",
    # audio
    "mp3", "wav", "ogg", "oga", "m4a", "aac", "flac", "opus", "wma", "aiff",
    "mid", "midi", "amr",
    # video
    "mp4", "m4v", "mkv", "webm", "avi", "mov", "wmv", "flv", "mpeg", "mpg",
    "3gp", "ts", "mts", "ogv",
}

os.makedirs(DATA, exist_ok=True)


# --------------------------------------------------------------------------
# Penyimpanan sesi
# --------------------------------------------------------------------------

def _empty_store():
    return {"sessions": []}


def load_store():
    if SESSIONS_FILE.exists():
        try:
            data = json.loads(SESSIONS_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("sessions"), list):
                return data
        except Exception as exc:  # noqa: BLE001
            print(f"[store] gagal membaca sessions.json: {exc}", file=sys.stderr)
    return _empty_store()


def save_store(store):
    store["sessions"] = sorted(
        store["sessions"], key=lambda s: s.get("updatedAt", 0), reverse=True
    )[:MAX_SESSIONS]
    tmp = SESSIONS_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(store, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, SESSIONS_FILE)


STORE = load_store()


# --------------------------------------------------------------------------
# Konfigurasi lokal (API key Gemini)
# --------------------------------------------------------------------------

CONFIG_FILE = DATA / "config.json"
CONFIG_LOCK = threading.Lock()


def load_config():
    if CONFIG_FILE.exists():
        try:
            data = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except Exception as exc:  # noqa: BLE001
            print(f"[config] gagal membaca config.json: {exc}", file=sys.stderr)
    return {}


def save_config(cfg):
    tmp = CONFIG_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, CONFIG_FILE)
    try:
        os.chmod(CONFIG_FILE, 0o600)
    except OSError:
        pass


CONFIG = load_config()


def gemini_key():
    """Kembalikan (key, sumber) tanpa pernah mengirim key ke browser."""
    key = str(CONFIG.get("geminiApiKey") or "").strip()
    if key:
        return key, "config"
    env = (os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or "").strip()
    if env:
        return env, "env"
    return "", None


def mask_key(key):
    if not key:
        return ""
    if len(key) <= 8:
        return "•" * len(key)
    return key[:4] + "…" + key[-4:]


GEMINI_API = os.environ.get(
    "GEMINI_API_BASE", "https://generativelanguage.googleapis.com/v1beta"
).strip().rstrip("/")
GEMINI_CACHE = {"key": None, "at": 0.0, "models": []}
GEMINI_CACHE_LOCK = threading.Lock()
GEMINI_CACHE_TTL = 300


class GeminiError(Exception):
    def __init__(self, message, status=None, invalid_key=False):
        super().__init__(message)
        self.status = status
        self.invalid_key = invalid_key


def gemini_open(path, key, payload=None, timeout=60, stream=False):
    data = None
    headers = {
        "Accept": "text/event-stream" if stream else "application/json",
        "x-goog-api-key": key,
    }
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(
        GEMINI_API + path, data=data, headers=headers, method="POST" if data else "GET"
    )
    return urllib.request.urlopen(req, timeout=timeout)


def gemini_http_error(exc):
    raw = ""
    try:
        raw = exc.read().decode("utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
    message = raw.strip()
    try:
        parsed = json.loads(raw)
        message = ((parsed.get("error") or {}).get("message") or message).strip()
    except Exception:  # noqa: BLE001
        pass
    code = getattr(exc, "code", None)
    invalid = code in (400, 401, 403) and (
        "api key" in message.lower() or "credential" in message.lower() or code in (401, 403)
    )
    return GeminiError(message or f"HTTP {code or 'error'} dari Gemini", code, invalid)


def gemini_hint(err):
    if err.invalid_key:
        return "Periksa API key Gemini di Pengaturan."
    if err.status == 404:
        return "Model Gemini tidak ditemukan. Pilih model lain."
    if err.status == 429:
        return "Kuota Gemini habis atau terlalu banyak permintaan. Coba lagi nanti."
    if err.status in (500, 502, 503, 504):
        return "Layanan Gemini sedang bermasalah. Coba lagi beberapa saat."
    return "Pastikan koneksi internet aktif dan API key Gemini valid."


def _gemini_model_sort(model):
    name = model["name"]
    latest = 0 if "latest" in name else 1
    nums = [int(x) for x in re.findall(r"\d+", name)[:3]]
    neg = tuple(-x for x in nums) + (0,) * (3 - len(nums))
    tier = 2 if "pro" in name else 1 if "lite" in name else 0
    return (latest, neg, tier, name)


def gemini_models(key, force=False):
    now = time.time()
    with GEMINI_CACHE_LOCK:
        if (
            not force
            and GEMINI_CACHE["key"] == key
            and GEMINI_CACHE["models"]
            and now - GEMINI_CACHE["at"] < GEMINI_CACHE_TTL
        ):
            return GEMINI_CACHE["models"]

    try:
        with gemini_open("/models?pageSize=1000", key, timeout=25) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as exc:
        raise gemini_http_error(exc) from None
    except Exception as exc:  # noqa: BLE001
        raise GeminiError(f"Tidak dapat terhubung ke Gemini: {exc}") from None

    models = []
    for item in data.get("models", []):
        if not isinstance(item, dict):
            continue
        methods = item.get("supportedGenerationMethods") or []
        if "generateContent" not in methods:
            continue
        name = str(item.get("name") or "").split("/")[-1].strip()
        low = name.lower()
        if not name or any(
            token in low
            for token in ("embedding", "aqa", "imagen", "veo", "tts", "native-audio", "live")
        ):
            continue
        models.append({
            "name": name,
            "displayName": item.get("displayName") or name,
            "description": item.get("description") or "",
            "inputTokenLimit": item.get("inputTokenLimit"),
            "outputTokenLimit": item.get("outputTokenLimit"),
        })
    models.sort(key=_gemini_model_sort)
    models = models[:80]

    with GEMINI_CACHE_LOCK:
        GEMINI_CACHE.update({"key": key, "at": now, "models": models})
    return models


# --------------------------------------------------------------------------
# Ekstraksi dokumen
# --------------------------------------------------------------------------

def _decode_text(raw):
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw[3:].decode("utf-8", errors="replace")
    if raw.startswith(b"\xff\xfe") or raw.startswith(b"\xfe\xff"):
        return raw.decode("utf-16", errors="replace")
    for enc in ("utf-8", "cp1252", "latin-1"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _pdf_unescape(raw):
    out = bytearray()
    i, n = 0, len(raw)
    while i < n:
        c = raw[i]
        if c == 0x5C and i + 1 < n:  # backslash
            nxt = raw[i + 1]
            escapes = {0x6E: 10, 0x72: 13, 0x74: 9, 0x62: 8, 0x66: 12,
                       0x28: 40, 0x29: 41, 0x5C: 92}
            if nxt in escapes:
                out.append(escapes[nxt])
                i += 2
                continue
            if 0x30 <= nxt <= 0x37:  # octal \ddd
                j = i + 1
                oct_digits = b""
                while j < n and len(oct_digits) < 3 and 0x30 <= raw[j] <= 0x37:
                    oct_digits += bytes([raw[j]])
                    j += 1
                try:
                    out.append(int(oct_digits, 8) & 0xFF)
                except ValueError:
                    pass
                i = j
                continue
            if nxt in (10, 13):  # line continuation
                i += 2
                continue
            out.append(nxt)
            i += 2
            continue
        out.append(c)
        i += 1
    return bytes(out).decode("latin-1", errors="replace")


def _pdf_stream_text(stream):
    parts = []
    buf = []

    def flush_buf():
        if buf:
            parts.append("".join(buf))
            buf.clear()

    token = re.compile(
        rb"\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>|\bT[dD]\b|\bT\*\b|\bTJ\b|\bTj\b|'|\""
    )
    for m in token.finditer(stream):
        tok = m.group(0)
        if tok.startswith(b"("):
            buf.append(_pdf_unescape(tok[1:-1]))
        elif tok.startswith(b"<"):
            hexstr = re.sub(rb"\s+", b"", tok[1:-1])
            if len(hexstr) % 2:
                hexstr += b"0"
            try:
                raw = bytes.fromhex(hexstr.decode("ascii"))
                if raw[:2] == b"\xfe\xff":
                    buf.append(raw.decode("utf-16-be", errors="replace"))
                else:
                    buf.append(raw.decode("latin-1", errors="replace"))
            except Exception:  # noqa: BLE001
                pass
        elif tok in (b"Tj", b"TJ", b"'", b'"'):
            if tok in (b"'", b'"'):
                flush_buf()
                parts.append("\n")
            else:
                flush_buf()
        elif tok in (b"Td", b"TD", b"T*"):
            flush_buf()
            parts.append("\n")
    flush_buf()
    return "".join(parts)


def _pdf_quality_text(text):
    """Buang baris hasil ekstraksi yang didominasi karakter kontrol/glyph acak."""
    kept = []
    for line in text.split("\n"):
        line = line.rstrip()
        if not line.strip():
            continue
        length = len(line)
        printable = sum(1 for ch in line if ch.isprintable() or ch == "\t")
        weird = sum(
            1 for ch in line
            if (ord(ch) < 32 and ch != "\t") or 0x7F <= ord(ch) <= 0x9F or ord(ch) == 0xFFFD
        )
        if printable / length < 0.92 or weird / length > 0.02:
            continue
        kept.append(line)
    return "\n".join(kept)


def extract_pdf(data):
    chunks = []
    streams = re.finditer(rb"stream\r?\n", data)
    for m in streams:
        start = m.end()
        end = data.find(b"endstream", start)
        if end == -1:
            continue

        # Lewati stream gambar/font: sering berisi byte acak yang menyerupai teks.
        dict_start = data.rfind(b"<<", max(0, m.start() - 8192), m.start())
        header = data[dict_start:m.start()] if dict_start != -1 else b""
        if re.search(rb"/(FontFile[23]?|Length1|Image)\b", header):
            continue
        if re.search(rb"/Subtype\s*/(Image|Type1C|CIDFontType0C|OpenType)\b", header):
            continue

        raw = data[start:end].rstrip(b"\r\n")
        decoded = None
        for candidate in (raw, raw.lstrip()):
            try:
                decoded = zlib.decompress(candidate)
                break
            except zlib.error:
                continue
        if decoded is None:
            try:
                decoded = zlib.decompressobj().decompress(raw)
            except zlib.error:
                decoded = raw if b"BT" in raw and b"ET" in raw else None
        if not decoded or b"BT" not in decoded:
            continue
        text = _pdf_quality_text(_pdf_stream_text(decoded))
        if text.strip():
            chunks.append(text)
    result = "\n".join(chunks)
    result = re.sub(r"[ \t]+\n", "\n", result)
    result = re.sub(r"[ \t]{3,}", "  ", result)
    result = "\n".join(
        line for line in result.split("\n")
        if not (len(line.strip()) <= 2 and any(ord(ch) > 127 for ch in line) and not re.search(r"[A-Za-z0-9]", line))
    )
    result = re.sub(r"\n{3,}", "\n\n", result)
    return result.strip()


W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def extract_docx(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        xml_parts = []
        for name in ["word/document.xml"] + sorted(
            n for n in names if re.match(r"word/(header|footer)\d*\.xml$", n)
        ):
            if name in names:
                xml_parts.append(z.read(name))
    out = []
    for xml in xml_parts:
        try:
            root = ET.fromstring(xml)
        except ET.ParseError:
            continue
        for el in root.iter():
            tag = el.tag
            if tag == W_NS + "t":
                out.append(el.text or "")
            elif tag == W_NS + "tab":
                out.append("\t")
            elif tag in (W_NS + "br", W_NS + "cr"):
                out.append("\n")
            elif tag == W_NS + "p":
                out.append("\n")
            elif tag == W_NS + "tc":
                out.append("\t")
    text = "".join(out)
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


S_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def extract_xlsx(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        shared = []
        if "xl/sharedStrings.xml" in names:
            try:
                root = ET.fromstring(z.read("xl/sharedStrings.xml"))
                for si in root.findall(S_NS + "si"):
                    shared.append("".join(t.text or "" for t in si.iter(S_NS + "t")))
            except ET.ParseError:
                pass
        sheets = sorted(
            (n for n in names if re.match(r"xl/worksheets/sheet\d+\.xml$", n)),
            key=lambda n: int(re.search(r"(\d+)", n.split("/")[-1]).group(1)),
        )
        out = []
        for idx, sheet in enumerate(sheets[:8]):
            out.append(f"--- Sheet {idx + 1} ---")
            try:
                root = ET.fromstring(z.read(sheet))
            except ET.ParseError:
                continue
            for row in root.iter(S_NS + "row"):
                cells = []
                for c in row.findall(S_NS + "c"):
                    t = c.get("t")
                    v = c.find(S_NS + "v")
                    inline = c.find(S_NS + "is")
                    val = ""
                    if t == "s" and v is not None:
                        try:
                            val = shared[int(v.text)]
                        except (ValueError, IndexError, TypeError):
                            val = ""
                    elif t == "inlineStr" and inline is not None:
                        val = "".join(x.text or "" for x in inline.iter(S_NS + "t"))
                    elif v is not None:
                        val = v.text or ""
                    cells.append(val)
                if any(cells):
                    out.append("\t".join(cells))
            out.append("")
    return "\n".join(out).strip()


A_NS = "{http://schemas.openxmlformats.org/drawingml/2006/main}"


def extract_pptx(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = [n for n in z.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n)]
        names.sort(key=lambda n: int(re.search(r"(\d+)", n.split("/")[-1]).group(1)))
        out = []
        for idx, name in enumerate(names):
            try:
                root = ET.fromstring(z.read(name))
            except ET.ParseError:
                continue
            out.append(f"--- Slide {idx + 1} ---")
            for p in root.iter(A_NS + "p"):
                line = "".join(t.text or "" for t in p.iter(A_NS + "t"))
                if line.strip():
                    out.append(line)
            out.append("")
    return "\n".join(out).strip()


T_NS = "{urn:oasis:names:tc:opendocument:xmlns:text:1.0}"


def extract_odf(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        target = "content.xml"
        if target not in names:
            return ""
        try:
            root = ET.fromstring(z.read(target))
        except ET.ParseError:
            return ""
    out = []
    for el in root.iter():
        if el.tag == T_NS + "p":
            out.append("\n")
            if el.text:
                out.append(el.text)
        elif el.tag == T_NS + "h":
            out.append("\n")
            if el.text:
                out.append(el.text)
        elif el.tag == T_NS + "tab":
            out.append("\t")
        elif el.tag == T_NS + "s":
            count = int(el.get(f"{T_NS}count", "1") or 1)
            out.append(" " * count)
        elif el.tag == T_NS + "line-break":
            out.append("\n")
    text = "".join(out)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def extract_html(raw):
    text = _decode_text(raw)
    text = re.sub(r"(?is)<(script|style|noscript|template)[^>]*>.*?</\1>", " ", text)
    text = re.sub(r"(?i)<br\s*/?>", "\n", text)
    text = re.sub(r"(?i)</(p|div|li|tr|h[1-6]|section|article|header|footer)>", "\n", text)
    text = re.sub(r"(?s)<[^>]+>", " ", text)
    text = html_mod.unescape(text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _is_probably_text(data):
    sample = data[:8192]
    if not sample:
        return True
    if b"\x00" in sample:
        return False
    try:
        sample.decode("utf-8")
        return True
    except UnicodeDecodeError:
        pass
    printable = sum(1 for b in sample if 32 <= b < 127 or b in (9, 10, 13))
    return printable / len(sample) > 0.9


def _looks_blocked_binary(data):
    head = data[:64]
    signatures = (
        b"\x89PNG", b"\xff\xd8\xff", b"GIF8", b"BM", b"II*\x00", b"MM\x00*",
        b"ID3", b"fLaC", b"OggS", b"RIFF", b"\x1aE\xdf\xa3", b"\x00\x00\x00",
    )
    if any(head.startswith(s) for s in signatures[:10]):
        # RIFF bisa WAV/WEBP/AVI, semuanya ditolak
        return True
    if len(head) >= 12 and head[4:8] == b"ftyp":
        return True
    return False


def extract_file(name, data):
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext in BLOCKED_EXT:
        raise ValueError("Gambar, audio, dan video tidak didukung. Unggah dokumen atau teks.")
    warnings = []

    if ext == "pdf":
        text = extract_pdf(data)
        if len(text) < 80:
            warnings.append(
                "Teks PDF sangat sedikit. Kemungkinan PDF hasil scan/gambar, sehingga perlu OCR."
            )
        kind = "PDF"
    elif ext == "docx":
        text = extract_docx(data)
        kind = "Word"
    elif ext == "xlsx":
        text = extract_xlsx(data)
        kind = "Excel"
    elif ext == "pptx":
        text = extract_pptx(data)
        kind = "PowerPoint"
    elif ext in {"odt", "odp", "ods"}:
        text = extract_odf(data)
        kind = ext.upper()
    elif ext in {"html", "htm", "xhtml"}:
        text = extract_html(data)
        kind = "HTML"
    elif ext in TEXT_EXT:
        text = _decode_text(data)
        kind = "Teks"
    elif _looks_blocked_binary(data):
        raise ValueError("Tipe file ini terdeteksi sebagai media/biner. Hanya dokumen dan teks yang didukung.")
    elif _is_probably_text(data):
        text = _decode_text(data)
        kind = "Teks"
    else:
        raise ValueError(
            f"Format .{ext or '?'} belum didukung. Gunakan PDF, DOCX, XLSX, PPTX, ODT, atau file teks/kode."
        )

    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{4,}", "\n\n\n", text).strip()
    truncated = False
    if len(text) > MAX_FILE_CHARS:
        text = text[:MAX_FILE_CHARS]
        truncated = True
        warnings.append(f"Teks dipotong pada {MAX_FILE_CHARS:,} karakter.")

    if not text.strip():
        raise ValueError("Tidak ada teks yang bisa diekstrak dari file ini.")

    return {
        "name": name,
        "kind": kind,
        "chars": len(text),
        "text": text,
        "truncated": truncated,
        "warning": " ".join(warnings) if warnings else None,
    }


# --------------------------------------------------------------------------
# Util HTTP
# --------------------------------------------------------------------------

def sanitize_name(name):
    base = os.path.basename((name or "").strip()) or "file"
    base = re.sub(r"[^\w.\-()+\[\] ]+", "_", base, flags=re.UNICODE)
    base = base.strip("._ ") or "file"
    return base[:140]


def ollama_get(path, timeout=4.0):
    req = urllib.request.Request(OLLAMA + path, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def fetch_status():
    status = {"online": False, "version": None, "models": [], "error": None}
    try:
        tags = ollama_get("/api/tags")
        status["online"] = True
        models = []
        loaded = {}
        try:
            ps = ollama_get("/api/ps", timeout=3.0)
            for m in ps.get("models", []):
                loaded[m.get("name") or m.get("model")] = True
        except Exception:  # noqa: BLE001
            pass
        for m in tags.get("models", []):
            details = m.get("details") or {}
            models.append({
                "name": m.get("name"),
                "model": m.get("model") or m.get("name"),
                "size": m.get("size"),
                "modifiedAt": m.get("modified_at"),
                "family": details.get("family"),
                "families": details.get("families") or [],
                "parameters": details.get("parameter_size"),
                "quantization": details.get("quantization_level"),
                "contextLength": details.get("context_length"),
                "capabilities": m.get("capabilities") or [],
                "loaded": bool(loaded.get(m.get("name")) or loaded.get(m.get("model"))),
            })
        models.sort(key=lambda x: (x.get("name") or "").lower())
        status["models"] = models
        try:
            version = ollama_get("/api/version", timeout=3.0)
            status["version"] = version.get("version")
        except Exception:  # noqa: BLE001
            pass
    except urllib.error.URLError as exc:
        status["error"] = f"Tidak dapat terhubung ke {OLLAMA}: {getattr(exc, 'reason', exc)}"
    except Exception as exc:  # noqa: BLE001
        status["error"] = str(exc)
    return status


# --------------------------------------------------------------------------
# HTTP handler
# --------------------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "OllamaChat/1.0"

    # ---------- logging ringan ----------
    def log_message(self, fmt, *args):  # noqa: A003
        if os.environ.get("OLLAMA_CHAT_QUIET"):
            return
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def handle_one_request(self):
        # Koneksi keep-alive yang ditutup browser bukan error bagi kami.
        try:
            super().handle_one_request()
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    # ---------- helpers ----------
    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send_error_json(self, message, status=400, **extra):
        payload = {"error": message}
        payload.update(extra)
        self.send_json(payload, status=status)

    def read_body(self, limit=MAX_JSON_BODY):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return b""
        if length > limit:
            raise ValueError(f"Body terlalu besar (maks {limit // (1024 * 1024)} MB).")
        return self.rfile.read(length)

    def read_json(self):
        raw = self.read_body()
        if not raw:
            return {}
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValueError("JSON tidak valid.")
        if not isinstance(data, dict):
            raise ValueError("Body harus berupa objek JSON.")
        return data

    def serve_static(self, path):
        if path in ("/", ""):
            path = "/index.html"
        rel = path.lstrip("/")
        try:
            fp = (STATIC / rel).resolve()
            fp.relative_to(STATIC.resolve())
        except (ValueError, OSError):
            self.send_error_json("Tidak ditemukan.", 404)
            return
        if not fp.is_file():
            self.send_error_json("Tidak ditemukan.", 404)
            return
        ext = fp.suffix.lower()
        mime = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".svg": "image/svg+xml",
            ".png": "image/png",
            ".woff2": "font/woff2",
            ".ico": "image/x-icon",
            ".txt": "text/plain; charset=utf-8",
        }.get(ext, "application/octet-stream")
        try:
            body = fp.read_bytes()
        except OSError:
            self.send_error_json("Gagal membaca file.", 500)
            return
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    # ---------- routes ----------
    def do_OPTIONS(self):  # noqa: N802
        self.send_response(204)
        self.send_header("Allow", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/status":
            return self.send_json(fetch_status())
        if path == "/api/system":
            return self.send_json(sysinfo.snapshot())
        if path == "/api/gemini/models":
            query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            return self.handle_gemini_models(force=query.get("refresh", ["0"])[0] == "1")
        if path == "/api/sessions":
            with STORE_LOCK:
                return self.send_json({"sessions": STORE["sessions"]})
        if path.startswith("/api/"):
            return self.send_error_json("Endpoint tidak ditemukan.", 404)
        return self.serve_static(path)

    def do_POST(self):  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/chat":
            return self.handle_chat()
        if path == "/api/gemini/chat":
            return self.handle_gemini_chat()
        if path == "/api/gemini/config":
            return self.handle_gemini_config()
        if path == "/api/upload":
            return self.handle_upload()
        if path == "/api/export-doc":
            return self.handle_export_doc()
        if path == "/api/preview/open":
            return self.handle_preview_open()
        if path == "/api/models/pull":
            return self.handle_pull()
        return self.send_error_json("Endpoint tidak ditemukan.", 404)

    def do_PUT(self):  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        m = re.match(r"^/api/sessions/([^/]+)$", path)
        if not m:
            return self.send_error_json("Endpoint tidak ditemukan.", 404)
        sid = m.group(1)
        if not SID_RE.match(sid):
            return self.send_error_json("ID sesi tidak valid.", 400)
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(str(exc), 400)
        return self.save_session(sid, data)

    def do_DELETE(self):  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/sessions":
            with STORE_LOCK:
                STORE["sessions"] = []
                save_store(STORE)
            return self.send_json({"ok": True})
        if path == "/api/gemini/config":
            return self.handle_gemini_clear()
        m = re.match(r"^/api/sessions/([^/]+)$", path)
        if not m:
            return self.send_error_json("Endpoint tidak ditemukan.", 404)
        sid = m.group(1)
        if not SID_RE.match(sid):
            return self.send_error_json("ID sesi tidak valid.", 400)
        with STORE_LOCK:
            before = len(STORE["sessions"])
            STORE["sessions"] = [s for s in STORE["sessions"] if s.get("id") != sid]
            save_store(STORE)
        return self.send_json({"ok": True, "removed": before - len(STORE["sessions"])})

    # ---------- sesi ----------
    def save_session(self, sid, data):
        title = str(data.get("title") or "Percakapan baru")[:160]
        model = str(data.get("model") or "")[:200]
        provider = "gemini" if data.get("provider") == "gemini" else "ollama"
        messages = data.get("messages")
        if not isinstance(messages, list):
            return self.send_error_json("messages harus berupa array.", 400)
        clean = []
        for msg in messages[:1500]:
            if not isinstance(msg, dict):
                continue
            role = msg.get("role")
            if role not in ("user", "assistant", "system"):
                continue
            content = msg.get("content")
            if not isinstance(content, str):
                content = ""
            item = {
                "role": role,
                "content": content[:400_000],
                "ts": msg.get("ts") or int(time.time() * 1000),
            }
            for key in ("attachments", "stats", "model", "thinking", "error"):
                if key in msg:
                    item[key] = msg[key]
            clean.append(item)
        now = int(time.time() * 1000)
        created = data.get("createdAt") or now
        session = {
            "id": sid,
            "title": title,
            "model": model,
            "provider": provider,
            "messages": clean,
            "createdAt": int(created) if isinstance(created, (int, float)) else now,
            "updatedAt": now,
        }
        with STORE_LOCK:
            STORE["sessions"] = [s for s in STORE["sessions"] if s.get("id") != sid]
            STORE["sessions"].append(session)
            save_store(STORE)
        return self.send_json({"ok": True, "session": session})

    # ---------- upload ----------
    def handle_upload(self):
        raw_name = self.headers.get("X-Filename") or "file.txt"
        try:
            name = sanitize_name(urllib.parse.unquote(raw_name))
        except Exception:  # noqa: BLE001
            name = "file.txt"
        try:
            data = self.read_body(limit=MAX_UPLOAD)
        except ValueError as exc:
            return self.send_error_json(str(exc), 413)
        if not data:
            return self.send_error_json("File kosong.", 400)
        try:
            result = extract_file(name, data)
        except ValueError as exc:
            return self.send_error_json(str(exc), 415)
        except Exception as exc:  # noqa: BLE001
            return self.send_error_json(f"Gagal membaca file: {exc}", 422)
        result["bytes"] = len(data)
        return self.send_json(result)

    # ---------- buat dokumen ----------
    def handle_export_doc(self):
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(str(exc), 400)
        content = data.get("content")
        if not isinstance(content, str) or not content.strip():
            return self.send_error_json("Isi dokumen kosong.", 400)
        filename = data.get("filename") or "dokumen.txt"
        try:
            blob, mime, name, kind = docgen.export_document(filename, content)
        except Exception as exc:  # noqa: BLE001
            return self.send_error_json(f"Gagal membuat dokumen: {exc}", 500)

        quoted = urllib.parse.quote(name)
        fallback = name.encode("ascii", "ignore").decode() or "dokumen"
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(blob)))
        self.send_header(
            "Content-Disposition",
            'attachment; filename="%s"; filename*=UTF-8\'\'%s' % (fallback, quoted),
        )
        self.send_header("X-Doc-Kind", kind)
        self.send_header("X-Filename", urllib.parse.quote(name))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(blob)
        except (BrokenPipeError, ConnectionResetError):
            pass

    # ---------- pratinjau HTML di browser default ----------
    def handle_preview_open(self):
        """Tulis HTML ke data/preview/ lalu buka dengan aplikasi default sistem.

        Server berjalan lokal di mesin pengguna; ini setara membuka file dari
        Finder. Hanya menerima HTML, nama file disanitasi, ukuran dibatasi.
        """
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(str(exc), 400)
        content = data.get("content")
        if not isinstance(content, str) or not content.strip():
            return self.send_error_json("Isi HTML kosong.", 400)
        if len(content) > docgen.MAX_DOC_CHARS:
            return self.send_error_json("Isi HTML terlalu besar.", 413)
        name = docgen.sanitize_filename(data.get("filename") or "pratinjau.html")
        if not name.lower().endswith((".html", ".htm")):
            name = name.rsplit(".", 1)[0] + ".html"
        preview_dir = DATA / "preview"
        preview_dir.mkdir(parents=True, exist_ok=True)
        path = preview_dir / name
        try:
            path.write_text(content, encoding="utf-8")
        except OSError as exc:
            return self.send_error_json(f"Gagal menulis file pratinjau: {exc}", 500)

        if sys.platform == "darwin":
            opener = ["open", str(path)]
        elif sys.platform.startswith("linux"):
            opener = ["xdg-open", str(path)]
        elif sys.platform.startswith("win"):
            opener = ["cmd", "/c", "start", "", str(path)]
        else:
            return self.send_error_json("Platform tidak mendukung membuka pratinjau.", 501)
        try:
            subprocess.Popen(
                opener,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                stdin=subprocess.DEVNULL,
            )
        except OSError as exc:
            return self.send_error_json(f"Gagal membuka browser default: {exc}", 500)
        return self.send_json({"ok": True, "name": name})

    # ---------- pull model ----------
    def handle_pull(self):
        try:
            body = self.read_json()
        except ValueError as exc:
            return self.send_error_json(str(exc), 400)
        model = str(body.get("model") or "").strip()
        if not model or len(model) > 200:
            return self.send_error_json("Nama model tidak valid.", 400)
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        payload = json.dumps({"model": model, "stream": True}).encode()
        req = urllib.request.Request(
            OLLAMA + "/api/pull",
            data=payload,
            headers={"Content-Type": "application/json", "Accept": "application/x-ndjson"},
            method="POST",
        )
        try:
            upstream = urllib.request.urlopen(req, timeout=1800)
        except urllib.error.HTTPError as exc:
            err = exc.read().decode("utf-8", errors="replace")
            try:
                err = json.loads(err).get("error", err)
            except Exception:  # noqa: BLE001
                pass
            self.write_chunk(json.dumps({"error": err}).encode() + b"\n")
            self.finish_chunks()
            return
        except Exception as exc:  # noqa: BLE001
            self.write_chunk(json.dumps({"error": f"Gagal menarik model: {exc}"}).encode() + b"\n")
            self.finish_chunks()
            return
        try:
            while True:
                line = upstream.readline()
                if not line:
                    break
                self.write_chunk(line)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            try:
                upstream.close()
            except Exception:  # noqa: BLE001
                pass
        self.finish_chunks()

    # ---------- chat streaming ----------
    def handle_chat(self):
        try:
            body = self.read_json()
        except ValueError as exc:
            return self.send_error_json(str(exc), 400)
        model = str(body.get("model") or "").strip()
        if not model:
            return self.send_error_json("Model belum dipilih.", 400)
        messages = body.get("messages")
        if not isinstance(messages, list) or not messages:
            return self.send_error_json("messages wajib diisi.", 400)
        clean = []
        for msg in messages[-200:]:
            if not isinstance(msg, dict):
                continue
            role = msg.get("role")
            if role not in ("user", "assistant", "system"):
                continue
            content = msg.get("content")
            if not isinstance(content, str):
                continue
            if not content.strip():
                continue
            item = {"role": role, "content": content[:400_000]}
            if isinstance(msg.get("images"), list):
                item["images"] = msg["images"]
            clean.append(item)
        if not clean:
            return self.send_error_json("Tidak ada pesan yang valid.", 400)

        options = {}
        raw_options = body.get("options")
        allowed = {"temperature", "top_p", "top_k", "num_ctx", "num_predict",
                   "seed", "repeat_penalty", "presence_penalty", "frequency_penalty"}
        if isinstance(raw_options, dict):
            for key, val in raw_options.items():
                if key in allowed and isinstance(val, (int, float)) and not isinstance(val, bool):
                    options[key] = val
        system = body.get("system")
        if isinstance(system, str) and system.strip() and not any(m["role"] == "system" for m in clean):
            clean.insert(0, {"role": "system", "content": system.strip()[:20_000]})

        payload = {"model": model, "messages": clean, "stream": True}
        if options:
            payload["options"] = options
        if body.get("keep_alive"):
            payload["keep_alive"] = str(body["keep_alive"])[:20]

        req = urllib.request.Request(
            OLLAMA + "/api/chat",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "Accept": "application/x-ndjson"},
            method="POST",
        )
        try:
            upstream = urllib.request.urlopen(req, timeout=1800)
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="replace")
            message = raw
            try:
                message = json.loads(raw).get("error") or raw
            except Exception:  # noqa: BLE001
                pass
            return self.send_error_json(
                message, status=502, hint="Pastikan model tersedia (ollama list)."
            )
        except Exception as exc:  # noqa: BLE001
            return self.send_error_json(
                f"Tidak dapat terhubung ke Ollama: {exc}",
                status=503,
                hint=f"Jalankan `ollama serve` dan pastikan alamat {OLLAMA} benar.",
                offline=True,
            )

        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        try:
            while True:
                line = upstream.readline()
                if not line:
                    break
                if not line.endswith(b"\n"):
                    line += b"\n"
                self.write_chunk(line)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            try:
                upstream.close()
            except Exception:  # noqa: BLE001
                pass
        self.finish_chunks()

    # ---------- Gemini ----------
    def handle_gemini_models(self, force=False):
        key, source = gemini_key()
        payload = {
            "configured": bool(key),
            "source": source,
            "keyPreview": mask_key(key),
            "models": [],
        }
        if not key:
            return self.send_json(payload)
        try:
            models = gemini_models(key, force=force)
        except GeminiError as exc:
            payload["error"] = str(exc)
            payload["invalidKey"] = exc.invalid_key
            payload["hint"] = gemini_hint(exc)
            status = 401 if exc.invalid_key else 429 if exc.status == 429 else 502
            return self.send_json(payload, status=status)
        payload["models"] = models
        if not models:
            payload["error"] = "Tidak ada model Gemini yang bisa dipakai dengan API key ini."
        return self.send_json(payload)

    def handle_gemini_config(self):
        try:
            body = self.read_json()
        except ValueError as exc:
            return self.send_error_json(str(exc), 400)
        key = str(body.get("apiKey") or "").strip()
        if len(key) < 20 or any(ch.isspace() for ch in key):
            return self.send_error_json(
                "API key Gemini tidak valid. Tempelkan key lengkap dari Google AI Studio.",
                400,
            )
        try:
            models = gemini_models(key, force=True)
        except GeminiError as exc:
            status = 401 if exc.invalid_key else 429 if exc.status == 429 else 502
            return self.send_error_json(
                str(exc), status, hint=gemini_hint(exc), invalidKey=exc.invalid_key
            )
        with CONFIG_LOCK:
            CONFIG["geminiApiKey"] = key
            save_config(dict(CONFIG))
        return self.send_json({
            "ok": True,
            "configured": True,
            "source": "config",
            "keyPreview": mask_key(key),
            "models": models,
        })

    def handle_gemini_clear(self):
        with CONFIG_LOCK:
            CONFIG.pop("geminiApiKey", None)
            save_config(dict(CONFIG))
        with GEMINI_CACHE_LOCK:
            GEMINI_CACHE.update({"key": None, "at": 0.0, "models": []})
        key, source = gemini_key()
        return self.send_json({
            "ok": True,
            "configured": bool(key),
            "source": source,
            "keyPreview": mask_key(key),
            "models": [],
        })

    def handle_gemini_chat(self):
        try:
            body = self.read_json()
        except ValueError as exc:
            return self.send_error_json(str(exc), 400)

        key, _source = gemini_key()
        if not key:
            return self.send_error_json(
                "API key Gemini belum diatur.", 401,
                hint="Buka Pengaturan lalu tambahkan API key Gemini.",
                invalidKey=True,
            )

        model = str(body.get("model") or "").strip()
        if model.startswith("models/"):
            model = model[7:]
        if not re.match(r"^[A-Za-z0-9._-]{2,120}$", model):
            return self.send_error_json("Model Gemini tidak valid.", 400)

        messages = body.get("messages")
        if not isinstance(messages, list) or not messages:
            return self.send_error_json("messages wajib diisi.", 400)

        contents = []
        system_parts = []
        system = body.get("system")
        if isinstance(system, str) and system.strip():
            system_parts.append(system.strip()[:20_000])

        for msg in messages[-200:]:
            if not isinstance(msg, dict):
                continue
            role = msg.get("role")
            content = msg.get("content")
            if not isinstance(content, str) or not content.strip():
                continue
            text = content[:400_000]
            if role == "system":
                system_parts.append(text[:20_000])
                continue
            if role not in ("user", "assistant"):
                continue
            g_role = "model" if role == "assistant" else "user"
            if contents and contents[-1]["role"] == g_role:
                contents[-1]["parts"].append({"text": text})
            else:
                contents.append({"role": g_role, "parts": [{"text": text}]})

        if not contents:
            return self.send_error_json("Tidak ada pesan yang valid.", 400)

        payload = {"contents": contents}
        if system_parts:
            payload["systemInstruction"] = {
                "parts": [{"text": "\n\n".join(system_parts)}]
            }

        generation = {}
        options = body.get("options") if isinstance(body.get("options"), dict) else {}
        temperature = options.get("temperature")
        if isinstance(temperature, (int, float)) and not isinstance(temperature, bool):
            generation["temperature"] = max(0.0, min(2.0, float(temperature)))
        top_p = options.get("top_p")
        if isinstance(top_p, (int, float)) and not isinstance(top_p, bool):
            generation["topP"] = max(0.0, min(1.0, float(top_p)))
        max_tokens = options.get("num_predict") or body.get("maxOutputTokens")
        if isinstance(max_tokens, (int, float)) and not isinstance(max_tokens, bool) and max_tokens > 0:
            generation["maxOutputTokens"] = min(65536, int(max_tokens))
        if generation:
            payload["generationConfig"] = generation

        path = f"/models/{urllib.parse.quote(model, safe='._-')}:streamGenerateContent?alt=sse"
        try:
            upstream = gemini_open(path, key, payload, timeout=1800, stream=True)
        except urllib.error.HTTPError as exc:
            err = gemini_http_error(exc)
            status = 401 if err.invalid_key else 429 if err.status == 429 else 502
            return self.send_error_json(
                str(err), status, hint=gemini_hint(err), invalidKey=err.invalid_key
            )
        except Exception as exc:  # noqa: BLE001
            return self.send_error_json(
                f"Tidak dapat terhubung ke Gemini: {exc}", 503,
                hint="Periksa koneksi internet lalu coba lagi.",
            )

        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

        started = time.time()
        first_token = None
        usage = {}
        finish_reason = None
        block_reason = None
        got_content = False
        error_sent = False

        try:
            while True:
                line = upstream.readline()
                if not line:
                    break
                stripped = line.strip()
                if not stripped.startswith(b"data:"):
                    continue
                raw = stripped[5:].strip()
                if not raw or raw == b"[DONE]":
                    continue
                try:
                    item = json.loads(raw.decode("utf-8", errors="replace"))
                except json.JSONDecodeError:
                    continue
                if item.get("error"):
                    message = (item["error"] or {}).get("message") or "Gemini mengembalikan kesalahan."
                    self.write_chunk(
                        (json.dumps({"error": message}, ensure_ascii=False) + "\n").encode("utf-8")
                    )
                    error_sent = True
                    break
                usage = item.get("usageMetadata") or usage
                feedback = item.get("promptFeedback") or {}
                if feedback.get("blockReason"):
                    block_reason = feedback.get("blockReasonMessage") or feedback.get("blockReason")
                candidates = item.get("candidates") or []
                if not candidates:
                    continue
                candidate = candidates[0] or {}
                finish_reason = candidate.get("finishReason") or finish_reason
                parts = (candidate.get("content") or {}).get("parts") or []
                text_out = []
                think_out = []
                for part in parts:
                    if not isinstance(part, dict):
                        continue
                    piece = part.get("text")
                    if not isinstance(piece, str) or not piece:
                        continue
                    if part.get("thought"):
                        think_out.append(piece)
                    else:
                        text_out.append(piece)
                if not text_out and not think_out:
                    continue
                if first_token is None:
                    first_token = time.time()
                got_content = True
                message = {}
                if text_out:
                    message["content"] = "".join(text_out)
                if think_out:
                    message["thinking"] = "".join(think_out)
                event = {"message": message, "model": model, "done": False}
                self.write_chunk(
                    (json.dumps(event, ensure_ascii=False) + "\n").encode("utf-8")
                )
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:  # noqa: BLE001
            if not error_sent:
                try:
                    self.write_chunk(
                        (json.dumps({"error": f"Koneksi Gemini terputus: {exc}"}, ensure_ascii=False) + "\n").encode("utf-8")
                    )
                except (BrokenPipeError, ConnectionResetError, OSError):
                    pass
        finally:
            try:
                upstream.close()
            except Exception:  # noqa: BLE001
                pass

        if not error_sent and not got_content:
            if block_reason:
                message = f"Permintaan diblokir oleh filter keamanan Gemini ({block_reason})."
            elif finish_reason:
                message = f"Gemini tidak mengembalikan konten (alasan: {finish_reason})."
            else:
                message = "Gemini tidak mengembalikan konten."
            try:
                self.write_chunk(
                    (json.dumps({"error": message}, ensure_ascii=False) + "\n").encode("utf-8")
                )
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass

        if not error_sent and got_content:
            ended = time.time()
            prompt_tokens = int(usage.get("promptTokenCount") or 0)
            candidate_tokens = int(usage.get("candidatesTokenCount") or 0)
            thought_tokens = int(usage.get("thoughtsTokenCount") or 0)
            total_tokens = int(usage.get("totalTokenCount") or 0)
            eval_tokens = candidate_tokens + thought_tokens
            if not eval_tokens and total_tokens:
                eval_tokens = max(0, total_tokens - prompt_tokens)
            eval_ns = int(max(0.0, ended - (first_token or started)) * 1e9) if eval_tokens else 0
            done = {
                "model": model,
                "done": True,
                "eval_count": eval_tokens,
                "prompt_eval_count": prompt_tokens,
                "eval_duration": eval_ns,
                "total_duration": int(max(0.0, ended - started) * 1e9),
            }
            if finish_reason:
                done["finish_reason"] = finish_reason
            try:
                self.write_chunk(
                    (json.dumps(done, ensure_ascii=False) + "\n").encode("utf-8")
                )
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass

        self.finish_chunks()

    # ---------- chunked helpers ----------
    def write_chunk(self, data):
        if not data:
            return
        self.wfile.write(b"%x\r\n" % len(data) + data + b"\r\n")
        self.wfile.flush()

    def finish_chunks(self):
        try:
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass


def main():
    if not STATIC.exists():
        print("Folder static/ tidak ditemukan.", file=sys.stderr)
        sys.exit(1)
    print("┌────────────────────────────────────────────┐")
    print("│  Ollama Web Client                         │")
    print("└────────────────────────────────────────────┘")
    print(f"  URL lokal : http://{HOST}:{PORT}")
    print(f"  Ollama    : {OLLAMA}")
    print(f"  Data      : {SESSIONS_FILE}")
    print("  Hentikan  : Ctrl+C\n")
    try:
        httpd = ThreadingHTTPServer((HOST, PORT), Handler)
        httpd.daemon_threads = True
        httpd.serve_forever()
    except OSError as exc:
        print(f"Gagal membuka port {PORT}: {exc}", file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print("\nSampai jumpa.")


if __name__ == "__main__":
    main()
