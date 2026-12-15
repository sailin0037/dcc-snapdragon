#!/system/bin/sh

dcc_lower() {
    printf '%s' "$1" | LC_ALL=C tr '[:upper:]' '[:lower:]'
}

dcc_qualcomm() {
    case "$1" in
        qualcomm*|qcom|qti|snapdragon*) return 0 ;;
        *) return 1 ;;
    esac
}

dcc_snapdragon_device() {
    for dcc_node in /sys/devices/soc0/family /sys/bus/soc/devices/soc0/family \
        /sys/devices/soc0/machine /sys/bus/soc/devices/soc0/machine; do
        dcc_soc=$(cat "$dcc_node" 2>/dev/null) || continue
        if dcc_qualcomm "$(dcc_lower "$dcc_soc")"; then
            dcc_match='Kernel SoC'
            return 0
        fi
    done

    if dcc_qualcomm "$(dcc_lower "$(getprop ro.boot.hardware)")"; then
        dcc_match='Boot hardware'
        return 0
    fi
    dcc_gpu=$(cat /sys/class/kgsl/kgsl-3d0/gpu_model 2>/dev/null) || dcc_gpu=
    case "$(dcc_lower "$dcc_gpu")" in
        adreno*)
            dcc_match='Adreno driver'
            return 0
            ;;
    esac

    if dcc_qualcomm "$dcc_chip_vendor"; then
        dcc_match='SoC vendor'
        return 0
    fi
    case "$dcc_chip_vendor" in
        ''|unknown|n/a|none)
            if dcc_qualcomm "$dcc_chip_hardware"; then
                dcc_match='Android hardware'
                return 0
            fi
            ;;
    esac
    return 1
}

dcc_migrate() (
    umask 077
    state=/data/adb/dcc
    legacy=/data/adb/oled_display_studio
    previous=/data/adb/modules/oled_display_studio

    if [ ! -f "$state/.legacy-imported" ] &&
       { [ -f "$legacy/presets.json" ] || [ -f "$legacy/boot-matrix" ]; }; then
        mkdir -p "$state" || return 1
        for file in presets.json boot-matrix; do
            [ -f "$legacy/$file" ] && [ ! -e "$state/$file" ] || continue
            pending=$(mktemp "$state/.import.XXXXXX") || return 1
            if ! cat "$legacy/$file" > "$pending" || ! mv -n "$pending" "$state/$file"; then
                rm -f "$pending"
                return 1
            fi
            rm -f "$pending"
        done
        touch "$state/.legacy-imported" || return 1
        ui_print "- Imported previous module settings"
    fi

    if [ -f "$previous/module.prop" ] && [ ! -e "$previous/disable" ] &&
       grep -qx 'id=oled_display_studio' "$previous/module.prop"; then
        touch "$previous/disable" || return 1
        ui_print "- Disabled the previous module"
    fi
)

dcc_vendor=$(getprop ro.soc.manufacturer)
dcc_chip_vendor=$(dcc_lower "$dcc_vendor")
dcc_chip_hardware=$(dcc_lower "$(getprop ro.hardware)")

ui_print ""
ui_print "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
ui_print "  DISPLAY COLOUR CONTROLLER FOR SNAPDRAGON"
ui_print "  $(grep_prop version "$MODPATH/module.prop")  ·  Created by $(grep_prop author "$MODPATH/module.prop")"
ui_print "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
ui_print "  Vendor    ${dcc_vendor:-Not reported}"
ui_print "  Hardware  ${dcc_chip_hardware:-Not reported}"
ui_print ""

if ! dcc_snapdragon_device; then
    abort "Unsupported device. This module is only for Snapdragon chips."
fi

ui_print "  Compatibility   Snapdragon verified"
ui_print "  Detected via    $dcc_match"
dcc_migrate || abort "Could not migrate the previous DCC module."
set_perm "$MODPATH/bin/dcc-catm" 0 0 0755
ui_print "  Next            Reboot, then open WebUI"
ui_print ""
