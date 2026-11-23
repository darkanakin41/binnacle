#!/bin/sh
# Renders src-tauri/icons, and the dev variant in src-tauri/icons/dev, from the SVG masters in src-tauri/icons/source.
# The small master draws 16 to 32 px, where the full one blurs; the full one draws every larger size.
set -eu
src=src-tauri/icons/source
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

render() { # master, output dir
  corepack pnpm tauri icon "$src/$1.svg" -o "$tmp/$1" >/dev/null
  corepack pnpm tauri icon "$src/$1-small.svg" -o "$tmp/$1-small" -p 16,24,32 >/dev/null
  mkdir -p "$2"
  cp "$tmp/$1-small/32x32.png" "$2/32x32.png"
  cp "$tmp/$1/128x128.png" "$tmp/$1/128x128@2x.png" "$tmp/$1/icon.png" "$tmp/$1/icon.icns" "$2/"
  corepack pnpm tauri icon "$src/$1.svg" -o "$tmp/$1-ico" -p 48,256 >/dev/null
  node scripts/pack-ico.mjs "$2/icon.ico" "$tmp/$1-small/16x16.png" "$tmp/$1-small/24x24.png" \
    "$tmp/$1-small/32x32.png" "$tmp/$1-ico/48x48.png" "$tmp/$1/64x64.png" "$tmp/$1-ico/256x256.png"
}

render bearing src-tauri/icons
render bearing-dev src-tauri/icons/dev
# The dev overlay (src-tauri/tauri.dev.conf.json) lists only the window and taskbar icons.
rm src-tauri/icons/dev/128x128.png src-tauri/icons/dev/128x128@2x.png src-tauri/icons/dev/icon.png
