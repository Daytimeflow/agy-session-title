# Sourced by the MCP and Stop launchers.
find_node() {
  local dir candidate version major minor patch
  local newest='' newest_major=-1 newest_minor=-1 newest_patch=-1
  node_binary=$(type -P node) && return 0
  for dir in /opt/homebrew/bin /usr/local/bin \
    "${HOME:+$HOME/.volta/bin}" "${HOME:+$HOME/.local/share/fnm/aliases/default/bin}" \
    "${HOME:+$HOME/.asdf/shims}" "${HOME:+$HOME/.local/share/mise/shims}"; do
    if [[ -n $dir && -f $dir/node && -x $dir/node ]]; then
      node_binary=$dir/node
      return 0
    fi
  done
  if [[ -n ${HOME:-} ]]; then
    for candidate in "$HOME"/.nvm/versions/node/*/bin/node; do
      [[ -f $candidate && -x $candidate ]] || continue
      version=${candidate%/bin/node}
      [[ ${version##*/} =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || continue
      major=${BASH_REMATCH[1]} minor=${BASH_REMATCH[2]} patch=${BASH_REMATCH[3]}
      if (( 10#$major > newest_major
        || (10#$major == newest_major && 10#$minor > newest_minor)
        || (10#$major == newest_major && 10#$minor == newest_minor && 10#$patch > newest_patch) )); then
        newest=$candidate
        newest_major=$((10#$major)) newest_minor=$((10#$minor)) newest_patch=$((10#$patch))
      fi
    done
    if [[ -n $newest ]]; then
      node_binary=$newest
      return 0
    fi
  fi
  printf '%s\n' 'Session Title: Node.js 22 or newer is required. Put node on PATH or install it with a supported version manager.' >&2
  return 1
}
