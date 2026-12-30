#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
name=${1:-pikibun-ci}
building=$name-building

die() { echo "$1" >&2; exit 1; }

[[ "$name" =~ ^[A-Za-z0-9_.-]+$ ]] || die "Usage: $0 [image name, pikibun-ci by default]"
[ "$(uname -sm)" = "Darwin arm64" ] || die "tart builds macOS images on an Apple silicon Mac only."
for program in tart packer; do
  command -v "$program" > /dev/null || die "$program isn't installed (brew install cirruslabs/cli/tart hashicorp/tap/packer)."
done

if grep -qxF "$building" <<< "$(tart list --source local --quiet)"; then
  tart delete "$building"
fi

packer init "$here/image.pkr.hcl"
packer build -var "vm_name=$building" "$here/image.pkr.hcl"

if grep -qxF "$name" <<< "$(tart list --source local --quiet)"; then
  tart delete "$name"
fi
tart rename "$building" "$name"
echo "Built $name. The runner loop clones it for each job from now on."
