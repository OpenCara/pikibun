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

# The compiled crates under shared-deps (their .rlib and .rmeta), each with its inode, listed once the restore is done
# (empty when nothing was restored) and again by save(): a line only the second list has is a crate the job's builds
# compiled, whether new or rebuilt in place (rustc writes a new file and renames it over the old one). Inodes, not
# mtimes, since a build may touch what it only used, and names alone would miss a crate built again under its name.
restored_list="$temp/cargo-cache-restored.list"
compiled() {
  local deps="$cargo_home/targets/shared-deps"
  [[ -d "$deps" ]] || return 0
  find "$deps" -type f \( -name '*.rlib' -o -name '*.rmeta' \) -exec ls -i {} + 2>/dev/null | awk '{ print $1, $NF }' | LC_ALL=C sort
}

restore() {
  local object="cargo/$CARGO_CACHE_KEY.tar.zst" found="" exact=false
  if r2 s3api head-object --bucket "$BUCKET" --key "$object" >/dev/null 2>&1; then
    found="$object"
    exact=true
  else
    found=$(r2 s3api list-objects-v2 --bucket "$BUCKET" --prefix "cargo/$CARGO_CACHE_PREFIX" --query 'reverse(sort_by(Contents, &LastModified))[0].Key' --output text 2>/dev/null || true)
    [[ "$found" == "None" ]] && found=""
  fi
  echo "CARGO_CACHE_HIT=$exact" >> "$GITHUB_ENV"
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
  if [[ "$exact" == "true" ]]; then
    if r2 s3api copy-object --bucket "$BUCKET" --key "$found" --copy-source "$BUCKET/$found" --metadata-directive REPLACE --metadata "used=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >/dev/null; then
      echo "Marked $found as used: the bucket keeps it 14 more days."
    else
      echo "::warning::Couldn't mark $found as used; the bucket deletes it 14 days after it was last marked or written."
    fi
  fi
}

save() {
  if [[ -z "${CARGO_CACHE_KEY:-}" ]]; then
    echo "No cache key: .github/actions/cargo didn't run in this job."
    return 0
  fi
  if [[ "${CARGO_CACHE_R2:-}" == "off" ]]; then
    echo "Nothing to save to: no R2 bucket or keys here."
    return 0
  fi
  # What the job's builds wrote under shared-deps, which a restored cache should have spared them. An exact restore
  # that the builds still added to is saved again: otherwise a cache that no longer fits the builds (a crate rebuilt
  # for an environment the key doesn't name, or units huacnlee/cargo collected) stays so until the lockfiles change.
  # Compiled crates alone count (their .rlib and .rmeta), not the bookkeeping a build that compiles nothing may write.
  local names="" count=0
  if [[ -f "$restored_list" ]]; then
    names=$(compiled | LC_ALL=C comm -13 "$restored_list" - | awk '{ print $2 }' \
      | sed -E 's#.*/##; s#^lib##; s#-[0-9a-f]{8,}\.(rlib|rmeta)$##' | sort -u)
  fi
  if [[ -n "$names" ]]; then
    count=$(printf '%s\n' "$names" | wc -l | tr -d ' ')
    echo "The builds compiled $count crates into shared-deps: $(printf '%s\n' "$names" | sed -n '1,60p' | tr '\n' ' ')"
    if [[ "${CARGO_CACHE_HIT:-}" == "true" && -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
      { echo "### Rust: $count crates compiled despite an exact cache restore"; echo; echo "So cargo/$CARGO_CACHE_KEY.tar.zst is saved again, unless it outgrew its limit (the save's log says)."; echo;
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
  local began took bytes
  began=$(seconds)
  tar -c -C "$cargo_home" "${dirs[@]}" | zstd -T0 -3 -q -o "$archive" -f
  bytes=$(wc -c < "$archive" | tr -d ' ')
  echo "Packed ${dirs[*]} in $(( $(seconds) - began )) s."
  # huacnlee/cargo's collection is off in CI (action.yml), so a cache keeps every build it was given until its month
  # ends (the key's prefix names it). One that grew past this is a cache that something rebuilds every run.
  if (( bytes > ${CARGO_CACHE_MAX_BYTES:-4000000000} )); then
    echo "::warning::cargo/$CARGO_CACHE_KEY.tar.zst would be $(( bytes / 1000000 )) MB, more than ${CARGO_CACHE_MAX_BYTES:-4000000000} bytes: not saving it. The crates listed above are what grew it."
    rm -f "$archive"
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
