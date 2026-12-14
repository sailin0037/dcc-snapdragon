#!/system/bin/sh
set -f
umask 077

state=/data/adb/dcc
busybox=/data/adb/ksu/bin/busybox
moddir=${0%/*}
lock=$state/.profile-worker-lock

catm_enabled() {
    [ ! -f "$state/catm-blocked" ] &&
        read -r mode global < "$state/catm-config" && [ "$mode" = on ]
}

should_run() {
    [ ! -e "$moddir/disable" ] && [ ! -e "$moddir/remove" ] || return 1
    [ ! -s "$state/catm-session" ] || return 0
    if [ -s "$state/catm-config" ] && catm_enabled; then
        [ "$global" != - ] && return 0
        [ -s "$state/app-profiles" ] && [ ! -f "$state/app-profiles-paused" ] && return 0
    fi
    [ -s "$state/app-profiles" ] && [ ! -f "$state/app-profiles-paused" ] &&
        awk -F '\t' '$2 !~ /^catm:/ { found = 1; exit } END { exit !found }' "$state/app-profiles"
}

if [ "$1" = start ]; then
    should_run || exit 0
    if ! touch "$lock"; then
        printf '%s\n' 'Cannot open app profile storage.' >&2
        exit 1
    fi
    if ! "$busybox" flock -n "$lock" "$busybox" true; then exit 0; fi
    "$busybox" setsid "$busybox" flock -n "$lock" "$busybox" sh "$0" run </dev/null >/dev/null 2>&1 &
    for attempt in 1 2 3 4 5; do
        "$busybox" sleep .2
        if ! "$busybox" flock -n "$lock" "$busybox" true; then exit 0; fi
    done
    printf '%s\n' 'App monitoring could not start.' >&2
    exit 1
fi

foreground_package() {
    local dump package known=0
    if dump=$(dumpsys -t 2 activity top-resumed 2>/dev/null); then
        package=$(printf '%s\n' "$dump" | awk '
            /^[[:space:]]*packageName=/ {
                sub(/^[[:space:]]*packageName=/, "")
                if ($1 ~ /^[A-Za-z0-9_]+([.][A-Za-z0-9_]+)+$/) print $1
                exit
            }
        ')
        if [ -n "$package" ]; then printf '%s\n' "$package"; return; fi
        case "$dump" in *'ACTIVITY MANAGER TOP-RESUMED'*) known=1 ;; esac
    fi

    if dump=$(dumpsys -t 2 activity activities 2>/dev/null); then
        package=$(printf '%s\n' "$dump" | awk '
            /^[[:space:]]*(topResumedActivity|mTopResumedActivity|mResumedActivity|ResumedActivity)[:=]/ {
                for (i = 1; i <= NF; i++) {
                    if ($i ~ /^[A-Za-z0-9_.]+\//) {
                        split($i, component, "/")
                        if ($1 ~ /^ResumedActivity[:=]/) { package = component[1]; exit }
                        if ($1 !~ /^mResumedActivity[:=]/ || package == "") package = component[1]
                        break
                    }
                }
            }
            END { if (package != "") print package }
        ')
        if [ -n "$package" ]; then printf '%s\n' "$package"; return; fi
        case "$dump" in *'ACTIVITY MANAGER ACTIVITIES'*) known=1 ;; esac
    fi

    if dump=$(dumpsys -t 2 window 2>/dev/null); then
        package=$(printf '%s\n' "$dump" | awk '
            /^[[:space:]]*m(FocusedApp|CurrentFocus)[[:space:]]*=/ {
                if (index($0, "null")) available = 1
                for (i = 1; i <= NF; i++) {
                    if ($i ~ /^[A-Za-z0-9_.]+\//) {
                        split($i, component, "/")
                        if ($1 ~ /^mFocusedApp/) { package = component[1]; exit }
                        if (package == "") package = component[1]
                        break
                    }
                }
            }
            END {
                if (package != "") print package
                else if (available) print "-"
            }
        ')
        if [ -n "$package" ]; then printf '%s\n' "$package"; return; fi
    fi
    [ "$known" = 1 ] || return 1
    printf '%s\n' -
}

display_awake() {
    local dump
    dump=$(dumpsys -t 2 power 2>/dev/null) || return 1
    printf '%s\n' "$dump" | awk '
        /^[[:space:]]*mWakefulness=/ {
            awake = ($1 == "mWakefulness=Awake")
            exit
        }
        END { exit !awake }
    '
}

[ "$1" = run ] || exit 1
last_error=
while should_run; do
    if [ -s "$state/catm-config" ] && catm_enabled && ! display_awake; then
        package=-
    else
        package=$(foreground_package) || package=
    fi
    if [ -n "$package" ]; then
        if error=$("$busybox" sh "$moddir/displayctl.sh" profile-tick "$package" 2>&1); then
            last_error=
        elif [ "$error" != "$last_error" ]; then
            log -p w -t DCC "App profile failed: $error"
            last_error=$error
        fi
    else
        if [ -s "$state/catm-session" ]; then
            "$busybox" sh "$moddir/displayctl.sh" profile-tick - >/dev/null 2>&1
        fi
        if [ "$last_error" != unavailable ]; then log -p w -t DCC 'Foreground activity is unavailable.'; fi
        last_error=unavailable
    fi
    "$busybox" sleep 1
done
