#!/usr/bin/env bash
# Launcher Ollama Chat
set -e
cd "$(dirname "$0")"

PORT="${PORT:-8080}"
OLLAMA_URL="${OLLAMA_HOST:-http://127.0.0.1:11434}"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 tidak ditemukan. Pasang Python 3.9+ terlebih dahulu."
  exit 1
fi

if ! curl -s --max-time 2 "$OLLAMA_URL/api/version" >/dev/null 2>&1; then
  echo ""
  echo "⚠  Ollama belum berjalan di $OLLAMA_URL"
  echo "   Jalankan 'ollama serve' (atau buka aplikasi Ollama), lalu ulangi."
  echo "   Web client tetap dibuka; status akan diperbarui otomatis."
  echo ""
fi

echo "Membuka Ollama Chat di http://127.0.0.1:${PORT}"
echo "Tekan Ctrl+C untuk berhenti."
echo ""

python3 server.py
