#!/usr/bin/env bash
set -euo pipefail

: "${RUNNER_VERSION:?}" "${RUNNER_SHA256:?}" "${NODE_VERSION:?}" "${NODE_SHA256:?}" "${PNPM_VERSION:?}"
here=$(cd "$(dirname "$0")" && pwd)
downloads=$(mktemp -d)

die() { echo "$1" >&2; exit 1; }

download() {
  curl -fsSL --retry 3 -o "$3" "$1"
  echo "$2  $3" | shasum -a 256 -c - > /dev/null || die "$1 doesn't have the pinned SHA-256 $2."
}

sudo -n true || die "The image's admin account needs passwordless sudo, as cirruslabs' base images have it."
[ "$(uname -m)" = arm64 ] || die "The image is for Apple silicon."
[ "$(sudo defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser 2> /dev/null)" = "$USER" ] \
  || die "$USER doesn't log in automatically: the job's agent starts at login."

if ! xcode-select -p > /dev/null 2>&1 || ! /usr/bin/swiftc --version > /dev/null 2>&1; then
  marker=/tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
  sudo touch "$marker"
  product=$(softwareupdate -l 2> /dev/null | sed -n 's/^\* Label: \(Command Line Tools for Xcode-.*\)$/\1/p' | sort -V | tail -n 1)
  [ -n "$product" ] || die "softwareupdate offers no Command Line Tools."
  sudo softwareupdate -i "$product" --verbose
  sudo rm -f "$marker"
fi
/usr/bin/swiftc --version
git --version

download "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-darwin-arm64.tar.gz" "$NODE_SHA256" "$downloads/node.tar.gz"
sudo mkdir -p /usr/local
sudo tar -xzf "$downloads/node.tar.gz" -C /usr/local --strip-components 1 \
  --exclude CHANGELOG.md --exclude LICENSE --exclude README.md
[ "$(/usr/local/bin/node --version)" = "v$NODE_VERSION" ] || die "/usr/local/bin/node isn't Node.js $NODE_VERSION."
sudo /usr/local/bin/corepack enable --install-directory /usr/local/bin pnpm
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 /usr/local/bin/corepack install --global "pnpm@$PNPM_VERSION"
[ "$(COREPACK_ENABLE_DOWNLOAD_PROMPT=0 /usr/local/bin/pnpm --version)" = "$PNPM_VERSION" ] || die "pnpm isn't $PNPM_VERSION."

runner=$HOME/actions-runner
download "https://github.com/actions/runner/releases/download/v$RUNNER_VERSION/actions-runner-osx-arm64-$RUNNER_VERSION.tar.gz" \
  "$RUNNER_SHA256" "$downloads/runner.tar.gz"
rm -rf "$runner"
mkdir -p "$runner"
tar -xzf "$downloads/runner.tar.gz" -C "$runner"
printf '%s\n' /usr/local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/bin:/bin:/usr/sbin:/sbin > "$runner/.path"
printf '%s\n' LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 > "$runner/.env"

sudo install -d -o root -g wheel -m 755 /usr/local/libexec
sudo install -o root -g wheel -m 755 "$here/start-job.sh" /usr/local/libexec/pikibun-ci-job.sh
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
install -m 644 "$here/com.opencara.pikibun.ci-job.plist" "$HOME/Library/LaunchAgents/com.opencara.pikibun.ci-job.plist"
plutil -lint "$HOME/Library/LaunchAgents/com.opencara.pikibun.ci-job.plist"

sudo pmset -a sleep 0 displaysleep 0 disksleep 0
sudo mdutil -a -i off > /dev/null 2>&1 || true
sudo softwareupdate --schedule off > /dev/null 2>&1 || true

rm -rf "$downloads" "$here"
echo "The image has Node.js $NODE_VERSION, pnpm $PNPM_VERSION, the Command Line Tools and runner $RUNNER_VERSION."
