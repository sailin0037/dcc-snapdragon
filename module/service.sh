#!/system/bin/sh
MODDIR=${0%/*}
state=/data/adb/dcc
[ -f "$state/boot-matrix" ] || [ -f "$state/app-profiles-enabled" ] || [ -s "$state/app-profiles" ] ||
    grep -qs '^on ' "$state/catm-config" || exit 0

attempt=0
until [ "$(getprop sys.boot_completed)" = 1 ] &&
      [ "$(service check SurfaceFlinger 2>/dev/null)" = 'Service SurfaceFlinger: found' ]; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 180 ]; then
        log -p w -t DCC 'Startup skipped: Android or SurfaceFlinger was not ready'
        exit 1
    fi
    sleep 1
done

if [ -f "$state/boot-matrix" ] && ! result=$(sh "$MODDIR/displayctl.sh" restore 2>&1); then
    log -p w -t DCC "Boot replay failed: $result"
fi
if ! result=$(sh "$MODDIR/profile-worker.sh" start 2>&1); then
    log -p w -t DCC "$result"
fi
