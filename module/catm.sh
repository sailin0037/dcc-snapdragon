# Sourced by displayctl.sh. Runtime transitions use its matrix lock.

catm_config=$state/catm-config
catm_session=$state/catm-session
catm_ready=$state/catm-ready
catm_error=$state/catm-error
catm_blocked=$state/catm-blocked
catm_binary=$moddir/bin/dcc-catm

validate_catm_profile() {
    case "$1" in
        catm_deep_black|catm_movie|catm_sweet_spot|catm_bit_bright|catm_esports_bright|catm_esports_only) ;;
        *) fail 'Choose a valid adaptive profile.' ;;
    esac
}

read_catm_config() {
    adaptive=off
    global_profile=-
adaptx=off
    if [ -s "$catm_config" ]; then read -r adaptive global_profile adaptx < "$catm_config"; fi
    : "${adaptx:=off}"
}

read_catm_session() {
    [ -s "$catm_session" ] && read -r catm_token catm_scope catm_profile catm_started catm_speed < "$catm_session"
}

read_catm_ready() {
    [ -s "$catm_ready" ] && read -r catm_ready_token catm_heartbeat catm_source < "$catm_ready" &&
        [ "$catm_ready_token" = "$catm_token" ]
}

check_catm_session() {
    read_catm_session || return 0
    local timestamp
    timestamp=$catm_started
    if read_catm_ready; then timestamp=$catm_heartbeat; fi
    if [ "$(uptime_seconds)" -gt "$((timestamp + 8))" ]; then
        write_state "$catm_error" 'Adaptive sampling timed out. DCC restored the manual grade.'
        stop_catm
    fi
}

stop_catm() {
    [ -e "$catm_session" ] || return 0
    rm -f "$catm_session" "$catm_ready" || fail 'Cannot release adaptive matrix control.'
    send_value "$(baseline)"
}

catm_status() {
    read_catm_config
    if read_catm_session; then
        phase=starting
        catm_source=-
        if read_catm_ready; then phase=active; fi
        printf '%s %s %s %s %s %s %s\n' "$adaptive" "$global_profile" "$phase" "$catm_scope" "$catm_profile" "${catm_source:--}" "$adaptx"
    elif [ -s "$catm_error" ]; then
        printf '%s %s error - - - %s\n' "$adaptive" "$global_profile" "$adaptx"
        cat "$catm_error"
    else
        printf '%s %s idle - - - %s\n' "$adaptive" "$global_profile" "$adaptx"
    fi
}

catm_platform() {
    [ "$(getprop ro.build.version.sdk)" = 36 ] || fail 'CATM requires the Android 16 (SDK 36) SurfaceFlinger interface.'
    [ "$(uname -m)" = aarch64 ] && [ -x "$catm_binary" ] || fail 'The ARM64 CATM binary is unavailable.'
}

reconcile_foreground() {
    local package matrix target scope token pending
    package=$1
    [ "$package" = - ] || validate_package "$package"
    if [ "$(cat "$state/foreground" 2>/dev/null)" = "$package" ]; then
        check_catm_session
        return
    fi

    matrix=
    if [ "$package" != - ] && profiles_enabled && [ -f "$profiles" ]; then
        matrix=$(awk -F '\t' -v package="$package" '$1 == package { print $2; exit }' "$profiles") ||
            fail 'Cannot read saved app profiles.'
    fi
    read_catm_config
    target=
    scope=
    case "$matrix" in
        catm:*)
            if [ "$adaptive" = on ]; then target=${matrix#catm:}; scope=app; fi
            matrix=
            ;;
        '')
            if [ "$adaptive" = on ] && [ "$global_profile" != - ] && [ "$package" != - ]; then
                target=$global_profile
                scope=global
            fi
            ;;
    esac

    if [ -n "$target" ] && [ ! -f "$catm_blocked" ]; then
        validate_catm_profile "$target"
        if read_catm_session && [ "$catm_profile" = "$target" ] && [ "$catm_scope" = "$scope" ] && [ "$catm_speed" = "$adaptx" ]; then
            write_state "$state/foreground" "$package"
            return
        fi
        stop_catm
        if [ -e "$state/trial" ] || [ -e "$state/app-active" ]; then send_value "$(baseline)"; fi
        rm -f "$state/trial" "$state/app-active" "$catm_error"
        pending=$(mktemp "$state/.catm.XXXXXX") || fail 'Cannot create an adaptive session.'
        token=${pending##*.}
        rm -f "$pending"
        write_state "$state/foreground" "$package"
        write_state "$catm_session" "$token $scope $target $(uptime_seconds) $adaptx"
        printf '%s %s\n' "$token" "$target"
        return
    fi

    stop_catm
    if [ -n "$matrix" ]; then
        send_value "$matrix"
        write_state "$state/app-active" "$package"
        rm -f "$state/trial"
    elif [ -f "$state/app-active" ]; then
        send_value "$(baseline)"
        rm -f "$state/app-active"
    fi
    write_state "$state/foreground" "$package"
}
