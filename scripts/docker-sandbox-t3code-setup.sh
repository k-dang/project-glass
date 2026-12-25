#!/usr/bin/env bash
# Prepares a new Docker cloud sandbox for working on Glass from T3 Code.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

node_version=$(sed -n 's/^node = "\(.*\)"/\1/p' mise.toml)
pnpm_version=$(sed -n 's/^"npm:pnpm" = "\(.*\)"/\1/p' mise.toml)
npm_version=11.6.0
registry=https://registry.npmjs.org

# Electron's libraries and a virtual display. libnspr4 is named because Docker's build of libnss3
# doesn't depend on it, and T3 Code's server needs libatomic1.
sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends \
  libasound2t64 libatomic1 libgbm1 libgtk-3-0t64 libnspr4 libnss3 xauth xvfb

# Node and npm come from the npm registry so the network policy needs no extra host.
download=$(mktemp -d)
trap 'rm -rf "$download"' EXIT
mkdir "$download/node" "$download/npm"
curl -fsSL "$registry/node-linux-x64/-/node-linux-x64-$node_version.tgz" | tar xz -C "$download/node" --strip-components=1
curl -fsSL "$registry/npm/-/npm-$npm_version.tgz" | tar xz -C "$download/npm" --strip-components=1
sudo install "$download/node/bin/node" /usr/local/bin/node
sudo /usr/local/bin/node "$download/npm/bin/npm-cli.js" install --global --prefix /usr/local \
  "npm@$npm_version" "pnpm@$pnpm_version" t3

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
