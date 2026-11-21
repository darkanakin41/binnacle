#!/usr/bin/env bash
# Uploads the given files to the Forgejo release of the pushed tag, and creates that release when it does not exist.
set -euo pipefail

api="$GITHUB_SERVER_URL/api/v1/repos/$GITHUB_REPOSITORY/releases"
auth="Authorization: token $RELEASE_TOKEN"
release=$(curl -fsS -H "$auth" "$api/tags/$GITHUB_REF_NAME" \
  || curl -fsS -X POST -H "$auth" -H 'Content-Type: application/json' \
    -d "{\"tag_name\": \"$GITHUB_REF_NAME\", \"name\": \"$GITHUB_REF_NAME\"}" "$api")
id=$(node -p 'JSON.parse(require("fs").readFileSync(0)).id' <<< "$release")
for file in "$@"; do
  curl -fsS -X POST -H "$auth" -F "attachment=@$file" "$api/$id/assets?name=$(basename "$file")" > /dev/null
done
