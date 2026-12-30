#!/usr/bin/env bash
set -uo pipefail

config="/Volumes/My Shared Files/jit/config"
runner=$HOME/actions-runner

echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) waiting for the runner's configuration."
for _ in $(seq 1 300); do
  [ -s "$config" ] && break
  sleep 1
done

if [ -s "$config" ]; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) starting the just-in-time runner."
  "$runner/run.sh" --jitconfig "$(cat "$config")"
  status=$?
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) the runner ended ($status)."
else
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) no configuration at $config."
fi

sudo -n /sbin/shutdown -h now
