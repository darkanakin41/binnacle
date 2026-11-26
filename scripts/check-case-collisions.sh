#!/bin/sh
# Fails when two tracked paths differ only by case, extension aside: Windows and macOS see one file, and Vite resolves
# `./Overview` to either `Overview.tsx` or `overview.ts`.
set -eu
git ls-files | awk '
  { stem = $0; sub(/\.[^.\/]*$/, "", stem); key = tolower(stem)
    files[key] = files[key] "\n  " $0
    if (key in first && first[key] != stem) bad[key] = 1; else first[key] = stem }
  END { for (k in bad) { print "Paths that differ only by case:" files[k]; found = 1 } exit found }'
