#!/usr/bin/env bash
# Prepares a new Docker cloud sandbox for working on Glass from T3 Code.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

mise_version=2026.12.19

# Electron's libraries and a virtual display. libnspr4 is named because Docker's build of libnss3
# doesn't depend on it, and T3 Code's server needs libatomic1.
sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends \
  libasound2t64 libatomic1 libgbm1 libgtk-3-0t64 libnspr4 libnss3 xauth xvfb

# mise comes from the npm registry, which the network policy already allows. mise downloads Node from
# nodejs.org, so the policy must allow that too.
curl -fsSL "https://registry.npmjs.org/@jdxcode/mise-linux-x64/-/mise-linux-x64-$mise_version.tgz" |
  sudo tar xz -C /usr/local/bin --strip-components=2 package/bin/mise
mise trust --quiet
mise install

# `mise install` doesn't put its tools on PATH, and `t3` needs `node` there.
for tool in node npm pnpm; do
  tool_path=$(mise which "$tool")
  sudo ln -sf "$tool_path" "/usr/local/bin/$tool"
done
sudo npm install --global --prefix /usr/local t3

# T3 Code's server reaches GitHub with Node's fetch, which skips the sandbox's proxy without this. The
# sandbox sets it, but its SSH server doesn't pass it on, so login shells load it from here.
proxy_line='export NODE_USE_ENV_PROXY=1'
grep -qxF "$proxy_line" /etc/sandbox-persistent.sh 2>/dev/null ||
  echo "$proxy_line" | sudo tee -a /etc/sandbox-persistent.sh >/dev/null

# Chromium's pages crash when they fill the default 64 MB.
sudo mount -o remount,size=2g /dev/shm

# The sandbox's proxy signs in HTTPS requests to GitHub, but not SSH.
sudo git config --system url.https://github.com/.insteadOf git@github.com:
# Assigned first, because set -e ignores a gh failure inside git config's arguments.
git_name=$(gh api user --jq '.name // .login')
git_email=$(gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"')
git config --global user.name "$git_name"
git config --global user.email "$git_email"

pnpm install
