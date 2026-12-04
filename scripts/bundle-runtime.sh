#!/bin/zsh
set -eu
cd "${0:A:h:h}"
source scripts/check-build-environment.sh
mkdir -p vendor
if [[ ! -x vendor/node/bin/node ]]; then
  archive="${TMPDIR:-/tmp}/sessionstream-node-v24.3.0.tar.gz"
  curl -L --fail https://nodejs.org/dist/v24.3.0/node-v24.3.0-darwin-arm64.tar.gz -o "$archive"
  curl -L --fail https://nodejs.org/dist/v24.3.0/SHASUMS256.txt -o "${archive}.sha"
  checksum=$(awk '$2 == "node-v24.3.0-darwin-arm64.tar.gz" {print $1}' "${archive}.sha")
  [[ ${#checksum} == 64 ]] || { echo 'Node archive checksum was not found.' >&2; exit 1; }
  echo "$checksum  $archive" | shasum -a 256 -c -
  tar -xzf "$archive" -C vendor
  mv vendor/node-v24.3.0-darwin-arm64 vendor/node
fi
# Finder metadata is not runtime content and can be protected by macOS.
copy_tree() {
  node --input-type=module - "$1" "$2" <<'JS'
import {cpSync} from 'node:fs';
import path from 'node:path';
cpSync(process.argv[2], process.argv[3], {
  recursive:true,
  filter: source => !['.DS_Store', '__MACOSX'].includes(path.basename(source)) && !path.basename(source).startsWith('._')
});
JS
}
credential_identity="${SESSIONSTREAM_MAC_SIGNING_IDENTITY:--}"
credential_signing=(--force --sign "$credential_identity" --identifier dev.loyah.sessionstream.account-credentials)
if [[ "$credential_identity" != - ]]; then
  [[ "$credential_identity" == "Developer ID Application: "* ]] || {
    echo 'SESSIONSTREAM_MAC_SIGNING_IDENTITY must name a Developer ID Application certificate.' >&2
    exit 1
  }
  credential_signing+=(--timestamp)
fi
node scripts/build-cloud-codec.mjs
build_dir="${SESSIONSTREAM_BUILD_DIR:-build}"
for plugin in "$build_dir/SessionStream_artefacts/Release/VST3/SessionStream.vst3" "$build_dir/SessionStream_artefacts/Release/AU/SessionStream.component" "$build_dir/SessionStream_artefacts/Release/Standalone/SessionStream.app"; do
  runtime="$plugin/Contents/Resources/runtime"
  [[ ! -d "$runtime" ]] || chmod -R u+w "$runtime"
  mkdir -p "$runtime/bin" "$runtime/node_modules" "$runtime/scripts" "$runtime/notices"
  cp docs/THIRD_PARTY.md docs/NODE-WEBRTC-LICENSE.md docs/CLOUDFLARED-LICENSE.txt "$runtime/notices/"
  cp node_modules/opusscript/LICENSE "$runtime/notices/OPUSSCRIPT-LICENSE"
  cp node_modules/opusscript/build/COPYING.libopus "$runtime/notices/LIBOPUS-LICENSE"
  cp plugin/third_party/LICENSE-qrcodegen.txt "$runtime/notices/"
  cp vendor/JUCE/LICENSE.md "$runtime/notices/JUCE-LICENSE.md"
  cp LICENSE README.md "$runtime/notices/"
  cp vendor/JIVE/LICENSE.md "$runtime/notices/JIVE-LICENSE.md"
  cp plugin/assets/Inter-LICENSE.txt "$runtime/notices/Inter-LICENSE.txt"
  cp plugin/assets/DMSans-OFL.txt plugin/assets/Manrope-OFL.txt "$runtime/notices/"
  node --input-type=module - "$runtime/package.json" "$credential_identity" <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
const {version}=JSON.parse(readFileSync('package.json','utf8'));
writeFileSync(process.argv[2],JSON.stringify({name:'sessionstream-runtime',version,private:true,type:'module',stableCredentialSigning:process.argv[3]!=='-'})+'\n');
JS
  copy_tree server "$runtime/server"
  if [[ -n "${SESSIONSTREAM_DASHBOARD_CLIENT_OVERRIDE:-}" ]]; then
    cp "$SESSIONSTREAM_DASHBOARD_CLIENT_OVERRIDE" "$runtime/server/dashboard-client.mjs"
  fi
  copy_tree web "$runtime/web"
  cp scripts/companion.mjs "$runtime/scripts/companion.mjs"
  cp scripts/launch-engine.mjs "$runtime/scripts/launch-engine.mjs"
  cp "$build_dir/account-credentials" "$runtime/bin/account-credentials"
  cp vendor/node/bin/node "$runtime/bin/node"
  cp "$CLOUDFLARED_PATH" "$runtime/bin/cloudflared"
  cp vendor/node/LICENSE "$runtime/bin/NODE-LICENSE"
  for module in ws @roamhq domexception webidl-conversions opusscript opus-decoder @wasm-audio-decoders @eshaz simple-yenc; do
    copy_tree "node_modules/$module" "$runtime/node_modules/$module"
  done
  codesign "${credential_signing[@]}" "$runtime/bin/account-credentials"
  codesign --verify --strict "$runtime/bin/account-credentials"
  for binary in "$runtime/bin/node" "$runtime/bin/cloudflared" "$runtime/node_modules/@roamhq/wrtc-darwin-arm64/wrtc.node"; do
    codesign --force --sign - "$binary"
  done
done
