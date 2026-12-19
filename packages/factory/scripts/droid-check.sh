#!/usr/bin/env bash
# droid-check.sh reads the models a droid release offers out of the release
# itself and holds the factory plugin's table to them:
#
#   packages/factory/scripts/droid-check.sh [version] [out]
#
# version is a droid release (default: Factory's LATEST). It downloads that
# release's droid for this OS and CPU from downloads.factory.ai, checks it
# against the SHA-256 Factory publishes beside it, and runs it once, offline
# and in a home of its own, with droid-models.mjs preloaded, which prints
# droid's picker and registry and exits before droid's own code starts.
# droid-diff.mjs then compares that with index.mjs's MODELS.
#
# out (default ./droid-check) gets:
#   droid-<version>-models.json  what droid has, as the tests' testdata keeps it
#   report.md                    the differences, in Markdown
#   version                      the release read
#   droid.log                    droid's stderr
#
# Exits 0 when the table is droid's, 1 when it differs, 2 on any failure. It
# never runs droid with the network reachable: when it can't cut droid off
# (sandbox-exec on macOS, a network namespace on Linux), it stops.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
version=${1:-}
out=${2:-$PWD/droid-check}
base=https://downloads.factory.ai/factory-cli/releases

fail() {
  echo "droid-check: $*" >&2
  exit 2
}
# Any failure before the diff's own answer exits 2, never 1.
done=
trap 'rc=$?; [ -n "${work:-}" ] && rm -rf "$work"; [ -z "$done" ] && [ $rc -ne 0 ] && exit 2; exit $rc' EXIT

if [ -z "$version" ]; then
  version=$(curl -fsSL --retry 3 "$base/LATEST" | tr -d '[:space:]') || fail "LATEST can't be read"
fi
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "not a droid version: $version"

case $(uname -s) in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "no droid check on $(uname -s)" ;;
esac
case $(uname -m) in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "no droid for $(uname -m)" ;;
esac

mkdir -p "$out"
out=$(cd "$out" && pwd)
work=$(mktemp -d "$out/.work.XXXXXX")
mkdir "$work/home"

url=$base/$version/$os/$arch/droid
curl -fsSL --retry 3 -o "$work/droid" "$url" || fail "$url can't be downloaded"
want=$(curl -fsSL --retry 3 "$url.sha256" | awk '{print $1}') || fail "$url.sha256 can't be read"
if command -v sha256sum >/dev/null; then
  got=$(sha256sum "$work/droid" | awk '{print $1}')
else
  got=$(shasum -a 256 "$work/droid" | awk '{print $1}')
fi
[[ $want =~ ^[0-9a-f]{64}$ ]] || fail "$url.sha256 is not a SHA-256: $want"
[ "$got" = "$want" ] || fail "$url is $got, Factory publishes $want"
chmod +x "$work/droid"

# offline runs a command with no network at all.
offline() {
  if [ "$os" = darwin ]; then
    sandbox-exec -p '(version 1)(allow default)(deny network*)' "$@"
  elif unshare -rn true 2>/dev/null; then
    unshare -rn "$@"
  elif sudo -n unshare -n true 2>/dev/null; then
    # where unprivileged namespaces are turned off (Ubuntu 24.04, GitHub's
    # runners): the namespace as root, the command as this user again
    sudo -n unshare -n setpriv --reuid="$(id -u)" --regid="$(id -g)" --init-groups "$@"
  else
    fail "no way to run droid offline here"
  fi
}

# A probe first: what runs under offline must not reach anything.
if offline curl -fsS -m 10 -o /dev/null "$base/LATEST" 2>/dev/null; then
  fail "the network is still reachable offline"
fi

# Only what droid needs: no token or secret of the caller's goes with it.
offline env -i PATH=/usr/bin:/bin HOME="$work/home" BUN_OPTIONS="--preload $here/droid-models.mjs" \
  "$work/droid" --version >"$work/models.json" 2>"$out/droid.log" || fail "droid $version didn't print its models (droid.log)"

dump=$out/droid-$version-models.json
mv "$work/models.json" "$dump"
echo "$version" >"$out/version"

set +e
bun "$here/droid-diff.mjs" "$dump" "$version" >"$out/report.md"
rc=$?
set -e
[ $rc -le 1 ] || fail "droid-diff failed ($rc)"
cat "$out/report.md"
done=1
exit $rc
