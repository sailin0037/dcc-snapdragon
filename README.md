<picture>
  <source media="(prefers-reduced-motion: no-preference)" srcset="docs/media/dcc-preview.gif" type="image/gif">
  <img src="docs/media/dcc-preview.png" alt="Default colour and Display colour controller for Snapdragon’s Deep Black grade compared on the same photograph of Vestrahorn">
</picture>

<sub>Vestrahorn photograph by <a href="https://unsplash.com/photos/vestrahorn-mountain-reflected-on-icelandic-beach-ruWkmt3nU58">Luca Micheli</a>, cropped and colour-graded for this preview.</sub>

# Display colour controller for Snapdragon

Display colour controller for Snapdragon is a KernelSU Next module by **sailin0037** for grading the display on rooted Snapdragon Android devices. Adjust contrast, black floor, saturation, colour temperature and RGB gain, then compare the result against default colour before applying it.

**[Download Display colour controller for Snapdragon](https://github.com/sailin0037/display-colour-controller-for-snapdragon/releases/latest/download/Display-colour-controller-for-Snapdragon-1.1v.zip)** · [Installation](#install) · [Adaptive tone mapping](#adaptive-tone-mapping) · [Benchmarks](#benchmarks) · [Architecture](#architecture) · [Build from source](#build-from-source)

## Install

1. Download [`Display-colour-controller-for-Snapdragon-1.1v.zip`](https://github.com/sailin0037/display-colour-controller-for-snapdragon/releases/latest/download/Display-colour-controller-for-Snapdragon-1.1v.zip), then install it from **Modules** in **KernelSU Next Manager** on your rooted Snapdragon device.
2. Check the compatibility result on the install screen and reboot.
3. Open the **Display colour controller for Snapdragon** module’s **WebUI** in the manager.

The installer checks Qualcomm, Snapdragon or QTI signals from the kernel and Android, with an Adreno driver check as another signal. On upgrade it imports legacy presets and the boot matrix when Display colour controller for Snapdragon has no local copy, then disables the legacy module if present. [KernelSU Next installer source](https://github.com/KernelSU-Next/KernelSU-Next/blob/v3.2.0/userspace/ksud/src/module.rs)

Display colour controller for Snapdragon uses Android’s private SurfaceFlinger transaction `1015`. Support and visual output depend on your Android build. Confirm the result with a timed preview before selecting **Save to boot**. [Android 16 SurfaceFlinger source](https://android.googlesource.com/platform/frameworks/native/+/refs/heads/android16-release/services/surfaceflinger/SurfaceFlinger.cpp)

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

Kelvin adjusts the staged matrix using an approximate white-point tint. When you save a grade, Display colour controller for Snapdragon stores the resulting matrix with the tint included. [Mitchell Charity’s blackbody colour data](https://aibolem.github.io/PhotoN_demon_3T/rgbakelvin.html)

<details>
<summary>Custom presets and per-app grades</summary>

**Custom presets** stores named matrices. **Load** stages a preset and **Apply preset** sends it to the current session. **Export JSON** saves a backup in Android Downloads. Import from **Find files** or paste JSON, then use **Review import** to confirm which names will be added or replaced. Presets survive reboot, upgrades and module removal.

**Per-app profiles** assigns a copy of a preset, the staged matrix or an adaptive profile to an app. Display colour controller for Snapdragon switches grades as the foreground app changes and restores the manual grade when no rule applies. Profiles and their pause setting persist across reboots.

</details>

<details>
<summary>Terminal commands</summary>

**Copy command** generates a `su -c` command for Termux. The editor accepts both the quoted `su -c` form and the plain `service call` form. **Run command** applies the matrix to the current session.

If your manager’s WebView requires Android’s clipboard menu, touch and hold the command editor and choose **Paste**.

Apply the Deep Black matrix.

```sh
su -c 'service call SurfaceFlinger 1015 i32 1 f 1.24 f -0.06 f -0.01 f 0.0 f -0.06 f 1.24 f -0.01 f 0.0 f -0.06 f -0.06 f 1.29 f 0.0 f -0.05 f -0.05 f -0.05 f 1.0'
```

Disable the current custom matrix.

```sh
su -c 'service call SurfaceFlinger 1015 i32 0'
```

</details>

## Adaptive tone mapping

Content-aware tone mapping (CATM) adjusts contrast and black floor as scenes change. It is off by default and uses the SurfaceFlinger interface on ARM64 Android 16 (SDK 36). Display colour controller for Snapdragon tries the display composer’s hardware histogram first and falls back to SurfaceFlinger region brightness when the histogram is unavailable. AdaptX is an optional 50 Hz adaptive mode for gaming; regular adaptive mode runs at 20 Hz. AdaptX uses more resources than regular adaptive mode.

1. In the WebUI, open **Adaptive tone mapping** and select **Check sampling**. Keep the screen awake. The check reports which source returned a sample.
2. Select **Enable CATM**. Leave **Default for unassigned apps** on **Use per-app rules only** to limit sampling to apps you select.
3. Under **Per-app profiles**, choose an app, set **Profile type** to **Adaptive tone mapping**, then choose one of the six profiles and select **Assign to app**.

| Profile | Black floor, bright to dark | Contrast, bright to dark |
| --- | ---: | ---: |
| OLED Deep Black | −0.055 → −0.015 | 1.24 → 1.16 |
| Cinema / Movie HDR | −0.045 → +0.010 | 1.20 → 1.12 |
| Enemy Spot (Sweet Spot) | 0.000 → +0.032 | 1.14 → 1.24 |
| Bit Bright (Indoor/Outdoor) | +0.015 → +0.045 | 1.16 → 1.26 |
| Esports Bright (High Vis) | +0.025 → +0.060 | 1.20 → 1.32 |
| Extreme Esports Only | +0.035 → +0.075 | 1.25 → 1.38 |

A foreground app’s static or adaptive assignment takes precedence over the global adaptive default. If no active rule applies, Display colour controller for Snapdragon uses the current manual grade. While CATM owns the matrix, the WebUI and root controller lock direct manual changes. **Disable CATM** releases the matrix and restores the manual or applicable static app grade. If neither sampler can start, Display colour controller for Snapdragon restores the manual grade. A successful sampling check, toggling CATM off and on, or a reboot allows another attempt.

With a manual grade applied, CATM uses that matrix as its base. Apply a Kelvin, RGB, saturation, or custom matrix before enabling CATM to keep that colour balance. The selected adaptive profile then adjusts contrast and black floor after the base matrix. When the manual grade is off, the profile supplies its own full grade, including its saturation and RGB gains. Turning CATM off restores the original base matrix.

The foreground watcher stops the adaptive session when Android leaves its awake power state, including always-on display and sleep. This releases the region listener or hardware sampler and restores the manual grade. On wake, Display colour controller for Snapdragon checks the current app again before starting a fresh session.

The Rust daemon polls the hardware histogram at up to 20 Hz and uses the dark and bright quartiles. When it falls back, SurfaceFlinger sends a single median brightness value for a central area. The daemon receives no screenshots or pixel buffers and holds the last grade on static content. Both sources use time-based smoothing and rate-limited matrix updates. Device support and resource usage depend on the firmware. [Android 16 RegionSamplingThread](https://android.googlesource.com/platform/frameworks/native/+/refs/heads/android16-release/services/surfaceflinger/RegionSamplingThread.cpp)

When region brightness stays below 0.003 for 400 ms, CATM fades back to the base grade even if no further callbacks arrive. Brightness above 0.005 brings the adaptive grade back gradually. With either source, Display colour controller for Snapdragon limits the adaptive RGB slopes uniformly when a neutral input at 85% would clip. The black-floor offset stays in place. A custom base grade and highly saturated colours can still clip.

With CATM off and a steady mid-brightness scene, **Check sampling** can also test whether the region sampler sees Display colour controller for Snapdragon’s matrix. It reads the scene, applies a brief temporary lift, restores the original grade and checks the scene again. The result can be inconclusive if the scene changes or a callback times out.

On the POCO F7 running HyperOS `OS3.0.303.0.WOLCNXM`, the display composer returned `UNSUPPORTED` for hardware histograms. Region brightness drove global and per-app profiles, blocked manual matrix writes while active, and restored the manual grade when disabled. Kelvin preview, timed rollback, grade replay and preset transfers also passed on that phone.

The same F7 preserved the base matrix’s RGB gains while adapting, released the sampler on sleep, and started a fresh region session on wake. A temporary black-floor offset test on an unchanged scene returned the same median before, during and after the offset change. On this firmware and sampling path, the tested Display colour controller for Snapdragon matrix did not feed back into region brightness.

## Benchmarks

Measured during live BGMI gameplay on a POCO F7 (Snapdragon 8s Gen 4) running HyperOS `OS3.0.303.0.WOLCNXM`. Display colour controller for Snapdragon build 14 used SurfaceFlinger region brightness. The active CATM run used BGMI’s **OLED Deep Black** rule for three 8-second windows.

| Metric with CATM active | Result |
| --- | ---: |
| Rust daemon CPU | 0.46% of one core |
| SurfaceFlinger sampling thread CPU | 0.61% of one core |
| Mean interval between sampled frame presents | 8.37 ms |
| Sampled frame intervals over 20 ms | 0 / 374 |

A separate experiment alternated between one and two regions for three 8-second windows per setup. Display colour controller for Snapdragon v1 ships with one region.

| Sampling experiment | One region | Two regions |
| --- | ---: | ---: |
| SurfaceFlinger sampling thread CPU | 0.56% of one core | 0.68% of one core |
| RenderEngine thread group CPU | 0.36% of one core | 0.37% of one core |
| Mean interval between sampled frame presents | 8.55 ms | 8.46 ms |
| Sampled frame intervals over 20 ms | 0 / 374 | 1 / 374 |

The CPU figures are specific to the listed process or thread group. The frame figures come from SurfaceFlinger’s recent BGMI layer timings. Both runs measure performance under the listed conditions. GPU cost, battery impact, and the frame-time difference between CATM on and off remain unmeasured.

## Architecture

The WebUI stages a 4 × 4 affine colour matrix. Its editor displays output channels as rows and input channels plus offset as columns. The root controller validates the 16 values and sends them in column-major order via `service call`.

```mermaid
flowchart TD
    UI["Display colour controller for Snapdragon WebUI<br/>Sliders · presets · matrix editor"]
    Bridge["KernelSU Next<br/>ksu.exec"]
    Control["displayctl.sh<br/>Validate matrix · coordinate state"]
    Surface["Android SurfaceFlinger<br/>Transaction 1015"]
    Screen["Display"]
    State[("/data/adb/dcc<br/>Presets · boot matrix · app profiles")]
    Boot["service.sh<br/>Boot replay"]
    Worker["profile-worker.sh<br/>Foreground app monitor"]
    Adaptive["Rust CATM daemon<br/>Scene brightness · smoothing"]
    Sampler["SurfaceFlinger AIDL<br/>Hardware histogram or region brightness"]
    Watch["Detached preview timer"]

    UI --> Bridge --> Control --> Surface --> Screen
    Control <-->|"Read and write"| State
    Boot -->|"Restore saved matrix"| Control
    Boot -->|"Start monitor when enabled"| Worker
    Worker -->|"Foreground package"| Control
    Control -->|"Grant adaptive matrix ownership"| Adaptive
    Sampler -->|"HSV Value buckets or median brightness"| Adaptive
    Adaptive -->|"Rate-limited matrix updates"| Surface
    Control -->|"Start 10-second preview timer"| Watch
    Watch -->|"Expire preview and restore"| Control
```

| Component | Role |
| --- | --- |
| [WebUI](module/webroot/index.html) · [controller client](module/webroot/app.js) | Stages edits, compares grades and calls the root controller through the manager bridge. Its [WebGL wallpaper](module/webroot/waves.js) pauses offscreen and uses a still for reduced motion or unavailable WebGL. |
| [Root controller](module/displayctl.sh) | Validates affine matrices, serialises matrix changes and sends the Binder call. A detached timer can roll back a preview after the WebUI closes. |
| [Boot service](module/service.sh) | Waits up to 180 seconds for Android boot completion and SurfaceFlinger, replays the boot matrix and launches the profile worker when enabled. |
| [Profile worker](module/profile-worker.sh) | Checks wakefulness for CATM and identifies the foreground app from the resumed activity or focused window. |
| [CATM daemon](native/src/daemon.rs) · [Binder client](native/src/surface.rs) | Caches display Binder handles, selects a supported brightness source and updates the matrix while it owns the session. |
| [Installer](module/customize.sh) · [uninstaller](module/uninstall.sh) | Detects compatible hardware, migrates legacy state and clears app profiles and the boot matrix on removal while retaining presets. |

Display colour controller for Snapdragon stores persistent settings under `/data/adb/dcc/`. The `presets.json` file is a JSON array of named entries with either 16 matrix numbers or an empty array to disable the transform. `boot-matrix` stores the startup grade, `app-profiles` stores package assignments, and `catm-config` stores the adaptive toggle and global profile.

## Build from source

From the project root on Linux or in Termux, install Info-ZIP’s `zip` package and run the builder. The output is a KernelSU Next install archive with `module.prop` and the module files at its root.

```sh
sh build.sh
```

In Termux you can send the ZIP directly to Android Downloads.

```sh
pkg install zip
sh build.sh /sdcard/Download/Display-colour-controller-for-Snapdragon-1.1v.zip
```

To rebuild the Rust daemon, install the Android NDK and the Rust ARM64 Android target, then run `build-native.sh` with `ANDROID_NDK_HOME` set to the NDK path. `build.sh` packages the resulting binary with the module.

```sh
rustup target add aarch64-linux-android
sh build-native.sh
sh build.sh
```

The [GitHub Actions workflow](.github/workflows/package.yml) checks shell and JavaScript syntax, runs the Rust tests, rebuilds the daemon, checks the ZIP, and attaches it to the run. Pushing a version tag such as `v1` also attaches the ZIP to a GitHub Release.

## Report a device issue

Include the device model, Android build, KernelSU Next version, Display colour controller for Snapdragon version and the steps that reproduce the issue. Installation output or the relevant lines from `logcat -s Display colour controller for Snapdragon` can help identify compatibility, boot replay or foreground detection problems.
