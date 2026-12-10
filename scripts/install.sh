#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'HELP'
Usage: scripts/install.sh [--symlink] [--rebuild] [--dir PATH] [--help]
  --symlink   Link the checkout or extracted release to the install location.
  --rebuild   Install build dependencies and regenerate dist/ from source.
  --dir PATH  Set the plugin destination directory for a manual install.
              Default: ~/.gemini/config/plugins/agy-session-title
HELP
}

link_only=false
rebuild=false
destination=
while (( $# )); do
  case $1 in
    --symlink) link_only=true; shift ;;
    --rebuild) rebuild=true; shift ;;
    --dir)
      [[ -n ${2:-} && $2 != -* ]] || { echo 'Expected a path after --dir.' >&2; exit 2; }
      destination=$2
      shift 2 ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; printf 'Unknown argument: %s\n' "$1" >&2; exit 2 ;;
  esac
done

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
manual=false
if [[ -n $destination ]]; then
  manual=true
  [[ $destination = /* ]] || destination=$PWD/$destination
else
  destination=${HOME:?HOME is required}/.gemini/config/plugins/agy-session-title
fi
cd -- "$root"
source bin/find-node.sh
find_node
node_dir=$(cd -- "${node_binary%/*}" && pwd -P)
export PATH="$node_dir:${PATH:-/usr/bin:/bin}"
node_binary=$node_dir/node

if [[ $rebuild == true || ! -d dist ]]; then
  if [[ ! -f package-lock.json || ! -f scripts/build-server.mjs ]]; then
    echo 'Build sources are unavailable. Install from a complete release or build in a source checkout.' >&2
    exit 1
  fi
  command -v npm >/dev/null || { echo 'npm is required to build from source.' >&2; exit 1; }
  npm ci
  npm run build
fi
for bundle in app.html cli.mjs hook.mjs server.mjs worker.mjs; do
  [[ -s dist/$bundle ]] || { printf 'Missing dist/%s. Use a complete release or run with --rebuild.\n' "$bundle" >&2; exit 1; }
done
chmod +x bin/*.sh bin/agy-title-cli.mjs

copy_plugin_files() {
  local target=$1 kind=$2
  local files=(dist plugin.json hooks.json mcp_config.json bin rules skills LICENSE README.md README.zh-CN.md)
  [[ ! -f CHANGELOG.md ]] || files+=(CHANGELOG.md)
  cp -R -- "${files[@]}" "$target/"
  mkdir -- "$target/assets" "$target/scripts"
  cp -- assets/logo.svg assets/hero-promo-zh.png assets/hero-promo.png "$target/assets/"
  cp -- scripts/install.sh scripts/uninstall.sh scripts/install.ps1 scripts/uninstall.ps1 "$target/scripts/"
  printf '%s\n' "$kind" > "$target/.agy-session-title-install-copy"
}

if [[ $link_only == false && $manual == false ]] && command -v agy >/dev/null; then
  # The native CLI copies the whole supplied directory, so give it only the runtime files.
  staged=$(mktemp -d "${TMPDIR:-/tmp}/agy-session-title.XXXXXXXX")
  trap 'rm -rf -- "$staged"' EXIT
  copy_plugin_files "$staged" agy
  (
    cd -- "$staged"
    agy plugin validate . --strict
    agy plugin install .
  )
else
  destination=${destination%/}
  case ${destination##*/} in
    ''|.|..) printf 'Invalid plugin destination: %s\n' "$destination" >&2; exit 2 ;;
  esac
  if [[ -e $destination || -L $destination ]]; then
    if [[ ! $destination -ef $root ]]; then
      printf 'Plugin destination already exists: %s\nRemove it with scripts/uninstall.sh or choose another --dir.\n' "$destination" >&2
      exit 1
    fi
  else
    mkdir -p -- "$(dirname -- "$destination")"
    if [[ $link_only == true ]]; then
      ln -s -- "$root" "$destination"
    else
      mkdir -- "$destination"
      trap 'rm -rf -- "$destination"' EXIT
      copy_plugin_files "$destination" manual
      trap - EXIT
    fi
  fi
  printf 'Installed plugin files at %s\n' "$destination"
  echo 'Reload plugins or restart Antigravity to discover the files.'
fi

printf 'Verify with: %q %q --help\n' "$node_binary" "$destination/bin/agy-title-cli.mjs"
echo 'Open Session Title in Antigravity, or ask the assistant to call open_session_title_panel.'
echo 'If title writes are disconnected, send a message in the active session to trigger the bridge or click “Connect to edit titles” in the panel.'
