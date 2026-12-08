#!/usr/bin/env bash

# Keep Node startup off the host's synchronous Stop path.
printf '{}\n'
[[ ${AGY_SESSION_TITLE_HOOK:-} != 1 && -n ${PLUGIN_DATA:-} ]] || exit 0
settings_path=$PLUGIN_DATA/settings.json
[[ -f $settings_path ]] || exit 0
IFS= read -r -d '' -n 16384 settings < "$settings_path" || :
mode_pattern='"mode"[[:space:]]*:[[:space:]]*"background"'
[[ ${settings:-} =~ $mode_pattern ]] || exit 0

if [[ -z ${PLUGIN_ROOT:-} ]]; then
  script=${BASH_SOURCE[0]}
  for ((links = 0; links < 40; links++)); do
    [[ -L $script ]] || break
    dir=$(cd -- "$(dirname -- "$script")" && pwd -P) || exit 0
    target=$(readlink -- "$script") || exit 0
    [[ $target = /* ]] && script=$target || script=$dir/$target
  done
  [[ ! -L $script ]] || exit 0
  PLUGIN_ROOT=$(cd -- "$(dirname -- "$script")/.." && pwd -P) || exit 0
fi
source "${PLUGIN_ROOT}/bin/find-node.sh" || exit 0
find_node || exit 0
export PATH="${node_binary%/*}:${PATH:-/usr/bin:/bin}:/opt/homebrew/bin:/usr/local/bin${HOME:+:$HOME/.local/bin}"

# Duplicate the host input before entering an asynchronous list, which would
# otherwise assign /dev/null to stdin. The dispatcher bounds its own reads.
(
  "$node_binary" "${PLUGIN_ROOT}/dist/hook.mjs" <&3 3<&- >/dev/null 2>&1 &
) 3<&0
