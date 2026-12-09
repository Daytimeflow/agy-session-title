# Sourced by the MCP, hook, and install launchers.
check_node_version() {
  local candidate=$1
  [[ -f $candidate && -x $candidate ]] || return 1
  version=$("$candidate" -v </dev/null 2>/dev/null) || version=
  if [[ $version =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)([-+][[:alnum:].+-]+)?$ ]]; then
    major=$((10#${BASH_REMATCH[1]}))
    minor=$((10#${BASH_REMATCH[2]}))
    patch=$((10#${BASH_REMATCH[3]}))
    (( major >= 22 )) && return 0
  fi
  rejected+=("$candidate (${version:-version unavailable})")
  return 1
}

find_node() {
  local dir candidate version major minor patch
  local newest='' newest_major=-1 newest_minor=-1 newest_patch=-1
  local remaining=${PATH-}: rejected=()
  node_binary=

  while [[ -n $remaining ]]; do
    dir=${remaining%%:*}
    remaining=${remaining#*:}
    [[ $dir = /* ]] || continue
    candidate=$dir/node
    if check_node_version "$candidate"; then
      node_binary=$candidate
      return 0
    fi
  done
  for dir in /opt/homebrew/bin /usr/local/bin \
    "${HOME:+$HOME/.volta/bin}" "${HOME:+$HOME/.local/share/fnm/aliases/default/bin}" \
    "${HOME:+$HOME/.asdf/shims}" "${HOME:+$HOME/.local/share/mise/shims}"; do
    [[ -n $dir ]] || continue
    if check_node_version "$dir/node"; then
      node_binary=$dir/node
      return 0
    fi
  done
  if [[ -n ${HOME:-} ]]; then
    for candidate in "$HOME"/.nvm/versions/node/*/bin/node; do
      check_node_version "$candidate" || continue
      if (( major > newest_major
        || (major == newest_major && minor > newest_minor)
        || (major == newest_major && minor == newest_minor && patch > newest_patch) )); then
        newest=$candidate
        newest_major=$major newest_minor=$minor newest_patch=$patch
      fi
    done
    if [[ -n $newest ]]; then
      node_binary=$newest
      return 0
    fi
  fi

  printf '%s\n' 'Session Title: Node.js 22 or newer is required.' >&2
  if (( ${#rejected[@]} )); then
    printf '  Rejected: %s\n' "${rejected[@]}" >&2
  else
    printf '%s\n' '  No Node executable found.' >&2
  fi
  printf '%s\n' 'Install Node.js 22+ from https://nodejs.org/ or use a supported version manager, then put it on PATH.' >&2
  return 1
}
