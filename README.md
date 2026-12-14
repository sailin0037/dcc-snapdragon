<picture>
  <source media="(prefers-reduced-motion: no-preference)" srcset="docs/media/dcc-preview.gif" type="image/gif">
  <img src="docs/media/dcc-preview.png" alt="DCC before-and-after illustration showing the same scene in default colour and with the Deep Black matrix applied">
</picture>

# Display colour controller (DCC)

DCC is a KernelSU Next module by **sailin0037** for grading the display on rooted Snapdragon Android devices. Adjust contrast, black floor, saturation, colour temperature and RGB gain, then compare the result against default colour before applying it.

**[Download DCC 1v](DCC_1v.zip?raw=true)** · [Installation](#install) · [Architecture](#architecture) · [Build from source](#build-from-source)

## Install

1. On a rooted Snapdragon device, open **KernelSU Next Manager** and install [`DCC_1v.zip`](DCC_1v.zip?raw=true) from **Modules**.
2. Check the compatibility result on the install screen and reboot.
3. Open the **DCC** module’s **WebUI** in the manager.

The installer checks Qualcomm, Snapdragon or QTI signals from the kernel and Android, with an Adreno driver check as another signal. On upgrade it imports legacy presets and the boot matrix when DCC has no local copy, then disables the legacy module if present. [KernelSU Next installer source](https://github.com/KernelSU-Next/KernelSU-Next/blob/v3.2.0/userspace/ksud/src/module.rs)

DCC uses Android’s private SurfaceFlinger transaction `1015`. Support and visual output depend on your Android build. Confirm the result with a timed preview before selecting **Save to boot**. [Android 16 SurfaceFlinger source](https://android.googlesource.com/platform/frameworks/native/+/refs/heads/android16-release/services/surfaceflinger/SurfaceFlinger.cpp)

## Grade and compare

| What you want to do | WebUI control |
| --- | --- |
| Stage a grade | Use the sliders or numeric fields, start with a built-in preset such as **Deep Black**, or edit the coefficients under **Custom matrix command**. |
| Warm or cool a grade | Move **Kelvin** between **2500 K** and **10000 K**. **6500 K** restores the staged grade without the added tint. |
| Compare immediately | **Before** sends the default colour. **After** sends the staged grade. |
| Preview for 10 seconds | **Preview · 10s** restores the previous grade automatically. Use **Keep for session** to keep it, or **Revert** to restore the previous grade early. |
| Check shadow and highlight detail | **Display test patterns** shows near-black, grayscale and near-white swatches under the current grade. |
| Apply or persist | **Apply** uses the staged grade for the current session. **Save to boot** applies it and saves it for the next boot. |
| Recover the default colour | **Revert to boot matrix** restores the saved grade or uses default colour when none is saved. **Reset and clear boot matrix** disables the transform and clears boot replay. |

Kelvin adjusts the staged matrix using an approximate white-point tint. When you save a grade, DCC stores the resulting matrix with the tint included. [Mitchell Charity’s blackbody colour data](https://aibolem.github.io/PhotoN_demon_3T/rgbakelvin.html)

<details>
<summary>Custom presets and per-app grades</summary>

**Custom presets** stores named matrices. **Load** stages a preset and **Apply preset** sends it to the current session. **Export JSON** saves a backup in Android Downloads. Import from **Find files** or paste JSON, then use **Review import** to confirm which names will be added or replaced. Presets survive reboot, upgrades and module removal.

**Per-app profiles** assigns a copy of a preset or the staged matrix to an installed app or a package name. DCC applies the grade when that app comes to the foreground and restores default colour when you leave it for an unassigned app. Profiles and their pause setting persist across reboots.

</details>

<details>
<summary>Terminal commands</summary>

**Copy command** generates a `su -c` command for Termux. The editor accepts both the quoted `su -c` form and the plain `service call` form. **Run command** applies the matrix to the current session.

Apply the Deep Black matrix.

```sh
su -c 'service call SurfaceFlinger 1015 i32 1 f 1.24 f -0.06 f -0.01 f 0.0 f -0.06 f 1.24 f -0.01 f 0.0 f -0.06 f -0.06 f 1.29 f 0.0 f -0.05 f -0.05 f -0.05 f 1.0'
```

Disable the current custom matrix.

```sh
su -c 'service call SurfaceFlinger 1015 i32 0'
```

</details>

## Architecture

The WebUI stages a 4 × 4 affine colour matrix. Its editor displays output channels as rows and input channels plus offset as columns. The root controller validates the 16 values and sends them in column-major order via `service call`.

```mermaid
flowchart TD
    UI["DCC WebUI<br/>Sliders · presets · matrix editor"]
    Bridge["KernelSU Next<br/>ksu.exec"]
    Control["displayctl.sh<br/>Validate matrix · coordinate state"]
    Surface["Android SurfaceFlinger<br/>Transaction 1015"]
    Screen["Display"]
    State[("/data/adb/dcc<br/>Presets · boot matrix · app profiles")]
    Boot["service.sh<br/>Boot replay"]
    Worker["profile-worker.sh<br/>Foreground app monitor"]
    Watch["Detached preview timer"]

    UI --> Bridge --> Control --> Surface --> Screen
    Control <-->|"Read and write"| State
    Boot -->|"Restore saved matrix"| Control
    Boot -->|"Start monitor when enabled"| Worker
    Worker -->|"Foreground package"| Control
    Control -->|"Start 10-second preview timer"| Watch
    Watch -->|"Expire preview and restore"| Control
```

| Component | Role |
| --- | --- |
| [WebUI](module/webroot/index.html) · [controller client](module/webroot/app.js) | Stages edits, compares grades and calls the root controller through the manager bridge. Its [WebGL wallpaper](module/webroot/waves.js) pauses offscreen and uses a still for reduced motion or unavailable WebGL. |
| [Root controller](module/displayctl.sh) | Validates affine matrices, serialises matrix changes and sends the Binder call. A detached timer can roll back a preview after the WebUI closes. |
| [Boot service](module/service.sh) | Waits up to 180 seconds for Android boot completion and SurfaceFlinger, replays the boot matrix and launches the profile worker when enabled. |
| [Profile worker](module/profile-worker.sh) | Checks the resumed activity and can fall back to the focused window. It passes foreground changes to the root controller. |
| [Installer](module/customize.sh) · [uninstaller](module/uninstall.sh) | Detects compatible hardware, migrates legacy state and clears app profiles and the boot matrix on removal while retaining presets. |

DCC stores persistent settings under `/data/adb/dcc/`. The `presets.json` file is a JSON array of named entries with either 16 matrix numbers or an empty array to disable the transform. `boot-matrix` stores the startup grade and `app-profiles` stores package assignments.

## Build from source

From the project root on Linux or in Termux, install Info-ZIP’s `zip` package and run the builder. The output is a KernelSU Next install archive with `module.prop` and the module files at its root.

```sh
sh build.sh
```

In Termux you can send the ZIP directly to Android Downloads.

```sh
pkg install zip
sh build.sh /sdcard/Download/DCC_1v.zip
```

The [GitHub Actions workflow](.github/workflows/package.yml) checks shell and JavaScript syntax, builds and tests the ZIP, and attaches it to the run. Pushing a version tag such as `v1` also attaches the ZIP to a GitHub Release.

## Report a device issue

Include the device model, Android build, KernelSU Next version, DCC version and the steps that reproduce the issue. Installation output or the relevant lines from `logcat -s DCC` can help identify compatibility, boot replay or foreground detection problems.
