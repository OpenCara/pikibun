#!/usr/bin/env bash
set -euo pipefail

config=${PIKIBUN_MAC_RUNNER_CONFIG:-$HOME/.config/pikibun-mac-runner/config}
logs=${PIKIBUN_MAC_RUNNER_LOGS:-$HOME/Library/Logs/pikibun-mac-runner}
api=https://api.github.com
vm_prefix=pikibun-ci-job-

repository=OpenCara/pikibun
label=pikibun-mbp
image=pikibun-ci
runner_group_id=1
app_id=
app_key=
token_file=
network=softnet
softnet_allow=
softnet_block=
cpu=4
memory_mb=8192
boot_minutes=10
idle_hours=6
job_hours=3

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "$*" >&2; exit 1; }

private_file() {
  local file=$1 owner mode
  [ -f "$file" ] || die "$file doesn't exist."
  owner=$(stat -f %u "$file")
  mode=$(stat -f %Lp "$file")
  [ "$owner" = "$(id -u)" ] || die "$file isn't this account's."
  (( (8#$mode & 8#077) == 0 )) || die "$file is readable or writable by others (chmod 600 $file)."
}

read_config() {
  private_file "$config"
  local key value
  while IFS='=' read -r key value || [ -n "$key" ]; do
    case "$key" in
      '' | '#'*) ;;
      REPOSITORY) repository=$value ;;
      LABEL) label=$value ;;
      IMAGE) image=$value ;;
      RUNNER_GROUP_ID) runner_group_id=$value ;;
      APP_ID) app_id=$value ;;
      APP_KEY) app_key=${value/#\~/$HOME} ;;
      TOKEN_FILE) token_file=${value/#\~/$HOME} ;;
      NETWORK) network=$value ;;
      SOFTNET_ALLOW) softnet_allow=$value ;;
      SOFTNET_BLOCK) softnet_block=$value ;;
      CPU) cpu=$value ;;
      MEMORY_MB) memory_mb=$value ;;
      BOOT_MINUTES) boot_minutes=$value ;;
      IDLE_HOURS) idle_hours=$value ;;
      JOB_HOURS) job_hours=$value ;;
      *) die "$config: unknown key $key." ;;
    esac
  done < "$config"

  [[ "$repository" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "REPOSITORY must be owner/name, not $repository."
  [[ "$label" =~ ^[A-Za-z0-9_.-]+$ ]] || die "LABEL must be letters, digits, . _ or -, not $label."
  [[ "$image" =~ ^[A-Za-z0-9_.-]+$ ]] || die "IMAGE must be a local tart VM name, not $image."
  case "$network" in
    softnet | nat) ;;
    *) die "NETWORK must be softnet or nat, not $network." ;;
  esac
  [[ "$softnet_allow$softnet_block" =~ ^[0-9./,]*$ ]] || die "SOFTNET_ALLOW and SOFTNET_BLOCK are comma-separated CIDRs."
  local number
  for number in "$runner_group_id" "$cpu" "$memory_mb" "$boot_minutes" "$idle_hours" "$job_hours"; do
    [[ "$number" =~ ^[1-9][0-9]*$ ]] || die "$config: $number isn't a positive whole number."
  done
  if [ -n "$app_id" ]; then
    [[ "$app_id" =~ ^[0-9]+$ ]] || die "APP_ID must be the GitHub App's numeric id."
    [ -n "$app_key" ] || die "APP_ID needs APP_KEY, the path to the App's private key."
    private_file "$app_key"
  elif [ -n "$token_file" ]; then
    private_file "$token_file"
  else
    die "$config names no credential: APP_ID and APP_KEY, or TOKEN_FILE."
  fi
}

prerequisites() {
  local program
  for program in tart jq curl openssl; do
    command -v "$program" > /dev/null || die "$program isn't installed."
  done
  if [ "$network" = softnet ]; then
    local softnet
    softnet=$(command -v softnet) || die "NETWORK=softnet and softnet isn't installed: install it, or choose NETWORK=nat knowingly."
    [ -u "$softnet" ] || sudo -n -l "$softnet" > /dev/null 2>&1 \
      || die "softnet ($softnet) has neither its SUID bit nor passwordless sudo, which tart needs to start it: see softnet's README."
  fi
  grep -qxF "$image" <<< "$(tart list --source local --quiet)" || die "There is no local tart VM $image: build it with scripts/mac-runner/build-image.sh."
}

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

response=
status=

