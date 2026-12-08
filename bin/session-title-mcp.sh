#!/usr/bin/env bash
set -euo pipefail
if [[ -z ${PLUGIN_ROOT:-} ]]; then
  script=${BASH_SOURCE[0]}
  for ((links = 0; links < 40; links++)); do
    [[ -L $script ]] || break
    dir=$(cd -- "$(dirname -- "$script")" && pwd -P)
    target=$(readlink -- "$script")
    [[ $target = /* ]] && script=$target || script=$dir/$target
  done
  [[ ! -L $script ]] || { printf '%s\n' 'Too many script symlinks' >&2; exit 1; }
  PLUGIN_ROOT=$(cd -- "$(dirname -- "$script")/.." && pwd -P)
fi
source "${PLUGIN_ROOT}/bin/find-node.sh"
find_node || exit 1
export PATH="${node_binary%/*}:${PATH:-/usr/bin:/bin}:/opt/homebrew/bin:/usr/local/bin${HOME:+:$HOME/.local/bin}"
exec "$node_binary" "${PLUGIN_ROOT}/dist/server.mjs" "$@"
