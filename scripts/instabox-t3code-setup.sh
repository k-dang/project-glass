#!/usr/bin/env bash
# Prepares a new instabox machine for working on Glass from T3 Code.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

mise_version=2026.12.19

# Electron's libraries and a virtual display. T3 Code's server needs libatomic1.
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
  libasound2t64 libatomic1 libgbm1 libgtk-3-0t64 libnspr4 libnss3 xauth xvfb

mkdir -p ~/.local/bin ~/.config/mise
curl -fsSL "https://registry.npmjs.org/@jdxcode/mise-linux-x64/-/mise-linux-x64-$mise_version.tgz" |
  tar xz -C ~/.local/bin --strip-components=2 package/bin/mise

# The machine has its own Node 22 in /usr/local/bin, so mise's shims go first on PATH. T3 Code starts
# outside the repository, where the shims need the global config to find a version.
path_line='export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"'
grep -qxF "$path_line" ~/.profile 2>/dev/null || echo "$path_line" >>~/.profile
eval "$path_line"
ln -sf "$PWD/mise.toml" ~/.config/mise/config.toml
mise trust --quiet
mise install
npm install --global t3
mise reshim

# instabox's proxy signs in HTTPS requests to GitHub, but not SSH.
gh auth setup-git
git config --global url.https://github.com/.insteadOf git@github.com:
# Assigned first, because set -e ignores a gh failure inside git config's arguments.
git_name=$(gh api user --jq '.name // .login')
git_email=$(gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"')
git config --global user.name "$git_name"
git config --global user.email "$git_email"

pnpm install
