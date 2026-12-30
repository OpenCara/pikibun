#!/usr/bin/env bash
set -euo pipefail

mode="$1"
if [[ -z "${AWS_ACCESS_KEY_ID:-}" || -z "${AWS_SECRET_ACCESS_KEY:-}" || -z "${ENDPOINT:-}" || -z "${BUCKET:-}" ]]; then
  echo "::notice::No R2 bucket or keys here (a fork's pull request gets no secrets): the Rust builds start from nothing and aren't kept."
  echo "CARGO_CACHE_R2=off" >> "$GITHUB_ENV"
  exit 0
fi
for tool in aws zstd tar; do
  if ! command -v "$tool" >/dev/null; then
    echo "::warning::$tool isn't on this runner, so the Rust builds aren't cached here."
    echo "CARGO_CACHE_R2=off" >> "$GITHUB_ENV"
    exit 0
  fi
done

export AWS_DEFAULT_REGION=auto
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required
export AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
temp="$RUNNER_TEMP"
if command -v cygpath >/dev/null; then
  cargo_home=$(cygpath -u "$cargo_home")
  temp=$(cygpath -u "$temp")
fi
archive="$temp/cargo-cache.tar.zst"
printf '[default]\ns3 =\n  max_concurrent_requests = 32\n  multipart_chunksize = 16MB\n  multipart_threshold = 64MB\n' > "$temp/r2-aws-config"
AWS_CONFIG_FILE="$temp/r2-aws-config"
if command -v cygpath >/dev/null; then AWS_CONFIG_FILE=$(cygpath -w "$AWS_CONFIG_FILE"); fi
export AWS_CONFIG_FILE
r2() { aws --endpoint-url "$ENDPOINT" "$@"; }
seconds() { date +%s; }
rate() { awk -v bytes="$1" -v took="$2" 'BEGIN { if (took < 1) took = 1; printf "%.0f MB in %d s, %.0f MB/s", bytes / 1e6, took, bytes / 1e6 / took }'; }

restored_list="$temp/cargo-cache-restored.list"
compiled() {
  local deps="$cargo_home/targets/shared-deps"
  [[ -d "$deps" ]] || return 0
  find "$deps" -type f \( -name '*.rlib' -o -name '*.rmeta' \) -exec ls -i {} + 2>/dev/null | awk '{ print $1, $NF }' | LC_ALL=C sort
}

