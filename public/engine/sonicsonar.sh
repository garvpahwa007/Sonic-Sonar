#!/usr/bin/env bash
# ============================================================
#  SonicSonar Mac Launcher — one command for the whole Mac
# ------------------------------------------------------------
#  Usage:
#    ./sonicsonar.sh                 → interactive profile menu
#    ./sonicsonar.sh presentation    → arrows/space (Keynote, PDFs)
#    ./sonicsonar.sh media           → volume/tracks (Spotify, YouTube)
#    ./sonicsonar.sh desktop         → Mission Control, Spaces, Spotlight
#    ./sonicsonar.sh tutorial        → game-style training page (browser)
#
#  Auto-handles: venv creation, dependency install, engine download.
# ============================================================
set -e
cd "$(dirname "$0")"

VENV="$HOME/sonicsonar-venv"

# ---- Pick a profile -------------------------------------------------
PROFILE="presentation"
if [ -n "$1" ]; then
  PROFILE="$1"
else
  echo ""
  echo "  ┌──────────────────────────────────────────────────────┐"
  echo "  │  SONICSONAR — choose what your gestures control      │"
  echo "  └──────────────────────────────────────────────────────┘"
  echo "   1) presentation — ↑ ↓ → ← Space · Keynote / PowerPoint / PDFs  (default)"
  echo "   2) media        — volume ▲▼, next/prev track, play-pause · Spotify / YouTube"
  echo "   3) desktop      — Mission Control, Space switching, Cmd-\` windows, Spotlight"
  echo "   4) tutorial     — GAME-STYLE training page in your browser (no OS control)"
  printf "  Profile [1-4, Enter=1]: "
  read -r choice
  case "$choice" in
    2) PROFILE="media" ;;
    3) PROFILE="desktop" ;;
    4) PROFILE="tutorial" ;;
    *) PROFILE="presentation" ;;
  esac
fi

# ---- Find a modern Python (3.10+) ------------------------------------
PYBIN=""
for cand in python3.13 python3.12 python3.11 python3; do
  if command -v "$cand" >/dev/null 2>&1; then
    ver=$("$cand" -c 'import sys; print(sys.version_info[0]*100+sys.version_info[1]*1)' 2>/dev/null || echo 0)
    if [ "$ver" -ge 310 ]; then PYBIN="$cand"; break; fi
  fi
done
if [ -z "$PYBIN" ]; then
  echo "[!] No Python 3.10+ found. Run:  xcode-select --install   or   brew install python@3.12"
  exit 1
fi

# ---- Recreate venv if its Python is too old --------------------------
if [ -x "$VENV/bin/python" ]; then
  vver=$("$VENV/bin/python" -c 'import sys; print(sys.version_info[0]*100+sys.version_info[1])' 2>/dev/null || echo 0)
  [ "$vver" -lt 310 ] && { echo "[setup] old venv detected — recreating with $PYBIN"; rm -rf "$VENV"; }
fi

# ---- Bootstrap: venv + engine + deps ---------------------------------
if [ ! -x "$VENV/bin/python" ]; then
  echo "[setup] creating Python environment at $VENV (one time)"
  "$PYBIN" -m venv "$VENV"
fi
PY="$VENV/bin/python"

if [ ! -f sonicsonar_daemon.py ] || ! grep -q "PROFILE_HINTS" sonicsonar_daemon.py 2>/dev/null; then
  echo "[setup] downloading the engine (v2.0.1, with control profiles)"
  curl -fsS -O https://sonic-sonar.vercel.app/engine/sonicsonar_daemon.py
fi
[ -f requirements.txt ] || curl -fsS -o requirements.txt https://sonic-sonar.vercel.app/engine/requirements.txt

if ! "$PY" -c "import numpy, scipy, sounddevice, websockets, pynput" >/dev/null 2>&1; then
  echo "[setup] installing DSP dependencies (one time)"
  "$PY" -m pip install -q -r requirements.txt
fi

# ---- Launch -----------------------------------------------------------
echo ""
if [ "$PROFILE" = "tutorial" ]; then
  echo "[run] SonicSonar TUTORIAL mode — game-style training, no OS control"
  echo "      a training page will open in your browser automatically"
else
  echo "[run] SonicSonar engine — profile: $PROFILE"
  echo "      mic + Accessibility permission for YOUR TERMINAL app required (first run)"
  echo "      Ctrl+C to stop"
fi
echo "      mic + Accessibility permission for YOUR TERMINAL app required (first run)"
echo "      Ctrl+C to stop"
echo ""
if [ "$PROFILE" = "tutorial" ]; then
  exec "$PY" sonicsonar_daemon.py --tutorial --sensitivity-preset relaxed
else
  exec "$PY" sonicsonar_daemon.py --os-control --profile "$PROFILE"
fi
