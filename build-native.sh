#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ndk=${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to Android NDK r27d or newer.}
case "$(uname -s)" in
    Linux) host=linux-x86_64; suffix= ;;
    Darwin) host=darwin-x86_64; suffix= ;;
    MINGW*|MSYS*|CYGWIN*) host=windows-x86_64; suffix=.exe ;;
    *) printf '%s\n' 'Unsupported Rust build host.' >&2; exit 1 ;;
esac

linker="$ndk/toolchains/llvm/prebuilt/$host/bin/clang$suffix"
[ -x "$linker" ] || { printf '%s\n' 'Android NDK clang could not be found.' >&2; exit 1; }
if [ "$host" = windows-x86_64 ]; then linker=$(cygpath -m "$linker"); fi

export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$linker"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS="-C link-arg=--target=aarch64-linux-android31 -C link-arg=-Wl,-z,max-page-size=16384"
target_dir="$root/native/target"
cargo build --locked --release --target aarch64-linux-android \
    --manifest-path "$root/native/Cargo.toml" --target-dir "$target_dir"
mkdir -p "$root/module/bin"
cp "$target_dir/aarch64-linux-android/release/dcc-catm" "$root/module/bin/dcc-catm"
