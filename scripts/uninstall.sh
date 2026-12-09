#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'HELP'
Usage: scripts/uninstall.sh [--purge-data] [--dir PATH] [--help]
  --purge-data  Also delete standard App and CLI plugin data, including settings,
                rollback records, and cached credentials. Custom data paths are preserved.
  --dir PATH    Remove the plugin at a custom installation path.
                Default: ~/.gemini/config/plugins/agy-session-title
HELP
}

purge=false
destination=
while (( $# )); do
  case $1 in
    --purge-data) purge=true; shift ;;
    --dir)
      [[ -n ${2:-} && $2 != -* ]] || { echo 'Expected a path after --dir.' >&2; exit 2; }
      destination=$2
      shift 2 ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; printf 'Unknown argument: %s\n' "$1" >&2; exit 2 ;;
  esac
done

standard=${HOME:?HOME is required}/.gemini/config/plugins/agy-session-title
destination=${destination:-$standard}
destination=${destination%/}
case ${destination##*/} in
  ''|.|..) printf 'Invalid plugin destination: %s\n' "$destination" >&2; exit 2 ;;
esac

if [[ -e $destination || -L $destination ]]; then
  if [[ ! -f $destination/plugin.json ]] || ! grep -Eq '^[[:space:]]*"name"[[:space:]]*:[[:space:]]*"agy-session-title"[[:space:]]*[,}]' "$destination/plugin.json"; then
    printf 'Cannot identify an agy-session-title installation at %s\n' "$destination" >&2
    exit 1
  fi
  if [[ -L $destination ]]; then
    rm -- "$destination"
  else
    if [[ -e $destination/.git || -L $destination/.git || -e $destination/src || -L $destination/src ]]; then
      printf 'Refusing to remove a directory containing .git or src: %s\n' "$destination" >&2
      exit 1
    fi
    marker=$destination/.agy-session-title-install-copy
    if [[ ! -f $marker || -L $marker ]]; then
      printf 'Refusing to remove a directory without the installer marker: %s\n' "$destination" >&2
      exit 1
    fi
    if [[ $destination == "$standard" && $(< "$marker") == agy ]] && command -v agy >/dev/null; then
      agy plugin uninstall agy-session-title
    else
      rm -rf -- "$destination"
    fi
  fi
  printf 'Uninstalled plugin from %s\n' "$destination"
else
  printf 'No plugin installation found at %s\n' "$destination"
fi

if [[ $purge == true ]]; then
  for surface in antigravity antigravity-cli; do
    data=$HOME/.gemini/$surface/plugin_data/agy-session-title
    if [[ -L $data ]]; then
      rm -- "$data"
    elif [[ -d $data ]]; then
      rm -rf -- "$data"
    fi
  done
  echo 'Removed standard App and CLI plugin data and cached credentials.'
else
  echo 'Plugin settings, rollback data, and cached credentials were preserved.'
fi
echo 'Reload plugins or restart Antigravity.'
