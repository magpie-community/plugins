#!/usr/bin/env bash
# droid-check.sh reads the models a droid release offers out of the release
# itself and holds the factory plugin's table to them:
#
#   packages/factory/scripts/droid-check.sh [version] [out]
#
# version is a droid release (default: npm's latest). droid's README has it
# installed with `npm install -g droid`; that package's binary for each OS
# and CPU is one of Factory's own @factory/cli-<os>-<arch> packages. This
# downloads the one for this machine from npm's registry, checks it against
# the SHA-512 the registry publishes for it, and runs it once, offline and in
# a home of its own, with droid-models.mjs preloaded, which prints droid's
# picker and registry and exits before droid's own code starts. droid-diff.mjs
# then compares that with index.mjs's MODELS.
#
# Factory's own host isn't asked: its releases/LATEST, which this read the
# version from, answers 403 from anywhere (seen since 2026-12-20), just as a
# file that was never there does.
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
registry=https://registry.npmjs.org

fail() {
  echo "droid-check: $*" >&2
  exit 2
}
# Any failure before the diff's own answer exits 2, never 1.
done=
trap 'rc=$?; [ -n "${work:-}" ] && rm -rf "$work"; [ -z "$done" ] && [ $rc -ne 0 ] && exit 2; exit $rc' EXIT

[ -z "$version" ] || [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "not a droid version: $version"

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

# npm's word on a package's version, "latest" included
manifest() {
  curl -fsSL --retry 3 "$registry/$1/$2" || fail "$registry/$1/$2 can't be read"
}
release=$(manifest droid "${version:-latest}")
version=$(jq -r '.version // ""' <<<"$release") || fail "npm's droid is not JSON"
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "not a droid version: $version"
# the binary's package is named and pinned by droid's own
cli=cli-$os-$arch
pinned=$(jq -r --arg p "@factory/$cli" '.optionalDependencies[$p] // ""' <<<"$release")
[[ $pinned =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "droid $version pins no @factory/$cli: $pinned"
want=$(manifest "@factory/$cli" "$pinned" | jq -r '.dist.integrity // ""') || fail "@factory/$cli $pinned has no manifest"
[[ $want =~ ^sha512-[A-Za-z0-9+/]{86}==$ ]] || fail "@factory/$cli $pinned has no SHA-512: $want"

url=$registry/@factory/$cli/-/$cli-$pinned.tgz
curl -fsSL --retry 3 -o "$work/cli.tgz" "$url" || fail "$url can't be downloaded"
got=sha512-$(openssl dgst -sha512 -binary "$work/cli.tgz" | openssl base64 -A)
[ "$got" = "$want" ] || fail "$url is $got, npm publishes $want"
# the one file, by its content alone: nothing else in the tarball is written
tar -xzOf "$work/cli.tgz" package/bin/droid >"$work/droid" || fail "$url has no bin/droid"
[ -s "$work/droid" ] || fail "$url has an empty bin/droid"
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

# A probe first: what runs under offline must not reach anything. The same
# request has to answer with the network on, or its failing offline would say
# nothing.
probe=$registry/droid/latest
curl -fsS -m 30 --retry 3 -o /dev/null "$probe" || fail "$probe doesn't answer, so it can't show that offline is offline"
if offline curl -fsS -m 10 -o /dev/null "$probe" 2>/dev/null; then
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
