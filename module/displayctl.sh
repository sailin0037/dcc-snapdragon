#!/system/bin/sh
set -f
umask 077
export LC_ALL=C

state=/data/adb/dcc
saved=$state/boot-matrix
presets=$state/presets.json
profiles=$state/app-profiles
enabled=$state/app-profiles-enabled
paused=$state/app-profiles-paused
busybox=/data/adb/ksu/bin/busybox
moddir=${0%/*}
. "$moddir/catm.sh"

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

surface_call() {
    [ "$(service check SurfaceFlinger 2>/dev/null)" = 'Service SurfaceFlinger: found' ] ||
        fail 'SurfaceFlinger is unavailable.'
    if reply=$(su -c "service call SurfaceFlinger $*" 2>&1); then
        :
    else
        result=$?
        if [ "$result" -ne 127 ] || [ "$(id -u)" != 0 ]; then
            fail "su -c failed ($result): $reply"
        fi
        reply=$(service call SurfaceFlinger "$@" 2>&1) || fail "$reply"
    fi
    case "$reply" in
        'Result: Parcel(NULL)'|'Result: Parcel(00000000 '*')') ;;
        *) fail "Unexpected SurfaceFlinger reply: $reply" ;;
    esac
}

validate_matrix() {
    [ "$#" -eq 16 ] &&
        printf '%s\n' "$@" | awk '
            $0 !~ /^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$/ { invalid = 1 }
            $0 + 0 > 3.4028234e38 || $0 + 0 < -3.4028234e38 { invalid = 1 }
            (NR == 4 || NR == 8 || NR == 12) && $0 + 0 != 0 { invalid = 1 }
            NR == 16 && $0 + 0 != 1 { invalid = 1 }
            END { exit (invalid || NR != 16) }
        ' || fail 'Expected 16 finite floats with affine alpha (0, 0, 0, 1).'
}

apply_value() {
    if [ "$1" = off ]; then
        surface_call 1015 i32 0
        return
    fi
    # Globbing is disabled. Only validated numeric fields become Binder arguments.
    set -- $1
    validate_matrix "$@"
    for value do
        shift
        set -- "$@" f "$value"
    done
    surface_call 1015 i32 1 "$@"
}

write_state() {
    local pending
    pending=$(mktemp "$state/.write.XXXXXX") || fail 'Cannot stage DCC settings.'
    if ! printf '%s\n' "$2" > "$pending" || ! mv -f "$pending" "$1"; then
        rm -f "$pending"
        fail 'Cannot write DCC settings.'
    fi
}

init_runtime() {
    local boot_id
    boot_id=$(cat /proc/sys/kernel/random/boot_id) || fail 'Cannot read Android boot ID.'
    if [ "$(cat "$state/runtime-boot" 2>/dev/null)" != "$boot_id" ]; then
        rm -f "$state/baseline" "$state/effective" "$state/foreground" \
            "$state/app-active" "$state/trial" "$catm_session" "$catm_ready" \
            "$catm_error" "$catm_blocked" || fail 'Cannot clear previous display session.'
        write_state "$state/runtime-boot" "$boot_id"
    fi
}

baseline() {
    if [ -f "$state/baseline" ]; then cat "$state/baseline"; else printf '%s\n' off; fi
}

effective() {
    if [ -f "$state/effective" ]; then cat "$state/effective"; else baseline; fi
}

send_value() {
    apply_value "$1"
    write_state "$state/effective" "$1"
}

manual_value() {
    send_value "$1"
    write_state "$state/baseline" "$1"
    rm -f "$state/trial"
}

uptime_seconds() {
    local uptime rest
    read -r uptime rest < /proc/uptime || return 1
    printf '%s\n' "${uptime%%.*}"
}

read_trial() {
    {
        read -r trial_token &&
        read -r trial_deadline &&
        read -r trial_rollback
    } 2>/dev/null < "$state/trial"
}

restore_trial() {
    send_value "$trial_rollback"
    rm -f "$state/trial"
}

trial_remaining() {
    local now
    now=$(uptime_seconds) || fail 'Cannot read preview clock.'
    remaining=$((trial_deadline - now))
    if [ "$remaining" -le 0 ]; then
        restore_trial
        return 1
    fi
}

validate_package() {
    printf '%s\n' "$1" | awk '
        NR != 1 || $0 !~ /^[A-Za-z0-9_]+([.][A-Za-z0-9_]+)+$/ { invalid = 1 }
        END { exit (NR != 1 || invalid) }
    ' || fail 'Enter an Android package name such as com.example.app.'
}

profiles_enabled() {
    [ ! -f "$paused" ] && { [ -f "$enabled" ] || [ -s "$profiles" ]; }
}

preset_revision() {
    if [ -e "$presets" ]; then
        checksum=$("$busybox" sha256sum < "$presets") || return 1
        printf '%s\n' "${checksum%% *}"
    else
        printf '%s\n' 'missing'
    fi
}

current_user() {
    local user
    user=$(am get-current-user 2>/dev/null) || fail 'Cannot identify the current Android user.'
    case "$user" in ''|*[!0-9]*) fail 'Cannot identify the current Android user.' ;; esac
    printf '%s\n' "$user"
}

downloads_directory() {
    local user directory
    user=$(current_user) || exit 1
    for directory in "/storage/emulated/$user/Download" "/data/media/$user/Download"; do
        [ -d "$directory" ] && [ -r "$directory" ] && [ -x "$directory" ] &&
            [ ! -L "$directory" ] || continue
        printf '%s\n' "$directory"
        return
    done
    fail 'Android Downloads is unavailable.'
}

validate_download() {
    case "$1" in
        ''|.*|*/*|*[[:cntrl:]]*) fail 'Invalid Downloads filename.' ;;
        *.[jJ][sS][oO][nN]) ;;
        *) fail 'Select a JSON file from Downloads.' ;;
    esac
}

