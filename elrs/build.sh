#!/bin/bash
# Builds ExpressLRS's transmitter and receiver firmware as two Linux programs. Run it in WSL.
# The firmware source is downloaded. The chip under it comes from hal/.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=${ELRS_WORK:-$HOME/.cache/txsim-elrs}
ELRS=4.1.0 MAVLINK=e54a8d2e8cf7985e689ad1c8c8f37dc0800ea87b JSON=v7.4.2 ZIG=0.14.1

fetch() {  # name, repository, tag or commit
    [[ -f $work/$1/.ok-$3 ]] && return
    echo "Downloading $1 $3"
    rm -rf "${work:?}/$1" && git init -q "$work/$1"
    git -C "$work/$1" fetch -q --depth 1 "https://github.com/$2" "$3"
    git -C "$work/$1" -c advice.detachedHead=false checkout -q FETCH_HEAD
    touch "$work/$1/.ok-$3"
}
mkdir -p "$work"
fetch ExpressLRS ExpressLRS/ExpressLRS $ELRS
# The one change to the firmware: it waits here for an interrupt, which needs loop() to let go.
sed -i 's/while (busyTransmitting);/while (busyTransmitting) yield();/' "$work/ExpressLRS/src/src/tx_main.cpp"
fetch mavlink mavlink/c_library_v2 $MAVLINK
fetch ArduinoJson bblanchon/ArduinoJson $JSON

# The ESP chip is 32-bit. Zig's compiler can build for that without any system packages.
zig=${ZIG_BIN:-$work/venv/bin/python -m ziglang}
if [[ -z ${ZIG_BIN:-} && ! -d $work/venv ]]; then
    echo "Installing the compiler (zig $ZIG)"
    python3 -m venv "$work/venv" && "$work/venv/bin/pip" install -q "ziglang==$ZIG"
fi

src=$work/ExpressLRS/src
includes=(-I"$here/hal" -I"$src/include" -I"$src/src" -I"$src/hal" -I"$work/mavlink" -I"$work/ArduinoJson/src")
for dir in "$src"/lib/*/; do
    case $(basename "$dir") in WIFI) ;; *) includes+=(-I"$dir") ;; esac
done
includes+=(-I"$src/lib/WIFI")

cd "$src"; shopt -s nullglob
common=(src/common.cpp src/rxtx_common.cpp src/dynpower.cpp
    lib/ADC/devADC.cpp lib/BUTTON/devButton.cpp lib/CONFIG/config.cpp lib/CRSF2MSP/*.cpp lib/CrsfProtocol/*.cpp
    lib/CRC/*.cpp lib/DEVICE/*.cpp lib/FHSS/*.cpp lib/LBT/*.cpp lib/LED/devLED.cpp lib/MSP/*.cpp
    lib/MeanAccumulator/*.cpp lib/OPTIONS/*.cpp lib/OTA/*.cpp lib/POWERMGNT/*.cpp lib/RFAMP/*.cpp
    lib/SX1280Driver/SX1280.cpp lib/StubbornReceiver/*.cpp lib/StubbornSender/*.cpp
    lib/elrs_eeprom/*.cpp lib/logging/*.cpp lib/FEC/*.cpp)
tx=(src/tx_main.cpp lib/Handset/*.cpp lib/MAVLink/*.cpp lib/VTX/devVTX.cpp lib/tx-crsf/*.cpp)
rx=(src/rx_main.cpp src/rx-serial/Serial{AirPort,CRSF,Displayport,HoTT_TLM,IO,Mavlink,SBUS,SUMD,SmartAudio,Tramp}.cpp
    src/rx-serial/devSerialIO.cpp lib/rx-crsf/*.cpp lib/AnalogVbat/devAnalogVbat.cpp lib/Baro/*.cpp lib/ServoOutput/devServoOutput.cpp lib/MSPVTX/freqTable.cpp)

quote() { printf "'%s',0" "$(sed "s/./&','/g; s/','\$//" <<<"$1")"; }
build() {  # tx or rx, then its own source files
    local kind=$1 out=$work/build-$1 objects=() jobs=(); shift
    local pins=Unified_ESP_RX.h; [[ $kind == tx ]] && pins=Unified_ESP8285_TX.h
    mkdir -p "$out"
    local flags=(-target x86-linux-musl -std=gnu++17 -O2 -fno-sanitize=undefined -fpermissive -w
        -include "$src/include/target/$pins" -DPLATFORM_ESP8266=1 -DRADIO_SX128X=1 -DTARGET_"${kind^^}"=1 -DARDUINOJSON_ENABLE_ARDUINO_STRING=1
        -DARDUINOJSON_ENABLE_ARDUINO_STREAM=1 -DTARGET_NAME="TXSIM_2400_${kind^^}"
        "-DLATEST_VERSION=$(quote $ELRS)" "-DLATEST_COMMIT=$(quote txsim)" ${ELRS_FLAGS:-} "${includes[@]}")
    for file in "$here"/hal/*.cpp "$@"; do
        [[ -f $file ]] || continue
        local object=$out/$(tr '/ ' '__' <<<"${file#"$here"/}").o
        objects+=("$object")
        [[ $object -nt $file && $object -nt $here/build.sh && $object -nt $here/hal/sim.h && $object -nt $here/hal/Arduino.h ]] && continue
        jobs+=("$file" "$object")
    done
    export -f compile; export zig; export FLAGS_FILE=$out/flags
    printf '%q ' "${flags[@]}" >"$FLAGS_FILE"
    printf '%s\0' "${jobs[@]}" | xargs -0 -r -n 2 -P "${JOBS:-$(($(nproc) / 2))}" bash -c 'compile "$0" "$1"'
    $zig c++ -target x86-linux-musl -O2 -s "${objects[@]}" -o "$work/elrs-$kind.new"
    mv "$work/elrs-$kind.new" "$work/elrs-$kind"   # works while the old one is running
    echo "Built $work/elrs-$kind"
}
compile() { eval "local flags=($(<"$FLAGS_FILE"))"; $zig c++ "${flags[@]}" -c "$1" -o "$2"; }
build tx "${common[@]}" "${tx[@]}"
build rx "${common[@]}" "${rx[@]}"
