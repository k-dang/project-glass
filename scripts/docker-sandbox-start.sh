#!/usr/bin/env bash
# Readies a Docker cloud sandbox made from Glass's template. The Docker Sandboxes Plugin runs it once
# the Thread's branch is checked out.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Chromium's pages crash when they fill the default 64 MB. A template doesn't keep the larger size.
sudo mount -o remount,size=2g /dev/shm

pnpm install