export_presets() {
    local user base directory file pending serial owner
    user=$(current_user) || exit 1
    for base in "/storage/emulated/$user" "/data/media/$user"; do
        directory=$base/Download
        [ -d "$base" ] && [ ! -L "$directory" ] || continue
        if [ ! -d "$directory" ]; then
            mkdir -m 0770 "$directory" 2>/dev/null || continue
            case "$base" in
                /data/media/*)
                    owner=$("$busybox" stat -c '%u:%g' "$base") &&
                        chown "$owner" "$directory" || fail 'Cannot set Downloads permissions.'
                    ;;
            esac
        fi
        pending=$(mktemp "$directory/.dcc-XXXXXX" 2>/dev/null) && break
    done
    [ -n "$pending" ] || fail 'Cannot create a file in Downloads.'
    trap 'rm -f "$pending"' EXIT
    if [ -e "$presets" ]; then
        cat "$presets" > "$pending" || fail 'Cannot copy saved presets.'
    else
        printf '%s\n' '[]' > "$pending" || fail 'Cannot write the preset backup.'
    fi
    case "$directory" in
        /data/media/*)
            owner=$("$busybox" stat -c '%u:%g' "$directory") || fail 'Cannot read Downloads permissions.'
            chown "$owner" "$pending" && chmod 0660 "$pending" ||
                fail 'Cannot give Android access to the backup.'
            ;;
    esac
    serial=0
    file=dcc-presets.json
    while [ -e "$directory/$file" ] || [ -L "$directory/$file" ]; do
        serial=$((serial + 1))
        file="dcc-presets-$serial.json"
    done
    mv -n "$pending" "$directory/$file" && [ ! -e "$pending" ] ||
        fail 'Cannot finish writing the backup in Downloads.'
    trap - EXIT
    printf '%s\n' "$directory/$file"
}

op=${1:-}
[ "$#" -gt 0 ] && shift
lock=

case "$op" in
    --locked)
        op=${1:-}
        [ "$#" -gt 0 ] && shift
        case "$op" in presets-*) ;; *) init_runtime ;; esac
        ;;
    trial-watch)
        "$busybox" sleep 10
        for attempt in 1 2 3; do
            if error=$("$busybox" sh "$0" trial-expire "$1" 2>&1); then exit 0; fi
            "$busybox" sleep 1
        done
        log -p w -t DCC "Preview rollback failed: $error"
        exit 1
        ;;
    catm-run)
        read_catm_session
        result=$("$catm_binary" run "$state" "$1" "$moddir" "$2" "${catm_speed:-off}" 2>&1)
        code=$?
        result=$(printf '%s\n' "${result:-Adaptive sampling stopped.}" | sed -n '1p')
        exec "$busybox" sh "$0" catm-finish "$1" "$result" "$code"
        ;;
    catm-probe)
        catm_platform
        if read_catm_session && read_catm_ready; then
            case "$catm_source" in
                histogram) printf '%s\n' 'CATM is receiving hardware histogram samples.'; exit ;;
                region) printf '%s\n' 'CATM is receiving SurfaceFlinger region brightness samples. Disable CATM to check matrix feedback.'; exit ;;
            esac
        fi
        mkdir -p "$state" || fail 'Cannot open DCC storage.'
        result=$("$busybox" timeout -k 2 8 "$catm_binary" probe "$state" 2>&1)
        code=$?
        "$busybox" sh "$0" catm-capability "$code" "$result" || exit "$?"
        [ "$code" -eq 0 ] || fail "${result:-The display sampling check timed out.}"
        printf '%s\n' "$result"
        exit
        ;;
    save|restore|reset|apply|preview|trial-*|profile-*|catm-*) lock=.matrix-lock ;;
    presets-read|presets-write|presets-export) lock=.presets-lock ;;
esac

if [ -n "$lock" ]; then
    mkdir -p "$state" || fail 'Cannot open DCC storage.'
    case "$op" in
        presets-export)
            result=$("$busybox" flock -x "$state/$lock" "$busybox" sh "$0" --locked "$op") || exit "$?"
            directory=${result%/*}
            owner_path=${directory%/*}
            user=${owner_path##*/}
            file=${result##*/}
            "$busybox" setsid "$busybox" timeout 2 content call --user "$user" --uri content://media \
                --method scan_file --arg "/storage/emulated/$user/Download/$file" </dev/null >/dev/null 2>&1 &
            printf '%s\n' "$file"
            exit
            ;;
        trial-start|profile-on|profile-set|profile-set-catm|profile-list|profile-tick|catm-config|catm-capability)
            result=$("$busybox" flock -x "$state/$lock" "$busybox" sh "$0" --locked "$op" "$@") || exit "$?"
            if [ "$op" = trial-start ]; then
                "$busybox" setsid "$busybox" sh "$0" trial-watch "${result%% *}" </dev/null >/dev/null 2>&1 &
                printf '%s\n' "$result"
            elif [ "$op" = profile-tick ]; then
                if [ -n "$result" ]; then
                    set -- $result
                    "$busybox" setsid "$busybox" sh "$0" catm-run "$1" "$2" </dev/null >/dev/null 2>&1 &
                fi
            else
                "$busybox" sh "$moddir/profile-worker.sh" start || exit "$?"
                if [ -n "$result" ]; then printf '%s\n' "$result"; fi
            fi
            exit "$?"
            ;;
        *) exec "$busybox" flock -x "$state/$lock" "$busybox" sh "$0" --locked "$op" "$@" ;;
    esac
