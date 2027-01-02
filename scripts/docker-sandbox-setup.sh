#!/usr/bin/env bash
# Installs what working on Glass needs in a new Docker cloud sandbox.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

mise_version=2026.12.19

# A new sandbox runs its own apt-get as it boots, which holds the lock.
for _ in $(seq 60); do
  sudo apt-get update -qq && break
  sleep 3
done

# Electron's libraries and a virtual display. libnspr4 is named because Docker's build of libnss3
# doesn't depend on it, and T3 Code's server needs libatomic1.
sudo DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=180 install -y -qq --no-install-recommends \
  libasound2t64 libatomic1 libgbm1 libgtk-3-0t64 libnspr4 libnss3 xauth xvfb

# mise comes from the npm registry, which the network policy already allows. mise downloads Node from
# nodejs.org and checks pnpm's provenance with sigstore, so the policy must allow those too.
curl -fsSL "https://registry.npmjs.org/@jdxcode/mise-linux-x64/-/mise-linux-x64-$mise_version.tgz" |
  sudo tar xz -C /usr/local/bin --strip-components=2 package/bin/mise
mise trust --quiet
mise install

# `mise install` doesn't put its tools on PATH.
for tool in node npm pnpm; do
  tool_path=$(mise which "$tool")
  sudo ln -sf "$tool_path" "/usr/local/bin/$tool"
done

scripts/docker-sandbox-start.sh

# Electron otherwise downloads its binary the first time it runs.
node apps/desktop/node_modules/electron/install.js
