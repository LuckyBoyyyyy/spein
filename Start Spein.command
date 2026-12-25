#!/bin/bash
# Double-click to start Spein. Close this window to stop it.
cd "$(dirname "$0")" || exit 1
PORT=8110
URL="http://localhost:$PORT"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if curl -s -m 2 "$URL/api/status" >/dev/null; then
  echo "Spein is already running."
  [ -z "$SPEIN_NO_BROWSER" ] && open "$URL"
  exit 0
fi
if ! command -v ffmpeg >/dev/null; then echo "Spein needs ffmpeg. Install it with: brew install ffmpeg"; read -r -p "Press Return to close."; exit 1; fi

if [ ! -f models/char-ctc-4bit/model.onnx ]; then ./.venv/bin/python -m spein.get_model || { read -r -p "Press Return to close."; exit 1; }; fi

echo "Starting Spein. The page opens by itself in a few seconds."
echo "Keep this window open while you use it."
(
  for _ in $(seq 1 120); do
    if curl -s -m 2 "$URL/api/status" | grep -q '"ready":true'; then
      echo "Ready: $URL"
      [ -z "$SPEIN_NO_BROWSER" ] && open "$URL"
      exit 0
    fi
    sleep 1
  done
  echo "Spein did not start. Read the messages above."
) &
exec ./.venv/bin/python -m uvicorn spein.server:app --host 127.0.0.1 --port "$PORT" --log-level warning