fi

case "$op" in
    apply|preview|save|restore|reset|trial-start|trial-keep|trial-cancel)
        [ ! -e "$catm_session" ] || fail 'Manual controls are locked while CATM controls the display.'
        ;;
esac

case "$op" in
    apply|preview)
        [ "$#" -eq 0 ] || validate_matrix "$@"
        manual_value "${*:-off}"
        ;;
    save)
        validate_matrix "$@"
        pending=$(mktemp "$state/.matrix.XXXXXX") || fail 'Cannot stage the boot matrix.'
        trap 'rm -f "$pending"' EXIT
        printf '%s\n' "$*" > "$pending" || fail 'Cannot write the boot matrix.'
        manual_value "$*"
        mv -f "$pending" "$saved" || fail 'Matrix sent, but saving it for boot failed.'
        ;;
    restore)
        matrix=off
        if [ -f "$saved" ]; then matrix=$(cat "$saved") || fail 'Cannot read the boot matrix.'; fi
        manual_value "$matrix"
        ;;
    saved)
        [ ! -f "$saved" ] || cat "$saved"
        ;;
    reset)
        rm -f "$saved" || fail 'Cannot clear the saved boot matrix.'
        manual_value off
        ;;
    trial-start)
        [ "$#" -eq 0 ] || validate_matrix "$@"
        if read_trial && trial_remaining; then
            rollback=$trial_rollback
        else
            rollback=$(effective) || fail 'Cannot read the previous grade.'
        fi
        stamp=$(mktemp "$state/.preview.XXXXXX") || fail 'Cannot create a preview token.'
        token=${stamp##*.}
        rm -f "$stamp"
        now=$(uptime_seconds) || fail 'Cannot start the preview clock.'
        deadline=$((now + 10))
        send_value "${*:-off}"
        write_state "$state/trial" "$token
$deadline
$rollback"
        printf '%s 10\n' "$token"
        ;;
    trial-status)
        if read_trial && trial_remaining; then printf '%s %s\n' "$trial_token" "$remaining"; fi
        ;;
    trial-expire)
        if read_trial && [ "$1" = "$trial_token" ]; then restore_trial; fi
        ;;
    trial-keep|trial-cancel)
        read_trial && [ "$1" = "$trial_token" ] && trial_remaining || {
            printf '%s\n' 'That preview has ended.' >&2
            exit 76
        }
        if [ "$op" = trial-keep ]; then
            matrix=$(effective) || fail 'Cannot read the preview matrix.'
            write_state "$state/baseline" "$matrix"
            rm -f "$state/trial"
        else
            restore_trial
        fi
        ;;
    profile-list)
        if profiles_enabled; then printf '%s\n' on; else printf '%s\n' off; fi
        if [ -f "$profiles" ]; then cut -f 1 "$profiles"; fi
        ;;
    profile-set|profile-set-catm|profile-remove)
        package=$1
        [ "$#" -gt 0 ] && shift
        validate_package "$package"
        if [ "$op" = profile-set ]; then
            validate_matrix "$@"
        elif [ "$op" = profile-set-catm ]; then
            [ "$#" -eq 1 ] || fail 'Choose one adaptive profile.'
            validate_catm_profile "$1"
        fi
        pending=$(mktemp "$state/.profiles.XXXXXX") || fail 'Cannot stage app profiles.'
        trap 'rm -f "$pending"' EXIT
        if [ -f "$profiles" ]; then
            awk -F '\t' -v package="$package" '$1 != package' "$profiles" > "$pending" ||
                fail 'Cannot read saved app profiles.'
        fi
        if [ "$op" = profile-set ]; then
            printf '%s\t%s\n' "$package" "$*" >> "$pending" || fail 'Cannot write app profile.'
        elif [ "$op" = profile-set-catm ]; then
            printf '%s\tcatm:%s\n' "$package" "$1" >> "$pending" || fail 'Cannot write adaptive app profile.'
        elif [ "$(cat "$state/app-active" 2>/dev/null)" = "$package" ]; then
            send_value "$(baseline)"
            rm -f "$state/app-active"
        fi
        mv -f "$pending" "$profiles" || fail 'Cannot save app profiles.'
        rm -f "$state/foreground"
        case "$op" in profile-set*) rm -f "$paused" ;; esac
        ;;
    profile-on)
        write_state "$enabled" 1
        rm -f "$paused"
        ;;
    profile-off)
        if [ -f "$state/app-active" ]; then
            send_value "$(baseline)"
        fi
        if read_catm_session && [ "$catm_scope" = app ]; then stop_catm; fi
        write_state "$paused" 1
        rm -f "$enabled" "$state/foreground" "$state/app-active"
        ;;
    profile-tick)
        reconcile_foreground "$1"
        ;;
    catm-status)
        catm_status
        ;;
    catm-config)
        [ "$#" -eq 3 ] || fail 'Choose adaptive mode, global profile and AdaptX setting.'
        case "$1" in
            on) catm_platform ;;
            off) ;;
            *) fail 'Choose on or off for CATM.' ;;
        esac
        [ "$2" = - ] || validate_catm_profile "$2"
        case "$3" in on|off) ;; *) fail 'Choose on or off for AdaptX.' ;; esac
        read_catm_config
        write_state "$catm_config" "$1 $2 $3"
        rm -f "$state/foreground"
        if [ "$1" = off ] || [ "$adaptive" = off ]; then rm -f "$catm_blocked" "$catm_error"; fi
        if [ "$1" = off ] || { read_catm_session && { [ "$catm_scope" = global ] && [ "$catm_profile" != "$2" ] || [ "$catm_speed" != "$3" ]; }; }; then
            stop_catm
        fi
        ;;
    catm-finish)
        if read_catm_session && [ "$1" = "$catm_token" ]; then
            write_state "$catm_error" "$2"
            if [ "${3:-1}" -eq 2 ]; then write_state "$catm_blocked" 1; fi
            stop_catm
        fi
        ;;
    catm-capability)
        case "$1" in
            0) rm -f "$catm_blocked" "$catm_error" "$state/foreground" ;;
            2)
                write_state "$catm_error" "$2"
                write_state "$catm_blocked" 1
                stop_catm
                ;;
        esac
        ;;
    catm-stop)
        stop_catm
        ;;
    app-packages)
        pm list packages -3 | sed -n 's/^package://p' | sort
        ;;
    presets-export)
        export_presets
        ;;
    downloads-list)
        directory=$(downloads_directory) || exit 1
        set +f
        for file in "$directory"/*.[jJ][sS][oO][nN]; do
            [ -f "$file" ] && [ ! -L "$file" ] || continue
            name=${file##*/}
            case "$name" in *[[:cntrl:]]*) continue ;; esac
            printf '%s\n' "$name"
        done
        ;;
    downloads-read)
        [ "$#" -eq 1 ] || fail 'Select one JSON file.'
        validate_download "$1"
        directory=$(downloads_directory) || exit 1
        file=$directory/$1
        [ -f "$file" ] && [ ! -L "$file" ] || fail 'The file is no longer in Downloads.'
        size=$("$busybox" stat -c '%s' "$file") || fail 'Cannot read the file size.'
        [ "$size" -le 524288 ] || fail 'Choose a preset JSON file under 512 KB.'
        cat "$file" || fail 'Cannot open the JSON file.'
        ;;
    presets-read)
        revision=$(preset_revision) || fail 'Cannot read the preset file.'
        printf '%s\n' "$revision"
        if [ "$revision" = missing ]; then
            printf '%s\n' '[]'
        else
            cat "$presets" || fail 'Cannot read the preset file.'
        fi
        ;;
    presets-write)
        [ "$#" -eq 2 ] || fail 'Expected a preset file revision and JSON array.'
        case "$2" in
            '['*']') ;;
            *) fail 'Preset data must be a JSON array.' ;;
        esac
        revision=$(preset_revision) || fail 'Cannot read the preset file.'
        if [ "$1" != "$revision" ]; then
            printf '%s\n' 'Another session changed the preset file. Try again.' >&2
            exit 75
        fi
        write_state "$presets" "$2"
        ;;
    *) fail 'Unknown DCC operation.' ;;
esac
