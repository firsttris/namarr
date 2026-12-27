#!/usr/bin/env bash
# Builds namarr-<arch>.AppImage (+ .zsync, .sha256) into out/ from the server build in apps/server/dist
# (`bun run build` first). Used by CI, the release and for local builds; see docs/development.md.
#
#   packaging/appimage/build.sh x86_64 [aarch64]
#
# Needs an x86_64 Linux host with curl, unzip, sha256sum, appstreamcli, desktop-file-validate, zsyncmake
# and Docker or Podman (to copy ffmpeg and ffprobe out of the same image the Dockerfile uses).
#
# The AppImage holds the Bun runtime and the built server (usr/lib/namarr), not a `bun build --compile`
# binary: the server loads its SSR bundle, the client assets and the database migrations from files
# next to it, as in the Docker image, and a compiled binary would not find them.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ID=io.github.firsttris.namarr
PKG="$ROOT/packaging/appimage"
DIST="$ROOT/apps/server/dist"
WORK="${WORK:-$ROOT/build/appimage}"
OUT="${OUT:-$ROOT/out}"

# appimagetool and the AppImage runtime, pinned with their checksums: a replaced file stops the build.
# Without --runtime-file appimagetool would fetch the runtime from the changing release "continuous".
# Renovate does not know these pins: renew by hand.
APPIMAGETOOL=https://github.com/AppImage/appimagetool/releases/download/1.9.1/appimagetool-x86_64.AppImage
APPIMAGETOOL_SHA256=ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0
RUNTIME=https://github.com/AppImage/type2-runtime/releases/download/20251108
# shellcheck disable=SC2034 # read as ${!sum} per architecture
RUNTIME_X86_64_SHA256=2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d
# shellcheck disable=SC2034
RUNTIME_AARCH64_SHA256=00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444

# Bun in the version of `packageManager` (Renovate keeps it current), checked against the release's
# SHASUMS256.txt. x86_64 takes the baseline build, which also runs on CPUs without AVX2.
BUN_VERSION="$(sed -n 's/.*"packageManager": *"bun@\([^"]*\)".*/\1/p' "$ROOT/package.json")"
BUN_RELEASE="https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION"
# ffmpeg and ffprobe from the image the Dockerfile copies them from (static, no shared libraries)
FFMPEG_IMAGE="$(sed -n 's/^FROM \(docker.io\/mwader\/static-ffmpeg:[^ ]*\) AS ffmpeg$/\1/p' "$ROOT/docker/Dockerfile")"
VERSION="${VERSION:-$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$ROOT/package.json")}"
DATE="${DATE:-$(date -u +%Y-%m-%d)}"

