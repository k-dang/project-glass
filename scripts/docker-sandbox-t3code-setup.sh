#!/usr/bin/env bash
# Prepares a new Docker cloud sandbox for working on Glass from T3 Code.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

scripts/docker-sandbox-setup.sh

sudo npm install --global --prefix /usr/local t3

# T3 Code's server reaches GitHub with Node's fetch, which skips the sandbox's proxy without this. The
# sandbox sets it, but its SSH server doesn't pass it on, so login shells load it from here.
proxy_line='export NODE_USE_ENV_PROXY=1'
grep -qxF "$proxy_line" /etc/sandbox-persistent.sh 2>/dev/null ||
  echo "$proxy_line" | sudo tee -a /etc/sandbox-persistent.sh >/dev/null

# The sandbox's proxy signs in HTTPS requests to GitHub, but not SSH.
sudo git config --system url.https://github.com/.insteadOf git@github.com:
# Assigned first, because set -e ignores a gh failure inside git config's arguments.
git_name=$(gh api user --jq '.name // .login')
git_email=$(gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"')
git config --global user.name "$git_name"
git config --global user.email "$git_email"