on_disk() {
  local dirs=() dir
  for dir in registry/index git/db targets/shared-deps; do
    [[ -d "$cargo_home/$dir" ]] && dirs+=("$cargo_home/$dir")
  done
  if (( ${#dirs[@]} == 0 )); then echo 0; return 0; fi
  du -sk "${dirs[@]}" 2>/dev/null | awk '{ total += $1 } END { print total + 0 }'
}

restore() {
  local object="cargo/$CARGO_CACHE_KEY.tar.zst" marker="cargo/${CARGO_CACHE_PREFIX}fresh" found="" exact=false listed fresh
  listed=$({ r2 s3api list-objects-v2 --bucket "$BUCKET" --prefix "cargo/$CARGO_CACHE_PREFIX" --query 'Contents[].[Key, LastModified]' --output text 2>/dev/null || true; } | tr -d '\r')
  [[ "$listed" == "None" ]] && listed=""
  fresh=$(awk -F'\t' -v key="$marker" '$1 == key { print $2 }' <<< "$listed")
  if awk -F'\t' -v key="$object" -v after="$fresh" '$1 == key && $2 "" > after "" { found = 1 } END { exit !found }' <<< "$listed"; then
    found="$object"
    exact=true
  else
    found=$(awk -F'\t' -v after="$fresh" '$1 ~ /\.tar\.zst$/ && $2 "" > after "" && $2 "" > newest "" { newest = $2; key = $1 } END { print key }' <<< "$listed")
  fi
  { echo "CARGO_CACHE_HIT=$exact"; echo "CARGO_CACHE_RESTORED="; } >> "$GITHUB_ENV"
  if [[ -z "$found" && -n "$fresh" ]]; then
    echo "A new generation of $CARGO_CACHE_PREFIX* started at $fresh, when this job's archive outgrew its limit: building from nothing, and every older archive of the job is left behind."
    return 0
  fi
  if [[ -z "$found" ]]; then
    echo "No cache of $CARGO_CACHE_PREFIX* in R2: building from nothing."
    return 0
  fi
  local began took bytes
  began=$(seconds)
  if ! r2 s3 cp "s3://$BUCKET/$found" "$archive" --no-progress --only-show-errors; then
    echo "::warning::Couldn't download $found from R2: building from nothing."
    rm -f "$archive"
    return 0
  fi
  took=$(( $(seconds) - began ))
  bytes=$(wc -c < "$archive" | tr -d ' ')
  echo "Downloaded $found ($(rate "$bytes" "$took"))."
  began=$(seconds)
  mkdir -p "$cargo_home"
  if ! zstd -d -T0 -q -c "$archive" | tar -x -C "$cargo_home"; then
    echo "::warning::Couldn't unpack $found: building with what it unpacked."
  fi
  echo "Unpacked in $(( $(seconds) - began )) s."
  rm -f "$archive"
  { echo "CARGO_CACHE_RESTORED=$found"; echo "CARGO_CACHE_RESTORED_BYTES=$bytes"; echo "CARGO_CACHE_RESTORED_KB=$(on_disk)"; } >> "$GITHUB_ENV"
  if [[ "$exact" == "true" ]] && ! trusted_run; then
    echo "Not marking $found as used: only runs on main or a tag write to the bucket."
  elif [[ "$exact" == "true" ]]; then
    if r2 s3api copy-object --bucket "$BUCKET" --key "$found" --copy-source "$BUCKET/$found" --metadata-directive REPLACE --metadata "used=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >/dev/null; then
      echo "Marked $found as used: the bucket keeps it 14 more days."
    else
      echo "::warning::Couldn't mark $found as used; the bucket deletes it 14 days after it was last marked or written."
    fi
  fi
}

trusted_run() {
  [[ "${GITHUB_EVENT_NAME:-}" != pull_request* ]] || return 1
  [[ "${GITHUB_REF:-}" == refs/heads/main || "${GITHUB_REF:-}" == refs/tags/* ]]
}

too_large() {
  local how="$1" limit="$2" object="cargo/$CARGO_CACHE_KEY.tar.zst" marker="cargo/${CARGO_CACHE_PREFIX}fresh" what
  if [[ -z "${CARGO_CACHE_RESTORED:-}" ]]; then
    what="This job built it from nothing, so starting again wouldn't make it smaller: raise CARGO_CACHE_MAX_BYTES for the job or split its builds. Until then it builds without a cache."
  elif : > "$temp/cargo-cache-fresh" && r2 s3 cp "$temp/cargo-cache-fresh" "s3://$BUCKET/$marker" --no-progress --only-show-errors; then
    what="So it starts a new generation ($marker): the next run on main builds from nothing once, as a month's first run does, and saves a smaller archive, and no restore takes an archive of this job older than that."
  else
    what="Couldn't start a new generation ($marker): the next runs restore $CARGO_CACHE_RESTORED again and rebuild what it lacks."
  fi
  rm -f "$temp/cargo-cache-fresh"
  echo "::warning::$object would be $how, more than $limit bytes: not saving it. $what"
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    { echo "### Rust: the build cache wasn't saved, it outgrew its limit"; echo; echo "$object would be $how, more than $limit bytes. $what"; echo; } >> "$GITHUB_STEP_SUMMARY"
  fi
}

save() {
  if ! trusted_run; then
    echo "Not saving: only runs on main or a tag write the cache (this is a ${GITHUB_EVENT_NAME:-} run on ${GITHUB_REF:-no ref}), so nothing a pull request or a branch builds reaches a release's build."
    return 0
  fi
  if [[ -z "${CARGO_CACHE_KEY:-}" ]]; then
    echo "No cache key: .github/actions/cargo didn't run in this job."
    return 0
  fi
  if [[ "${CARGO_CACHE_R2:-}" == "off" ]]; then
    echo "Nothing to save to: no R2 bucket or keys here."
    return 0
  fi
  local names="" count=0
  if [[ -f "$restored_list" ]]; then
    names=$(compiled | LC_ALL=C comm -13 "$restored_list" - | awk '{ print $2 }' \
      | sed -E 's#.*/##; s#^lib##; s#-[0-9a-f]{8,}\.(rlib|rmeta)$##' | sort -u)
  fi
  if [[ -n "$names" ]]; then
    count=$(printf '%s\n' "$names" | wc -l | tr -d ' ')
    echo "The builds compiled $count crates into shared-deps: $(printf '%s\n' "$names" | sed -n '1,60p' | tr '\n' ' ')"
    if [[ "${CARGO_CACHE_HIT:-}" == "true" && -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
      { echo "### Rust: $count crates compiled despite an exact cache restore"; echo; echo "So cargo/$CARGO_CACHE_KEY.tar.zst is saved again, unless it outgrew its limit (this summary then says so)."; echo;
        printf '%s\n' "$names" | sed -n '1,200p' | sed 's/^/- /'; } >> "$GITHUB_STEP_SUMMARY"
    fi
  fi
  if [[ "${CARGO_CACHE_HIT:-}" == "true" && "$count" == "0" ]]; then
    echo "cargo/$CARGO_CACHE_KEY.tar.zst was restored as it is and the builds added nothing to it: not saving it again."
    return 0
  fi
  local dirs=() dir
  for dir in registry/index git/db targets/shared-deps; do
    [[ -d "$cargo_home/$dir" ]] && dirs+=("$dir")
  done
  if (( ${#dirs[@]} == 0 )); then
    echo "Nothing built under $cargo_home to save."
    return 0
  fi
  local began took bytes limit="${CARGO_CACHE_MAX_BYTES:-4000000000}" now estimate
  if (( ${CARGO_CACHE_RESTORED_BYTES:-0} > 0 && ${CARGO_CACHE_RESTORED_KB:-0} > 0 )); then
    now=$(on_disk)
    estimate=$(( CARGO_CACHE_RESTORED_BYTES * now / CARGO_CACHE_RESTORED_KB ))
    echo "On disk: ${CARGO_CACHE_RESTORED_KB} KB after the restore, $now KB now, so the archive would be about $(( estimate / 1000000 )) MB (the restored one's $(( CARGO_CACHE_RESTORED_BYTES / 1000000 )) MB, in proportion)."
    if (( estimate > limit + limit / 20 )); then
      too_large "about $(( estimate / 1000000 )) MB, as measured before packing" "$limit"
      return 0
    fi
  fi
  began=$(seconds)
  tar -c -C "$cargo_home" "${dirs[@]}" | zstd -T0 -3 -q -o "$archive" -f
  bytes=$(wc -c < "$archive" | tr -d ' ')
  echo "Packed ${dirs[*]} in $(( $(seconds) - began )) s."
  if (( bytes > limit )); then
    rm -f "$archive"
    too_large "$(( bytes / 1000000 )) MB" "$limit"
    return 0
  fi
  began=$(seconds)
  if ! r2 s3 cp "$archive" "s3://$BUCKET/cargo/$CARGO_CACHE_KEY.tar.zst" --no-progress --only-show-errors; then
    echo "::warning::Couldn't upload cargo/$CARGO_CACHE_KEY.tar.zst to R2; the next run builds from an older cache or nothing."
    rm -f "$archive"
    return 0
  fi
  took=$(( $(seconds) - began ))
  echo "Uploaded cargo/$CARGO_CACHE_KEY.tar.zst ($(rate "$bytes" "$took"))."
  rm -f "$archive"
}

case "$mode" in
  restore) restore; compiled > "$restored_list" ;;
  save) save ;;
  *) echo "r2.sh restore|save" >&2; exit 2 ;;
esac
