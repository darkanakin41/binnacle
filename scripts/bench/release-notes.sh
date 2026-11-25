#!/usr/bin/env bash
# release-notes.sh <summary.md>: appends the bench summary to the notes of the Forgejo release tagged on HEAD, so the
# trend shows on the releases page. Does nothing when semantic-release tagged no release on this commit.
set -euo pipefail

tag=$(git tag --points-at HEAD --list 'v*' | head -1)
[ -n "$tag" ] || { echo "no release tag on HEAD"; exit 0; }
api="$GITHUB_SERVER_URL/api/v1/repos/$GITHUB_REPOSITORY/releases"
auth="Authorization: token $RELEASE_TOKEN"
release=$(curl -fsS -H "$auth" "$api/tags/$tag")
id=$(node -p 'JSON.parse(require("fs").readFileSync(0)).id' <<< "$release")
node -e '
  const fs = require("fs");
  const body = JSON.parse(fs.readFileSync(0)).body ?? "";
  console.log(JSON.stringify({ body: `${body}\n\n### Bench\n\n${fs.readFileSync(process.argv[1], "utf8")}` }));
' "$1" <<< "$release" | curl -fsS -X PATCH -H "$auth" -H 'Content-Type: application/json' -d @- "$api/$id" > /dev/null
echo "bench summary added to the $tag release"
