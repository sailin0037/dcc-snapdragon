#!/system/bin/sh
dir=/data/adb/dcc
moddir=${0%/*}
if [ -e "$dir/catm-session" ]; then sh "$moddir/displayctl.sh" catm-stop; fi
# Keep presets.json available for a later installation.
rm -f "$dir/app-profiles-enabled" "$dir/app-profiles-paused" "$dir/app-profiles" "$dir/boot-matrix" \
    "$dir/runtime-boot" "$dir/baseline" "$dir/effective" "$dir/trial" \
    "$dir/foreground" "$dir/app-active" "$dir/.matrix-lock" "$dir/.presets-lock" \
    "$dir/.profile-worker-lock" "$dir/catm-config" "$dir/catm-session" "$dir/catm-ready" \
    "$dir/catm-error" "$dir/catm-blocked" "$dir/.catm-sampler-lock"
rmdir "$dir" 2>/dev/null || :
