# Ollama Chat — Web Client Lokal

Web client ringan untuk [Ollama](https://ollama.com) dengan tampilan mirip ChatGPT/Gemini.
Dibangun hanya dengan **Python standard library** + HTML/CSS/JavaScript vanilla, tanpa
`npm install`, tanpa CDN, dan tanpa koneksi internet.

![fitur](https://img.shields.io/badge/Ollama-lokal-7c6cff) ![python](https://img.shields.io/badge/Python-3.9%2B-3776ab)

## Tampilan

![Chat dengan kartu file HTML, blok kode HTML, dan blok kode Python](screenshots/chat.png)

*Chat streaming dengan sidebar sesi & monitor sistem (CPU/RAM/suhu), kartu file
`kalkulator.html`, serta blok kode HTML/Python lengkap dengan tombol **Pratinjau**,
**Unduh**, dan **Salin**.*

![Pratinjau HTML kalkulator di dalam aplikasi](screenshots/html-preview.png)

*Pratinjau HTML langsung di aplikasi (iframe terisolasi), dengan opsi **Buka di browser
default** untuk membukanya di browser bawaan sistem.*

![Menu model berisi model Gemini cloud dan Ollama lokal, plus formulir unduh model](screenshots/model-menu.png)

*Menu model: model Google Gemini (cloud) dan Ollama (lokal) berdampingan, pencarian
model, serta formulir unduh model Ollama langsung dari UI.*

![Pengaturan: API key Gemini, system prompt, bahasa jawaban, dan temperature](screenshots/settings.png)

*Pengaturan: API key Gemini (tersimpan lokal, hanya pratinjau terpotong yang tampil),
system prompt, bahasa jawaban, dan temperature.*

## Fitur

- **Deteksi model otomatis** dari Ollama, lengkap dengan parameter, kuantisasi, ukuran,
  context length, kemampuan (vision/embedding), dan status model yang sedang dimuat.
- **Unduh model langsung dari UI** — ketik nama model (mis. `llama3.2:1b`) di menu model,
  klik **Unduh**, dan pantau progresnya tanpa membuka terminal.
- **Google Gemini (cloud, opsional)** — tambahkan API key Anda sendiri di Pengaturan, lalu
  model Gemini muncul di menu model berdampingan dengan model Ollama lokal. Chat Gemini
  memakai API key Anda dan membutuhkan koneksi internet.
- **Chat streaming** (kata per kata) + tombol berhenti, statistik token & kecepatan.
- **Session / percakapan** — buat, ganti nama, cari, hapus, dan ekspor ke Markdown.
- **Riwayat chat** tersimpan permanen di server (`data/sessions.json`), jadi tetap ada
  setelah browser ditutup atau dibuka di perangkat lain di jaringan yang sama.
- **Upload dokumen** untuk dianalisis model:
  - PDF (teks, bukan hasil scan)
  - Word `.docx`, Excel `.xlsx`, PowerPoint `.pptx`
  - OpenDocument `.odt`, `.ods`, `.odp`
  - Semua file teks/kode: `.txt`, `.md`, `.csv`, `.json`, `.yaml`, `.py`, `.js`, `.sql`, dll.
  - **Gambar, audio, dan video sengaja ditolak** (sesuai kebutuhan).
- **Balasan berupa dokumen**: minta model membuat Word (.docx), PDF, Excel (.xlsx), CSV,
  TXT, atau Markdown. Balasan muncul sebagai kartu file dengan tombol unduh, dan file
  dibuat langsung di server tanpa layanan pihak ketiga.
- **Kode hasil chat bisa disimpan sebagai file**: setiap blok kode punya tombol **Unduh**
  dengan nama & format yang sesuai bahasa bloknya (mis. `index.html`, `script.js`,
  `style.css`, `main.py`). Minta file kode secara eksplisit (mis. *"Buatkan halaman
  HTML bernama kalkulator.html"*) untuk mendapatkannya sebagai kartu file.
- **Pratinjau HTML**: blok/kartu HTML punya tombol **Pratinjau** — tampil di dalam
  aplikasi dalam iframe terisolasi (`sandbox`), plus tombol **Buka di browser default**
  untuk membukanya di browser bawaan sistem lewat server lokal.
- **UI responsif** dengan tema terang/gelap, markdown (tabel, kode + tombol salin/unduh), dan
  drag & drop file.
- **Pengaturan**: system prompt, temperature, dan opsi tampilkan kata per kata.
- **Bahasa jawaban**: default **Indonesia**, bisa diganti ke **English** lewat ikon bendera
  di kanan atas (atau di Pengaturan). Pilihan tersimpan di browser dan berlaku untuk
  semua percakapan.
- **Monitor sistem** ringkas di sidebar: penggunaan CPU, RAM, dan suhu CPU (diperbarui
  tiap 4 detik, tanpa `sudo` dan tanpa dependensi).
- File dan riwayat **tidak dikirim ke layanan pihak ketiga** — semuanya lokal, kecuali
  percakapan yang Anda jalankan dengan model Gemini, yang dikirim ke API Google memakai
  API key Anda sendiri.

## Prasyarat

1. **Ollama** sudah terpasang dan berjalan.
   ```bash
   ollama serve          # atau buka aplikasi Ollama
   ollama pull llama3    # contoh model
   ```
2. **Python 3.9+** (sudah tersedia di macOS/Linux). Tidak ada dependensi Python tambahan.

## Menjalankan

```bash
cd "OLLAMA CLIENT"
./run.sh
```

Atau langsung:

```bash
python3 server.py
```

Buka **http://127.0.0.1:8080**.

### Konfigurasi (opsional)

| Environment   | Default                  | Keterangan                          |
| ------------- | ------------------------ | ----------------------------------- |
| `PORT`            | `8080`                   | Port web client                          |
| `HOST`            | `127.0.0.1`              | Gunakan `0.0.0.0` untuk akses LAN        |
| `OLLAMA_HOST`     | `http://127.0.0.1:11434` | Alamat server Ollama                     |
| `GEMINI_API_KEY`  | —                        | API key Gemini (alternatif `GOOGLE_API_KEY`). Key dari Pengaturan lebih diutamakan. |
| `GEMINI_API_BASE` | `https://generativelanguage.googleapis.com/v1beta` | Base URL API Gemini (mis. untuk proxy/mock) |

Contoh:

```bash
OLLAMA_HOST=http://192.168.1.10:11434 PORT=9000 python3 server.py
```

### Otomatis berjalan setelah reboot (macOS, LaunchAgent)

Daftarkan aplikasi sebagai LaunchAgent agar `launchd` menyalakannya setiap login
(`RunAtLoad`) dan menyalakan ulang bila prosesnya mati (`KeepAlive`):

1. **Penting (macOS):** letakkan proyek di luar folder yang dilindungi TCC — misalnya
   `~/Developer/ollama-chat`, **bukan** `~/Documents`, `~/Desktop`, atau `~/Downloads`.
   Proses dari `launchd` akan gagal membaca folder-folder itu
   ("Operation not permitted") dan server tidak akan start.
2. Buat file `~/Library/LaunchAgents/com.ollamachat.server.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>com.ollamachat.server</string>
	<key>ProgramArguments</key>
	<array>
		<string>/usr/bin/python3</string>
		<string>/PATH/TO/ollama-chat/server.py</string>
	</array>
	<key>WorkingDirectory</key><string>/PATH/TO/ollama-chat</string>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><true/>
	<key>StandardOutPath</key><string>/Users/ANDA/Library/Logs/ollama-chat.log</string>
	<key>StandardErrorPath</key><string>/Users/ANDA/Library/Logs/ollama-chat.error.log</string>
</dict>
</plist>
```

Ganti `/PATH/TO/ollama-chat` dan `/Users/ANDA` dengan path Anda, lalu daftarkan:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.ollamachat.server.plist
```

Perintah lain: berhenti `launchctl bootout gui/$(id -u)/com.ollamachat.server`;
mulai ulang paksa `launchctl kickstart -k gui/$(id -u)/com.ollamachat.server`;
hapus permanen = bootout lalu hapus file plist. Log keluaran ada di
`~/Library/Logs/ollama-chat.log`, log galat di `ollama-chat.error.log`.

Catatan: LaunchAgent berjalan **setelah login** pengguna (bukan sebelum login).
Ollama.app sudah memasang login agent sendiri sehingga ikut bangun otomatis —
pastikan peluncurannya aktif di aplikasi Ollama bila perlu.

## Cara pakai singkat

1. Pilih model di dropdown kiri atas. Daftar diambil langsung dari Ollama.
2. Ketik pesan, tekan **Enter** untuk kirim atau **Shift+Enter** untuk baris baru.
3. Klik ikon **paperclip** atau tarik file ke jendela untuk melampirkan dokumen.
4. Klik judul percakapan di sidebar untuk membuka riwayat. Arahkan kursor ke item untuk
   mengubah nama atau menghapus.
5. **⌘K / Ctrl+K** membuat percakapan baru. Tombol **⇩** mengekspor chat ke Markdown.
6. Klik ikon bendera (🇮🇩/🇬🇧) di kanan atas untuk memilih bahasa jawaban. Default
   Indonesia; pilih bendera Inggris untuk jawaban berbahasa English.
7. Minta dokumen, misalnya *"Buatkan laporan Word bernama laporan.docx berisi ringkasan
   Q3"*. Balasan berisi kartu file — klik ikon unduh untuk menyimpannya. Format yang
   tersedia: `.docx`, `.pdf`, `.xlsx`, `.csv`, `.txt`, `.md`, `.json`, `.html`, `.js`,
   `.css`, `.py`, `.ts`, `.sql`, `.sh`, dan format kode/teks lain. Blok kode biasa di
   jawaban juga bisa langsung diunduh lewat tombol **Unduh** pada kepala bloknya; untuk
   HTML ada tombol **Pratinjau**.
8. **Model baru?** Buka menu model, ketik nama model di kotak bawah (mis. `llama3.2:1b`),
   lalu klik **Unduh**. Progres unduhan tampil di tempat yang sama.
9. **Memakai Gemini?** Buka **Pengaturan → Google Gemini**, tempel API key dari
   [Google AI Studio](https://aistudio.google.com/apikey), klik **Simpan**, lalu pilih
   model Gemini di menu model. Tombol **Uji koneksi** memeriksa key yang tersimpan.

## Batasan

- Upload maksimal **25 MB** per file dan teks diekstrak maksimal **120.000 karakter**.
- PDF hasil scan (gambar) tidak bisa dibaca karena tidak ada OCR. Jika teks PDF sangat
  sedikit, aplikasi akan memberi peringatan.
- Hanya file teks/dokumen yang didukung; gambar, audio, dan video ditolak.
- Ekstraksi PDF memakai parser bawaan yang ringan. Tata letak kompleks bisa kehilangan
  format, dan PDF terenkripsi tidak didukung.
- Percakapan panjang dipangkas otomatis (±160.000 karakter) agar tetap muat di context
  model. Naikkan context model di Ollama bila perlu.
- Monitor sistem memakai API Mach/AppleSMC, jadi **khusus macOS**. Di sistem operasi lain
  panel statistik otomatis disembunyikan. Suhu adalah pembacaan sensor terpanas dan bisa
  berfluktuasi saat beban berubah.
- Bahasa jawaban diatur lewat system prompt, jadi kepatuhannya tergantung model. Model
  kecil kadang tetap menjawab dalam bahasa Inggris untuk pertanyaan berbahasa Inggris.
- Pembuatan dokumen juga bergantung pada model. Aplikasi meminta model menulis isi file
  dalam blok <code>```file:nama.ext</code>; bila model memakai blok kode biasa, aplikasi
  tetap mencoba mengubahnya menjadi file berdasarkan permintaan Anda.
- Dokumen dibuat dari teks/Markdown, jadi tidak mendukung gambar, grafik, atau rumus
  kompleks. Maksimal 3 file per balasan, masing-masing sekitar 2 juta karakter.
- Format `.doc` dan `.xls` lama otomatis disimpan sebagai `.docx` / `.xlsx`.
- **Gemini**: API key disimpan di server lokal (`data/config.json`, izin file `600`) dan
  **tidak pernah dikirim ke browser** — browser hanya menerima pratinjau terpotong
  (mis. `AIza…1234`). Key dari Pengaturan lebih diutamakan daripada `GEMINI_API_KEY`.
  Chat Gemini membutuhkan internet dan memakai kuota akun Google Anda. Hanya model
  `generateContent` yang ditawarkan (model embedding/gambar/video disaring).
- Unduhan model dari UI meneruskan progres dari Ollama; menutup tab browser di tengah
  unduhan akan membatalkan proxy-nya (unduhan di Ollama bisa berhenti).
- Pratinjau HTML di dalam aplikasi berjalan di iframe `sandbox` tanpa akses ke origin
  aplikasi (skrip halaman hanya bisa berjalan terisolasi). Tombol **Buka di browser
  default** menulis file ke `data/preview/` di mesin server lalu membukanya dengan
  aplikasi bawaan sistem (`open`/`xdg-open`/`start`) — jadi hanya masuk akal saat server
  dan browser berada di mesin yang sama. Nama file dinormalkan menjadi `.html`.

## Struktur proyek

```
.
├── server.py            # HTTP server + proxy Ollama + ekstraksi dokumen
├── sysinfo.py           # metrik CPU / RAM / suhu (ctypes, macOS)
├── docgen.py            # pembuat Word / Excel / PDF / kode (stdlib)
├── static/
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── screenshots/         # gambar tampilan aplikasi (dipakai README ini)
├── data/
│   ├── sessions.json    # riwayat percakapan (dibuat otomatis)
│   ├── config.json      # API key Gemini (dibuat saat key disimpan, izin 600)
│   └── preview/         # file HTML untuk dibuka di browser default
├── run.sh               # launcher
└── README.md
```

## Endpoint internal

| Method | Path                  | Fungsi                              |
| ------ | --------------------- | ----------------------------------- |
| GET    | `/api/status`         | Status Ollama + daftar model        |
| GET    | `/api/system`         | Metrik CPU, RAM, dan suhu CPU       |
| POST   | `/api/chat`           | Proxy streaming `/api/chat` Ollama  |
| POST   | `/api/models/pull`    | Unduh model Ollama (streaming progres) |
| GET    | `/api/gemini/models`  | Status key + daftar model Gemini    |
| POST   | `/api/gemini/config`  | Simpan & validasi API key Gemini    |
| DELETE | `/api/gemini/config`  | Hapus API key Gemini tersimpan      |
| POST   | `/api/gemini/chat`    | Chat Gemini (proxy streaming SSE → NDJSON) |
| POST   | `/api/upload`         | Ekstraksi teks dari file            |
| POST   | `/api/export-doc`     | Buat dokumen (docx/pdf/xlsx/csv/kode…) |
| POST   | `/api/preview/open`   | Simpan HTML & buka di browser default |
| GET    | `/api/sessions`       | Daftar seluruh sesi                 |
| PUT    | `/api/sessions/<id>`  | Simpan / perbarui sesi              |
| DELETE | `/api/sessions/<id>`  | Hapus satu sesi                     |
| DELETE | `/api/sessions`       | Hapus semua sesi                    |

Server hanya mendengarkan `127.0.0.1` secara default dan tidak memiliki autentikasi.
Jika dijalankan dengan `HOST=0.0.0.0`, siapa pun di jaringan tersebut bisa mengaksesnya —
hanya lakukan di jaringan tepercaya.

## Troubleshooting

- **"Ollama offline"** — pastikan `ollama serve` berjalan dan alamat `OLLAMA_HOST` benar,
  lalu klik **Coba lagi**.
- **Model tidak muncul** — unduh dulu: `ollama pull llama3` lalu klik ikon refresh di
  menu model. Bisa juga lewat kotak isian di bawah menu model (klik **Unduh**).
- **Gemini: "API key not valid"** — key tersimpan tidak dikenali Google. Buka
  **Pengaturan**, tempel ulang key lengkap dari Google AI Studio, lalu **Simpan**.
  Status "Tersimpan · bermasalah" berarti ada key tersimpan tetapi belum lolos pemeriksaan.
- **Gemini: kuota habis (429)** — tunggu beberapa saat atau periksa kuota di Google AI
  Studio. Model gratis memiliki batas permintaan per menit/hari.
- **Port 8080 dipakai** — jalankan `PORT=8090 python3 server.py`.
- **Riwayat hilang** — cek file `data/sessions.json`; folder ini dibuat otomatis di
  samping `server.py`.
