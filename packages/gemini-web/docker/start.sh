#!/bin/bash
set -euo pipefail
umask 077

webroot=$1
shift
password=${GEMINI_VNC_PASSWORD:?Set GEMINI_VNC_PASSWORD for the private desktop}
unset GEMINI_VNC_PASSWORD
# VNC authentication uses only the first eight bytes.
if ! [[ $password =~ ^[a-zA-Z0-9+/]{8}$ ]]; then
  echo 'Use an eight-character desktop password from openssl rand -base64 6.' >&2
  exit 1
fi

state=$(mktemp -d)
children=()
cleanup() {
  if ((${#children[@]})); then
    kill "${children[@]}" 2>/dev/null || true
    wait || true
  fi
  rm -f "$state/passwd" "$state/auth"
  rmdir "$state"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

tigervncpasswd -f <<<"$password" > "$state/passwd"
unset password
export DISPLAY=:99 XAUTHORITY="$state/auth"
touch "$XAUTHORITY"
xauth add "$DISPLAY" . "$(mcookie)"
Xtigervnc "$DISPLAY" -auth "$XAUTHORITY" -nolisten tcp -geometry 1280x800 -depth 16 \
  -localhost -rfbport 5901 -SecurityTypes VncAuth -PasswordFile "$state/passwd" \
  -NeverShared -DisconnectClients=0 -AcceptCutText=0 -SendCutText=0 &
children+=("$!")
websockify --web "$webroot" 6080 127.0.0.1:5901 &
children+=("$!")
"$@" &
children+=("$!")
wait -n
