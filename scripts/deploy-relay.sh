#!/usr/bin/env bash
set -euo pipefail

stage=${1:?stage directory}
version=${2:?iroh-relay version}
access=${3:?access: everyone or token}
contact=${4:?contact for Lets Encrypt}
root=${RELAY_ROOT:-}
timeout=${RELAY_HEALTH_TIMEOUT:-60}

etc="$root/etc/iroh-relay"
bin="$root/usr/local/bin/iroh-relay"
unit="$root/etc/systemd/system/iroh-relay.service"
state="$root/var/lib/iroh-relay"
backup="$root/var/backups/iroh-relay"
service=iroh-relay

die() { echo "$1" >&2; exit 1; }

[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "$version is not an iroh-relay version (1.6.0)."
[[ "$contact" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "$contact is not an email address for Let's Encrypt."
for file in relay.toml iroh-relay.service iroh-relay; do
  [ -f "$stage/$file" ] || die "$stage has no $file."
done
grep -qxF 'access.shared_token = []' "$stage/relay.toml" || die "relay.toml has no 'access.shared_token = []' line to set the access by."
grep -qxF 'contact = "change-me@example.com"' "$stage/relay.toml" || die "relay.toml has no 'contact = \"change-me@example.com\"' line to set the contact by."
grep -qxF 'EnvironmentFile=/etc/iroh-relay/env' "$stage/iroh-relay.service" || die "iroh-relay.service reads no /etc/iroh-relay/env."

case "$access" in
  everyone)
    env_contents='# relay.toml says access = "everyone": no token (scripts/deploy-relay.sh).'
    ;;
  token)
    [ -f "$stage/token" ] || die "ACCESS=token, and no token was sent."
    token=$(cat "$stage/token")
    [[ "$token" =~ ^[A-Za-z0-9._~-]{16,200}$ ]] || die "The token must be 16 to 200 letters, digits or . _ ~ - (docs/relays.md)."
    env_contents="IROH_RELAY_ACCESS_TOKEN=$token"
    ;;
  *) die "ACCESS must be everyone or token, not $access." ;;
esac

chmod 755 "$stage/iroh-relay"
built=$("$stage/iroh-relay" --version 2>&1) || die "The iroh-relay sent doesn't run on this computer: $built"
[ "$built" = "iroh-relay $version" ] || die "The iroh-relay sent says '$built', not 'iroh-relay $version'."

open_access='s|^access\.shared_token = \[\]$|access = "everyone"|'
[ "$access" = everyone ] || open_access=''
sed -e "s|^contact = \"change-me@example.com\"$|contact = \"$contact\"|" -e "$open_access" "$stage/relay.toml" > "$stage/relay.toml.new"
(umask 077 && printf '%s\n' "$env_contents" > "$stage/env.new")

installed_version=$("$bin" --version 2>/dev/null || true)
changed=()
[ "$installed_version" = "iroh-relay $version" ] || changed+=("iroh-relay ${installed_version:-none} → $version")
cmp -s "$stage/relay.toml.new" "$etc/relay.toml" || changed+=(relay.toml)
cmp -s "$stage/iroh-relay.service" "$unit" || changed+=(iroh-relay.service)
cmp -s "$stage/env.new" "$etc/env" || changed+=("env ($access)")

if ! id -u iroh-relay >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /var/lib/iroh-relay --shell /usr/sbin/nologin iroh-relay
  echo "Made the user iroh-relay"
fi

if [ ${#changed[@]} -eq 0 ] && systemctl is-active --quiet "$service"; then
  echo "iroh-relay $version is installed with this configuration and running: nothing to do."
  exit 0
fi

rm -rf "$backup"
mkdir -p "$backup"
chmod 700 "$backup"
for file in "$bin" "$etc/relay.toml" "$etc/env" "$unit"; do
  if [ -e "$file" ]; then cp -p "$file" "$backup/$(basename "$file")"; else printf '%s\n' "$file" >> "$backup/absent"; fi
done

install_file() {
  local tmp
  mkdir -p "$(dirname "$2")"
  tmp=$(mktemp "$2.XXXXXX")
  cp "$1" "$tmp"
  chmod "$3" "$tmp"
  mv -f "$tmp" "$2"
}
install_all() {
  [ -e "$1/iroh-relay" ] && install_file "$1/iroh-relay" "$bin" 755
  [ -e "$1/relay.toml" ] && install_file "$1/relay.toml" "$etc/relay.toml" 644
  [ -e "$1/env" ] && install_file "$1/env" "$etc/env" 600
  [ -e "$1/iroh-relay.service" ] && install_file "$1/iroh-relay.service" "$unit" 644
  return 0
}

hostname=$(sed -n 's/^hostname = "\(.*\)"$/\1/p' "$stage/relay.toml.new")
[ -n "$hostname" ] || die "relay.toml names no [tls] hostname."
healthy() {
  for _ in $(seq 1 "$timeout"); do
    if systemctl is-active --quiet "$service" \
      && curl -fsS -o /dev/null -m 5 --resolve "$hostname:443:127.0.0.1" "https://$hostname/ping"; then
      return 0
    fi
    sleep 1
  done
  return 1
}

if [ ${#changed[@]} -eq 0 ]; then echo "Nothing changed, and the relay is not running: starting it"; else echo "Installing: ${changed[*]}"; fi
mkdir -p "$stage/next"
cp "$stage/iroh-relay" "$stage/next/iroh-relay"
cp "$stage/relay.toml.new" "$stage/next/relay.toml"
cp "$stage/env.new" "$stage/next/env"
cp "$stage/iroh-relay.service" "$stage/next/iroh-relay.service"
mkdir -p "$state"
install_all "$stage/next"

if systemctl daemon-reload && systemctl enable --quiet "$service" && systemctl restart "$service" && healthy; then
  echo "iroh-relay $version answers https://$hostname/ping on this computer ($access)."
  exit 0
fi

echo "iroh-relay didn't start or didn't answer https://$hostname/ping within ${timeout}s. Its latest logs:" >&2
journalctl -u "$service" -n 50 --no-pager >&2 || true
if [ -n "$(ls -A "$backup")" ]; then
  echo "Going back to the previous files" >&2
  install_all "$backup"
  if [ -f "$backup/absent" ]; then
    while IFS= read -r file; do rm -f "$file"; done < "$backup/absent"
  fi
  systemctl daemon-reload || true
  systemctl restart "$service" || true
  if healthy; then echo "The previous relay answers again." >&2; else echo "The previous relay doesn't answer either." >&2; fi
fi
exit 1
