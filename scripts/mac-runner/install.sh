#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
label=com.opencara.pikibun.mac-runner
home="$HOME/Library/Application Support/pikibun-mac-runner"
agent="$HOME/Library/LaunchAgents/$label.plist"
log="$HOME/Library/Logs/pikibun-mac-runner.log"
config_dir="$HOME/.config/pikibun-mac-runner"
domain="gui/$(id -u)"

die() { echo "$1" >&2; exit 1; }

[ "$(uname -sm)" = "Darwin arm64" ] || die "This is for the Apple silicon Mac that runs the VMs."
[ "$(id -u)" != 0 ] || die "Install it as the account that runs tart, not as root."

case "${1:-install}" in
  install)
    mkdir -p "$config_dir"
    chmod 700 "$config_dir"
    if [ ! -f "$config_dir/config" ]; then
      install -m 600 "$here/config.example" "$config_dir/config"
      die "Wrote $config_dir/config: fill in the credential, then run $0 again."
    fi
    mkdir -p "$home" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
    install -m 755 "$here/runner-loop.sh" "$home/runner-loop.sh"
    "$home/runner-loop.sh" check
    loop=${home//&/\\&}
    sed -e "s|@LOOP@|$loop/runner-loop.sh|" -e "s|@LOG@|${log//&/\\&}|" "$here/$label.plist" > "$agent.new"
    plutil -lint "$agent.new" > /dev/null
    mv "$agent.new" "$agent"
    launchctl bootout "$domain/$label" 2> /dev/null || true
    launchctl bootstrap "$domain" "$agent"
    echo "Loaded $label: it runs $home/runner-loop.sh and logs to $log."
    ;;
  uninstall)
    launchctl bootout "$domain/$label" 2> /dev/null || true
    rm -f "$agent"
    echo "Unloaded $label. $config_dir is left as it is."
    ;;
  *) die "Usage: $0 [install|uninstall]" ;;
esac