call() {
  local method=$1 path=$2 bearer=$3 body=${4:-}
  local args=(-sS --connect-timeout 10 --max-time 30 -X "$method" -o "$response" -w '%{http_code}'
    -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2022-11-28')
  if [ -n "$body" ]; then
    status=$(printf '%s' "$body" | curl "${args[@]}" -H 'Content-Type: application/json' --data-binary @- \
      -H @<(printf 'Authorization: Bearer %s\n' "$bearer") "$api$path") || status=000
  else
    status=$(curl "${args[@]}" -H @<(printf 'Authorization: Bearer %s\n' "$bearer") "$api$path") || status=000
  fi
  [[ "$status" =~ ^2 ]]
}

app_jwt() {
  local now header payload signature
  now=$(date +%s)
  header=$(printf '{"alg":"RS256","typ":"JWT"}' | b64url)
  payload=$(printf '{"iat":%d,"exp":%d,"iss":"%s"}' $((now - 60)) $((now + 540)) "$app_id" | b64url)
  signature=$(printf '%s.%s' "$header" "$payload" | openssl dgst -sha256 -sign "$app_key" -binary | b64url)
  printf '%s.%s.%s' "$header" "$payload" "$signature"
}

token=
token_time=0

fresh_token() {
  local now jwt installation body
  now=$(date +%s)
  if [ -n "$token" ] && [ $((now - token_time)) -lt 2700 ]; then return 0; fi
  if [ -z "$app_id" ]; then
    token=$(tr -d '[:space:]' < "$token_file")
    token_time=$now
    return 0
  fi
  jwt=$(app_jwt) || { log "Couldn't sign a JWT with $app_key."; return 1; }
  if ! call GET "/repos/$repository/installation" "$jwt"; then
    log "Couldn't find the GitHub App $app_id's installation on $repository ($status)."
    return 1
  fi
  installation=$(jq -r .id "$response")
  body=$(jq -cn --arg name "${repository#*/}" '{repositories: [$name], permissions: {administration: "write"}}')
  if ! call POST "/app/installations/$installation/access_tokens" "$jwt" "$body"; then
    log "Couldn't get an installation token with administration: write on $repository ($status): $(jq -r '.message? // empty' "$response" 2> /dev/null)."
    return 1
  fi
  token=$(jq -r .token "$response")
  token_time=$now
}

github() {
  if ! fresh_token && [ -z "$token" ]; then
    status=000
    return 1
  fi
  call "$1" "$2" "$token" "${3:-}"
}

stale() {
  local name id
  while read -r name; do
    [ -n "$name" ] || continue
    log "Deleting $name, left from an earlier run."
    tart stop "$name" --timeout 5 > /dev/null 2>&1 || true
    tart delete "$name" || true
  done < <(tart list --source local --quiet | grep "^$vm_prefix" || true)
  github GET "/repos/$repository/actions/runners?per_page=100" || die "Couldn't list $repository's runners ($status)."
  while read -r id name; do
    [ -n "$id" ] || continue
    log "Unregistering $name, an offline runner from an earlier VM."
    github DELETE "/repos/$repository/actions/runners/$id" || log "Couldn't unregister $name ($status)."
  done < <(jq -r --arg prefix "$label-vm-" '.runners[] | select(.status == "offline" and (.name | startswith($prefix))) | "\(.id) \(.name)"' "$response")
}

vm=
jit=
tart_pid=
runner_id=

finish() {
  set +e
  [ -n "$jit" ] && rm -rf "$jit"
  if [ -n "$vm" ]; then
    tart stop "$vm" --timeout 20 > /dev/null 2>&1
    [ -n "$tart_pid" ] && wait "$tart_pid" 2> /dev/null
    tart delete "$vm" && log "Deleted $vm."
  fi
  if [ -n "$runner_id" ] && github GET "/repos/$repository/actions/runners/$runner_id"; then
    github DELETE "/repos/$repository/actions/runners/$runner_id" > /dev/null || log "Couldn't unregister runner $runner_id ($status)."
  fi
  [ -n "$response" ] && rm -f "$response"
}

runner_state() {
  if github GET "/repos/$repository/actions/runners/$runner_id"; then
    jq -r 'if .busy then "busy" else .status end' "$response"
  elif [ "$status" = 404 ]; then
    echo gone
  else
    echo unknown
  fi
}

pause() { sleep "$1" & wait $!; }

once() {
  read_config
  prerequisites
  response=$(mktemp "${TMPDIR:-/tmp}/pikibun-mac-runner.XXXXXX")
  trap finish EXIT
  trap 'exit 1' TERM INT HUP
  stale

  local stamp name body started now state seen=0 busy_since=0 gone_since=0 offline_since=0 ended=0 code=0
  stamp=$(date -u +%Y%m%d%H%M%S)
  vm=$vm_prefix$stamp
  name=$label-vm-$stamp
  mkdir -p "$logs"
  find "$logs" -name '*.log' -mtime +14 -delete

  log "Cloning $image into $vm."
  tart clone "$image" "$vm"
  tart set "$vm" --cpu "$cpu" --memory "$memory_mb" --random-mac --random-serial

  body=$(jq -cn --arg name "$name" --arg label "$label" --argjson group "$runner_group_id" \
    '{name: $name, runner_group_id: $group, labels: [$label], work_folder: "_work"}')
  github POST "/repos/$repository/actions/runners/generate-jitconfig" "$body" \
    || die "Couldn't register a just-in-time runner ($status): $(jq -r '.message? // empty' "$response")."
  runner_id=$(jq -r .runner.id "$response")
  jit=$(mktemp -d "${TMPDIR:-/tmp}/pikibun-jit.XXXXXX")
  chmod 700 "$jit"
  (umask 077 && jq -r .encoded_jit_config "$response" > "$jit/config")
  : > "$response"

  local run=(run --no-graphics --no-audio --no-clipboard "--dir=jit:$jit:ro")
  if [ "$network" = softnet ]; then
    run+=(--net-softnet)
    [ -n "$softnet_allow" ] && run+=("--net-softnet-allow=$softnet_allow")
    [ -n "$softnet_block" ] && run+=("--net-softnet-block=$softnet_block")
  fi
  log "Starting $vm as runner $name ($runner_id), network $network."
  tart "${run[@]}" "$vm" >> "$logs/$vm.log" 2>&1 &
  tart_pid=$!
  started=$(date +%s)

  while true; do
    if ! kill -0 "$tart_pid" 2> /dev/null; then
      ended=1
      break
    fi
    pause 30
    now=$(date +%s)
    fresh_token || true
    state=$(runner_state)
    case "$state" in
      busy)
        seen=1
        offline_since=0
        [ "$busy_since" -gt 0 ] || { busy_since=$now; log "$name took a job."; }
        if [ $((now - busy_since)) -gt $((job_hours * 3600)) ]; then
          log "$name's job ran past $job_hours hours: stopping $vm."
          break
        fi
        ;;
      gone)
        [ "$gone_since" -gt 0 ] || { gone_since=$now; log "$name is unregistered: waiting for $vm to shut down."; }
        if [ $((now - gone_since)) -gt 120 ]; then
          log "$vm didn't shut down on its own: stopping it."
          break
        fi
        ;;
      online)
        seen=1
        offline_since=0
        if [ "$busy_since" -eq 0 ] && [ $((now - started)) -gt $((idle_hours * 3600)) ]; then
          if github DELETE "/repos/$repository/actions/runners/$runner_id"; then
            log "$name waited $idle_hours hours for a job: unregistered, stopping $vm."
            break
          fi
        fi
        ;;
      offline)
        if [ "$seen" -eq 0 ]; then
          if [ $((now - started)) -gt $((boot_minutes * 60)) ]; then
            die "$name isn't online $boot_minutes minutes after $vm started: see $logs/$vm.log."
          fi
        else
          [ "$offline_since" -gt 0 ] || { offline_since=$now; log "$name went offline."; }
          if [ $((now - offline_since)) -gt $((boot_minutes * 60)) ]; then
            die "$name has been offline for $boot_minutes minutes: see $logs/$vm.log."
          fi
        fi
        ;;
      *)
        log "Couldn't read $name's state from GitHub: trying again in 30 seconds."
        ;;
    esac
  done

  if [ "$ended" -eq 1 ]; then
    wait "$tart_pid" || code=$?
    tart_pid=''
    [ "$code" -eq 0 ] || die "tart run ended with status $code: see $logs/$vm.log."
    if [ "$busy_since" -eq 0 ] && [ "$(runner_state)" != gone ]; then
      die "$vm shut down without running a job: see $logs/$vm.log."
    fi
  fi
  log "$vm is done."
}

loop() {
  local child='' delay=60
  trap 'if [ -n "$child" ]; then kill -TERM "$child" 2> /dev/null || true; wait "$child" || true; fi; exit 0' TERM INT HUP
  while true; do
    "$BASH" "$0" once &
    child=$!
    if wait "$child"; then
      delay=60
      pause 5
    else
      log "That run failed: the next one starts in $delay seconds."
      pause "$delay"
      delay=$((delay * 2 > 1800 ? 1800 : delay * 2))
    fi
    child=
  done
}

case "${1:-loop}" in
  once) once ;;
  loop) loop ;;
  check)
    read_config
    prerequisites
    response=$(mktemp "${TMPDIR:-/tmp}/pikibun-mac-runner.XXXXXX")
    trap 'rm -f "$response"' EXIT
    github GET "/repos/$repository/actions/runners?per_page=1" || die "The credential can't list $repository's runners ($status)."
    log "Configuration, tools, image $image and the credential are in order."
    ;;
  *) die "Usage: $0 [loop|once|check]" ;;
esac
