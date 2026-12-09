#!/usr/bin/env bash

run_pre() {
  [[ ${AGY_SESSION_TITLE_HOOK:-} != 1 && -n ${PLUGIN_DATA:-} ]] || return 1
  local settings_path=$PLUGIN_DATA/settings.json settings script dir target links
  local disabled_pattern='"enabled"[[:space:]]*:[[:space:]]*false[[:space:]]*[,}]'
  if [[ -f $settings_path ]]; then
    IFS= read -r -d '' -n 16384 settings < "$settings_path" || :
    [[ ${settings:-} =~ $disabled_pattern ]] && return 1
  fi

  if [[ -z ${PLUGIN_ROOT:-} ]]; then
    script=${BASH_SOURCE[0]}
    for ((links = 0; links < 40; links++)); do
      [[ -L $script ]] || break
      dir=$(cd -- "$(dirname -- "$script")" && pwd -P) || return 1
      target=$(readlink -- "$script") || return 1
      [[ $target = /* ]] && script=$target || script=$dir/$target
    done
    [[ ! -L $script ]] || return 1
    PLUGIN_ROOT=$(cd -- "$(dirname -- "$script")/.." && pwd -P) || return 1
  fi
  export PLUGIN_ROOT
  source "${PLUGIN_ROOT}/bin/find-node.sh" || return 1
  find_node || return 1
  export PATH="${node_binary%/*}:${PATH:-/usr/bin:/bin}:/opt/homebrew/bin:/usr/local/bin${HOME:+:$HOME/.local/bin}"
  "$node_binary" "${PLUGIN_ROOT}/dist/hook.mjs" --pre
}

# Keep the host response valid even if Node or the installed bundle is unavailable.
if output=$(run_pre) && [[ -n $output ]]; then
  printf '%s\n' "$output"
else
  printf '{}\n'
fi