[ $# -gt 0 ] || set -- x86_64
[ -f "$DIST/entry.js" ] || { echo "No server build in $DIST: run 'bun run build' first" >&2; exit 1; }
[ -n "$BUN_VERSION" ] && [ -n "$FFMPEG_IMAGE" ] && [ -n "$VERSION" ] || { echo "Versions not found" >&2; exit 1; }
ENGINE="${CONTAINER_ENGINE:-$(command -v docker || command -v podman || true)}"
[ -n "$ENGINE" ] || { echo "Docker or Podman needed for ffmpeg and ffprobe" >&2; exit 1; }

mkdir -p "$WORK" "$OUT"
cd "$WORK"
# Downloads $1 to $2 unless $2 is there with checksum $3; fails on another checksum
fetch() {
  if [ -f "$2" ] && echo "$3  $2" | sha256sum --check --strict --status; then return; fi
  curl -fsSL --retry 5 --retry-delay 5 --retry-all-errors -o "$2" "$1"
  echo "$3  $2" | sha256sum --check --strict
}
fetch "$APPIMAGETOOL" appimagetool "$APPIMAGETOOL_SHA256"
chmod +x appimagetool
curl -fsSL --retry 5 --retry-delay 5 --retry-all-errors -o bun-SHASUMS256.txt "$BUN_RELEASE/SHASUMS256.txt"

for arch in "$@"; do
  case "$arch" in
    x86_64) bun_zip=bun-linux-x64-baseline platform=linux/amd64 ;;
    aarch64) bun_zip=bun-linux-aarch64 platform=linux/arm64 ;;
    *) echo "Unknown architecture: $arch (x86_64 or aarch64)" >&2; exit 1 ;;
  esac
  upper="${arch^^}"
  dir="$WORK/AppDir-$arch"
  rm -rf "$dir" "bun-$arch"

  # Bun runtime
  sum="$(awk -v f="$bun_zip.zip" '$2 == f { print $1 }' bun-SHASUMS256.txt)"
  [ -n "$sum" ] || { echo "$bun_zip.zip not in SHASUMS256.txt of Bun $BUN_VERSION" >&2; exit 1; }
  fetch "$BUN_RELEASE/$bun_zip.zip" "bun-$arch.zip" "$sum"
  unzip -q "bun-$arch.zip" -d "bun-$arch"
  install -Dm755 "bun-$arch/$bun_zip/bun" "$dir/usr/bin/bun"

  # ffmpeg and ffprobe (copied out of the image, not run: works for both architectures on one host)
  "$ENGINE" pull -q --platform "$platform" "$FFMPEG_IMAGE" >/dev/null
  cid="$("$ENGINE" create --platform "$platform" "$FFMPEG_IMAGE" /ffprobe)"
  for tool in ffmpeg ffprobe; do
    rm -f "$tool-$arch"
    "$ENGINE" cp "$cid:/$tool" "$tool-$arch"
    install -Dm755 "$tool-$arch" "$dir/usr/bin/$tool"
  done
  "$ENGINE" rm "$cid" >/dev/null

  # The server as in the Docker image: entry.js, SSR bundle, client assets, migrations
  mkdir -p "$dir/usr/lib/namarr"
  cp -R "$DIST/." "$dir/usr/lib/namarr/"

  install -Dm644 "$ROOT/LICENSE" "$ROOT/NOTICE" -t "$dir/usr/share/licenses/namarr"
  cat > "$dir/usr/share/licenses/namarr/THIRD-PARTY.md" <<EOF
# Programs inside this AppImage

- Bun $BUN_VERSION (usr/bin/bun), MIT license: https://github.com/oven-sh/bun/blob/main/LICENSE.md
- ffmpeg and ffprobe from FFmpeg (usr/bin/ffmpeg, usr/bin/ffprobe), static build $FFMPEG_IMAGE, GPL:
  https://github.com/wader/static-ffmpeg (build scripts and the versions of every library),
  https://ffmpeg.org/legal.html
EOF

  # Desktop file and metadata named after the AppStream id: appstreamcli validate-tree (in appimagetool
  # and the catalog's test) warns otherwise, and a warning fails it
  install -Dm644 "$PKG/$ID.desktop" -t "$dir/usr/share/applications"
  mkdir -p "$dir/usr/share/metainfo"
  sed "s/@VERSION@/$VERSION/g; s/@DATE@/$DATE/g" "$PKG/$ID.appdata.xml" > "$dir/usr/share/metainfo/$ID.appdata.xml"
  install -Dm644 "$PKG/namarr.png" "$dir/usr/share/icons/hicolor/512x512/apps/namarr.png"
  install -Dm644 "$ROOT/docs/assets/icon.svg" "$dir/usr/share/icons/hicolor/scalable/apps/namarr.svg"
  install -Dm755 "$PKG/AppRun" "$dir/AppRun"
  cp "$PKG/$ID.desktop" "$PKG/namarr.png" "$dir/"
  ln -s namarr.png "$dir/.DirIcon"
  desktop-file-validate "$dir/$ID.desktop"
  appstreamcli validate-tree --no-net "$dir"

  sum="RUNTIME_${upper}_SHA256"
  fetch "$RUNTIME/runtime-$arch" "runtime-$arch" "${!sum}"
  rm -f "$OUT/namarr-$arch.AppImage" "$OUT/namarr-$arch.AppImage.zsync"
  # No FUSE needed for appimagetool itself (it is an AppImage too). --no-appstream: its check goes
  # online and fails on screenshots that reach main only with this change; validate-tree --no-net
  # above checks the same metadata offline
  (cd "$OUT" && APPIMAGE_EXTRACT_AND_RUN=1 ARCH="$arch" "$WORK/appimagetool" --no-appstream --runtime-file "$WORK/runtime-$arch" \
    -u "gh-releases-zsync|firsttris|namarr|latest|namarr-$arch.AppImage.zsync" \
    "$dir" "namarr-$arch.AppImage")
  (cd "$OUT" && sha256sum "namarr-$arch.AppImage" > "namarr-$arch.AppImage.sha256")
done
ls -l "$OUT"
