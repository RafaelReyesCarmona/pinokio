#!/usr/bin/env bash
# Builds tray/host/bin/pinokio-tray.exe. Needs Rust (https://rustup.rs).
cd "$(dirname "$0")" || exit 1
# Outside the project: electron-builder packs every file it finds here.
target=$(node -p "require('path').join(require('os').tmpdir(), 'pinokio-tray-build')")
cargo build --release --locked --target x86_64-pc-windows-msvc --target-dir "$target" || exit 1
mkdir -p bin && cp "$target/x86_64-pc-windows-msvc/release/pinokio-tray.exe" bin/
