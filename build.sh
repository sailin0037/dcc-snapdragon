#!/bin/sh
set -eu

source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
output="$source_dir/Display-colour-controller-for-Snapdragon-1.1v.zip"
if [ "$#" -gt 0 ]; then
    output_dir=$(CDPATH= cd -- "$(dirname -- "$1")" && pwd)
    output="$output_dir/$(basename -- "$1")"
fi
command -v zip >/dev/null || { printf '%s\n' 'Install zip (Termux: pkg install zip).' >&2; exit 1; }

build_dir=$(mktemp -d "$(dirname -- "$output")/.dcc-build.XXXXXX")
archive="$build_dir/module.zip"
trap 'rm -f "$archive"; rmdir "$build_dir"' EXIT
(
    cd "$source_dir/module"
    zip -q -MM "$archive" module.prop customize.sh service.sh uninstall.sh displayctl.sh profile-worker.sh catm.sh \
        bin/dcc-catm \
        webroot/index.html webroot/app.js webroot/style.css webroot/waves.js webroot/agate.webp
)
mv -f "$archive" "$output"
printf '%s\n' "$output"
