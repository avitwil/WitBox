#!/usr/bin/env bash
# Builds the local speech engine of the Windows tool: whisper.cpp's server, the version the Linux side uses, as one
# static program (AVX2, no OpenMP), cross-built with mingw-w64. Run once; ../build.sh then packs the result.
#   win-setup/whisper.sh            → $WITBOX_LIVE_CACHE/whisper.cpp/build-win/bin/whisper-server.exe
# Needs: git, cmake, mingw-w64 with g++ (apt: g++-mingw-w64-x86-64-win32).  whisper.cpp is MIT licensed.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); VER=v1.9.6
src="${WITBOX_LIVE_CACHE:-$HOME/.cache/wbl-win/src}/whisper.cpp"
[ -d "$src/.git" ] || git clone --depth 1 --branch $VER https://github.com/ggml-org/whisper.cpp "$src"
MAP="-ffile-prefix-map=$src=whisper.cpp"   # keep the builder's folders out of the program
cmake -S "$src" -B "$src/build-win" -DCMAKE_TOOLCHAIN_FILE="$here/mingw.cmake" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
  -DGGML_NATIVE=OFF -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON -DGGML_BMI2=ON -DGGML_OPENMP=OFF -DGGML_STATIC=ON \
  -DCMAKE_C_FLAGS="$MAP" -DCMAKE_CXX_FLAGS="$MAP" -DCMAKE_EXE_LINKER_FLAGS=-static
cmake --build "$src/build-win" --target whisper-server -j"$(nproc)"
ls -la "$src/build-win/bin/whisper-server.exe"
