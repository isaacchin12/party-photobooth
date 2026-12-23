#!/usr/bin/env bash
#
# Download every photo from the booth, one file at a time.
#
#   ADMIN_TOKEN=... BASE_URL=https://<your-app>.up.railway.app ./scripts/fetch-all.sh [dest-dir]
#   ADMIN_TOKEN=... BASE_URL=http://localhost:8000 ./scripts/fetch-all.sh
#
# Safe to re-run: files already present with the right size are skipped, so a
# dropped connection costs you one file rather than the whole archive. This is
# the option to reach for when /admin/archive.tar is too big to pull in one go.

set -euo pipefail

umask 077
DEST="${1:-$HOME/Downloads/photobooth-photos}"

if [ -z "${BASE_URL:-}" ] || [ -z "${ADMIN_TOKEN:-}" ]; then
  echo "BASE_URL and ADMIN_TOKEN must both be set." >&2
  echo "Usage: ADMIN_TOKEN=... BASE_URL=https://<your-app>.up.railway.app $0 [dest-dir]" >&2
  exit 1
fi

command -v curl >/dev/null || { echo "curl is required" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 is required (to read the manifest)" >&2; exit 1; }

mkdir -p "$DEST"

echo "Fetching manifest from ${BASE_URL} ..."
MANIFEST="$DEST/manifest.json"
curl -fsS --retry 5 --retry-delay 2 --retry-connrefused \
  -H "Authorization: Bearer ${ADMIN_TOKEN}" \
  -o "$MANIFEST" \
  "${BASE_URL}/admin/manifest.json"

# Emit "<session-id> <filename> <expected-size>" per line for the loop below.
ENTRIES=$(python3 -c '
import json, sys
data = json.load(open(sys.argv[1]))
for s in data["sessions"]:
    for f in s["files"]:
        print(s["id"], f["name"], f["size"])
' "$MANIFEST")

TOTAL=$(python3 -c '
import json, sys
data = json.load(open(sys.argv[1]))
print(data["session_count"], data["complete_count"], data["incomplete_count"])
' "$MANIFEST")
read -r N_SESSIONS N_COMPLETE N_INCOMPLETE <<< "$TOTAL"

echo "${N_SESSIONS} sessions on the volume (${N_COMPLETE} complete, ${N_INCOMPLETE} incomplete)"
echo

downloaded=0
skipped=0
failed=0

while read -r id name size; do
  [ -z "$id" ] && continue
  out="$DEST/$id/$name"
  mkdir -p "$DEST/$id"

  # Size match is the resume check — the server sends a real Content-Length, so
  # a partial file from an interrupted run won't match and gets re-fetched.
  if [ -f "$out" ]; then
    have=$(wc -c < "$out" | tr -d ' ')
    if [ "$have" = "$size" ]; then
      skipped=$((skipped + 1))
      continue
    fi
    echo "  re-fetching $id/$name (have ${have}B, want ${size}B)"
  fi

  route="/s/$id/$name"
  if [ "$name" = "print.jpg" ]; then
    route="/admin$route"
  fi
  if curl -fsS --retry 5 --retry-delay 2 --retry-connrefused \
      -H "Authorization: Bearer ${ADMIN_TOKEN}" \
      -o "$out.part" \
      "${BASE_URL}${route}"; then
    mv "$out.part" "$out"
    downloaded=$((downloaded + 1))
    echo "  got $id/$name"
  else
    rm -f "$out.part"
    failed=$((failed + 1))
    echo "  FAILED $id/$name" >&2
  fi
done <<< "$ENTRIES"

echo
echo "Downloaded ${downloaded}, already had ${skipped}, failed ${failed}."
echo "Photos are in: ${DEST}/"

if [ "$failed" -gt 0 ]; then
  echo "Re-run this script to retry the failures." >&2
  exit 1
fi
