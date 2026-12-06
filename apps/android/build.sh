#!/usr/bin/env bash
# Builds both WitBox Android editions (release) and copies them to ../../downloads/:
#   WitBox.apk       standard edition
#   WitBox-full.apk  full edition (adds the accessibility service for device control)
#   WitBox-wear.apk  Wear OS companion (talks to the phone app; to the server by itself only when the phone is away)
#
# Needs the Android SDK (platforms 35 and 36, build-tools 35.0.0; python3 with Pillow and Java for the watch faces) in $ANDROID_HOME (default
# ~/Android/Sdk) and JDK 17-21; for the built-in connection's library also the Go toolchain and the NDK
# (see net/mobile/build.sh; built once per ABI, WITBOX_NET_REBUILD=1 builds it again). Signing: keystore.properties if present, else the debug key.
set -euo pipefail
cd "$(dirname "$0")"
export ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
# Gradle 8 needs JDK 17-21; use JDK 21 when the default java is newer
if [ -z "${JAVA_HOME:-}" ]; then for j in /usr/lib/jvm/java-21-openjdk-amd64 /usr/lib/jvm/java-21-openjdk /usr/lib/jvm/java-21; do [ -d "$j" ] && { export JAVA_HOME="$j"; break; }; done; fi
OUT="${OUT:-../../downloads}"
mkdir -p "$OUT"

# The built-in connection's library (Go + NDK, see net/mobile/build.sh); WITBOX_ABIS=arm64-v8a,x86_64 for an emulator
ABIS="${WITBOX_ABIS:-arm64-v8a,armeabi-v7a}"; WEAR_ABIS="${WITBOX_WEAR_ABIS:-armeabi-v7a,arm64-v8a}"
for abi in $(echo "$ABIS,$WEAR_ABIS" | tr ',' '\n' | sort -u); do
  [ -f "netlib/jniLibs/$abi/libwitboxnet.so" ] && [ -z "${WITBOX_NET_REBUILD:-}" ] || ../../net/mobile/build.sh "$abi"
done

./gradlew --console=plain -PwitboxAbis="$ABIS" assembleStandardRelease assembleFullRelease

BT="$ANDROID_HOME/build-tools/35.0.0"
for pair in standard:WitBox.apk full:WitBox-full.apk; do
  flavor="${pair%%:*}"; name="${pair##*:}"
  apk="$(ls app/build/outputs/apk/$flavor/release/*.apk | head -n1)"
  install -m 644 "$apk" "$OUT/$name"
  "$BT/apksigner" verify "$OUT/$name"
  "$BT/aapt2" dump badging "$OUT/$name" | grep -E "^(package|application-label):"
done
if "$BT/aapt2" dump xmltree --file AndroidManifest.xml "$OUT/WitBox.apk" | grep -q AccessibilityService; then
  echo "ERROR: the standard edition must not declare an accessibility service" >&2; exit 1
fi

# Wear OS companion (same applicationId and signing key as the phone app: the Data Layer needs both)
# WitBox's watch faces (one small package per style and colour, carried inside the watch app; wear/faces/build.py)
python3 wear/faces/build.py >/dev/null
./gradlew --console=plain -PwitboxWearAbis="$WEAR_ABIS" :wear:assembleRelease
install -m 644 "$(ls wear/build/outputs/apk/release/*.apk | head -n1)" "$OUT/WitBox-wear.apk"
"$BT/apksigner" verify "$OUT/WitBox-wear.apk"
"$BT/aapt2" dump badging "$OUT/WitBox-wear.apk" | grep -E "^(package|application-label):"
wear_badging="$("$BT/aapt2" dump badging "$OUT/WitBox-wear.apk")"
case "$wear_badging" in *android.hardware.type.watch*) ;; *)
  echo "ERROR: WitBox-wear.apk does not declare the watch feature" >&2; exit 1 ;;
esac
sig() { local certs; certs="$("$BT/apksigner" verify --print-certs "$1" 2>/dev/null)"; grep -m1 "SHA-256" <<<"$certs"; }
if [ -z "$(sig "$OUT/WitBox-wear.apk")" ] || [ "$(sig "$OUT/WitBox.apk")" != "$(sig "$OUT/WitBox-wear.apk")" ]; then
  echo "ERROR: the watch app and the phone app must be signed with the same key" >&2; exit 1
fi
ls -la "$OUT/WitBox.apk" "$OUT/WitBox-full.apk" "$OUT/WitBox-wear.apk"
