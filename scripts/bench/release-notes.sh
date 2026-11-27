#!/usr/bin/env bash
# release-notes.sh <tag> <summary.md>: appends the bench summary to the notes of the GitHub release <tag>, so the trend
# shows on the releases page.
set -euo pipefail

{ gh release view "$1" --json body --jq .body; printf '\n### Bench\n\n'; cat "$2"; } > release-notes.md
gh release edit "$1" --notes-file release-notes.md
echo "bench summary added to the $1 release"
