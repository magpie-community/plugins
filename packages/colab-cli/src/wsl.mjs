import { posix, win32 } from "node:path";

const prepareScript = `
set -eu
umask 077
profile=$1
uid=$(/usr/bin/id -u)
host_home=$(/usr/bin/getent passwd "$uid" | /usr/bin/cut -d: -f6)
[ -n "$host_home" ]
case "$host_home" in "$profile"|"$profile"/*) exit 1 ;; esac
ensure_directory() {
  if [ "$1" != / ]; then
    ensure_directory "$(/usr/bin/dirname -- "$1")"
  fi
  [ ! -L "$1" ] || exit 1
  if [ ! -e "$1" ]; then
    /usr/bin/mkdir -m 700 -- "$1" || [ -d "$1" ]
  fi
  [ -d "$1" ] && [ ! -L "$1" ] || exit 1
}
for suffix in "" /.config /.config/gcloud /.config/gcloud-runtime /.config/colab-cli /.cache /.local /.local/share; do
  directory="$profile$suffix"
  ensure_directory "$directory"
  [ "$(/usr/bin/stat -c %u -- "$directory")" = "$uid" ] || exit 1
  [ "$(/usr/bin/stat -c %a -- "$directory")" = 700 ] || exit 1
done
credential="$profile/.config/gcloud/application_default_credentials.json"
if [ "$2" = oauth2 ]; then
  credential="$profile/.config/colab-cli/token.json"
fi
[ ! -L "$credential" ] || exit 1
if [ "$2" = oauth2 ] && [ ! -f "$credential" ]; then
  printf 'Unauthenticated isolated profile\\n' >&2
  exit 1
fi
`;

export function wslEnvironment(account) {
  return {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: account.home,
    XDG_CONFIG_HOME: posix.join(account.home, ".config"),
    XDG_CACHE_HOME: posix.join(account.home, ".cache"),
    XDG_DATA_HOME: posix.join(account.home, ".local", "share"),
    CLOUDSDK_CONFIG: posix.join(account.home, ".config", "gcloud-runtime"),
    GOOGLE_APPLICATION_CREDENTIALS: posix.join(account.home, ".config", "gcloud", "application_default_credentials.json"),
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    NO_COLOR: "1",
    TERM: "dumb",
    PYTHONUNBUFFERED: "1",
  };
}

export function wslCommand(config, command, cwd = "/", parent = process.env) {
  const systemRoot = parent.SystemRoot ?? parent.SYSTEMROOT ?? "C:\\Windows";
  return {
    executable: win32.join(systemRoot, "System32", "wsl.exe"),
    args: [
      "--distribution", config.wsl.distribution,
      ...(config.wsl.user ? ["--user", config.wsl.user] : []),
      "--cd", cwd, "--exec", ...command,
    ],
    env: { SystemRoot: systemRoot, WINDIR: systemRoot },
  };
}

export async function prepareWslProfile(account, config, run, { signal, timeoutMs } = {}) {
  const command = wslCommand(config, [
    "/usr/bin/env", "-i", "PATH=/usr/bin:/bin",
    "/bin/sh", "-c", prepareScript, "magpie-colab-prepare", account.home, config.colabAuth,
  ]);
  await run(command.executable, command.args, { env: command.env, signal, timeoutMs });
}

export function wslInvocation(account, config, args, timeoutMs) {
  const environment = Object.entries(wslEnvironment(account)).map(([key, value]) => `${key}=${value}`);
  return wslCommand(config, [
    "/usr/bin/timeout", "--verbose", "--signal=TERM", "--kill-after=1s", `${timeoutMs / 1000}s`,
    "/usr/bin/env", "-i", ...environment, config.wsl.executable, ...args,
  ], account.home);
}
