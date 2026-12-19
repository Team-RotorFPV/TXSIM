#!/bin/bash
# Rebuilds public/firmware/edgetx-tx16s-simulator.wasm and elrs-yaapu.zip. Run it on Linux or in WSL.
# It needs git, cmake, a C++ compiler and Python 3, and takes about 5 minutes.
#
# The firmware is EdgeTX v3.0.0-rc1 with edgetx-module-port.patch, which connects the internal
# module's serial port to the host. EdgeTX's own simulator build drops those bytes.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=$here/../public/firmware
work=${WORK:-$HOME/.cache/txsim-firmware}
EDGETX=v3.0.0-rc1 ELRS=4.1.0 YAAPU=267060f70b85124611d5f3dcbae8e6caff9d3f24
mkdir -p "$work"
cd "$work"

get() {  # folder, repository, tag or commit
    [[ -d $1/.git ]] || { git init -q "$1"; git -C "$1" fetch -q --depth 1 "https://github.com/$2" "$3"; }
    git -C "$1" -c advice.detachedHead=false checkout -qf FETCH_HEAD
}
get edgetx EdgeTX/edgetx $EDGETX
get ExpressLRS ExpressLRS/ExpressLRS $ELRS
get yaapu yaapu/FrskyTelemetryScript $YAAPU

[[ -d venv ]] || python3 -m venv venv
venv/bin/pip install -q pillow==13.0.0 jinja2==3.1.6 lz4==4.4.5 clang==17.0.6 libclang==17.0.6 ninja==1.13.2
cd edgetx
git submodule update -q --init --depth 1
git apply "$here/edgetx-module-port.patch"
PATH=$work/venv/bin:$PATH CMAKE_GENERATOR=Ninja GITHUB_REF=refs/tags/$EDGETX FLAVOR=tx16s \
    bash tools/build-wasm-modules.sh "$PWD" "$work/out"
cp "$work/out/edgetx-tx16s-simulator.wasm" "$out/"

# Yaapu for 480 x 272 color screens with its English voice, and the ExpressLRS menu.
python3 - "$work" "$out/elrs-yaapu.zip" <<'PY'
import os, sys, zipfile
work, out = sys.argv[1:]
card = work + "/yaapu/OTX_ETX/c480x272/SD"
files = {"WIDGETS/yaapu/LICENSE.txt": work + "/yaapu/LICENSE", "SCRIPTS/TOOLS/elrs.lua": work + "/ExpressLRS/src/lua/elrs.lua"}
for folder, _, names in os.walk(card):
    for name in names:
        path = os.path.relpath(os.path.join(folder, name), card)
        if not path.startswith(tuple(f"WIDGETS/yaapu/sounds/{x}/" for x in ("de", "it", "fr"))):
            files[path] = os.path.join(folder, name)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for path in sorted(files):
        entry = zipfile.ZipInfo(path, (2026, 6, 25, 0, 0, 0))
        entry.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(entry, open(files[path], "rb").read())
PY
sha256sum "$out/edgetx-tx16s-simulator.wasm" "$out/elrs-yaapu.zip"
echo "If these changed, update them in firmware-tools/verify-assets.mjs."
