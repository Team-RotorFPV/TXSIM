#!/bin/bash
# Starts a bound ExpressLRS transmitter module and receiver with a simulated 2.4 GHz link between them.
#
#   bash elrs/run.sh            build first if needed, then run until Ctrl-C
#
# Where things connect (all TCP, on this computer):
#   ELRS_HANDSET   the radio's internal module port, CRSF                      (default listen:5790)
#   ELRS_USB       the module's USB port: MAVLink for Mission Planner          (default listen:5791)
#   ELRS_WORLD     distance and loss, one "distance 120" line at a time        (default listen:5792)
#   ELRS_FC        the flight controller's serial port                        (default 127.0.0.1:5776)
#   ELRS_STATE     folder with the settings of both devices                   (default ~/.local/share/txsim-elrs)
#   ELRS_PHRASE    binding phrase                                             (default txsim)
#   ELRS_LINK      mavlink or crsf; must match the flight controller's port    (default: as last set)
#   ELRS_WATCH     1: stop when standard input closes
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=${ELRS_WORK:-$HOME/.cache/txsim-elrs}
state=${ELRS_STATE:-$HOME/.local/share/txsim-elrs}
air=${ELRS_AIR_PORT:-5793}
[[ -x $work/elrs-tx && -x $work/elrs-rx ]] || bash "$here/build.sh"

# The binding phrase becomes the same 6-byte ID as in the ExpressLRS Configurator.
uid=$(printf '%s' "-DMY_BINDING_PHRASE=\"${ELRS_PHRASE:-txsim}\"" | md5sum | fold -w2 | head -6 | while read -r b; do printf '%d,' "0x$b"; done)
options="\"uid\":[${uid%,}],\"wifi-on-interval\":-1,\"domain\":0"
radio='"radio_busy":1,"radio_dio1":2,"radio_miso":12,"radio_mosi":13,"radio_nss":15,"radio_rst":4,"radio_sck":14'
mkdir -p "$state/tx" "$state/rx"
# 10 to 250 mW, like the TX16S's internal module, and 10 to 100 mW for the receiver's telemetry.
echo "{\"serial_rx\":3,\"serial_tx\":1,$radio,\"power_min\":0,\"power_high\":4,\"power_max\":4,\"power_default\":3,\"power_control\":0,\"power_values\":[-14,-10,-7,-4,0]}" >"$state/tx/hardware.json"
echo "{\"serial_rx\":3,\"serial_tx\":1,$radio,\"power_min\":0,\"power_high\":3,\"power_max\":3,\"power_default\":3,\"power_control\":0,\"power_values\":[-14,-10,-7,-4]}" >"$state/rx/hardware.json"
echo "{$options}" | tee "$state/tx/options.json" >"$state/rx/options.json"

export ELRS_PA_GAIN=24
[[ ${ELRS_WATCH:-} == 1 ]] && { (cat >/dev/null; kill $$) <&0 & }
trap 'kill $(jobs -p) 2>/dev/null; wait' EXIT
# Two crystals are never equal: the receiver has to follow the transmitter's clock.
(cd "$state/rx" && ELRS_PPM=9 ELRS_AIR=$((air + 1)):$air ELRS_PORT0=${ELRS_FC:-127.0.0.1:5776} exec "$work/elrs-rx") &
(cd "$state/tx" && ELRS_PPM=-6 ELRS_AIR=$air:$((air + 1)) ELRS_PORT0=${ELRS_HANDSET:-listen:5790} \
    ELRS_PORT1=${ELRS_USB:-listen:5791} ELRS_PORT2=${ELRS_WORLD:-listen:5792} exec "$work/elrs-tx") &
code=0; wait -n || code=$?
echo "An ExpressLRS device stopped (code $code)" >&2
exit $code
