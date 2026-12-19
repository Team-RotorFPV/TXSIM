import type { ResolvedProfile } from '../app/simulator-config.ts';

/**
 * Each radio profile keeps its own IndexedDB card so switching between standard
 * TXSIM, ADDC Gazebo, and ExpressLRS never overwrites the user's models or trims.
 */
export const PROFILE_DBS: Record<ResolvedProfile, string> = {
  txsim: 'txsim-edgetx-sd',
  addc: 'txsim-edgetx-sd-addc',
  elrs: 'txsim-edgetx-sd-elrs',
};

/**
 * The ADDC switch layout, by RC channel. Everything else stays as in the bundled model.
 * The real receiver is ExpressLRS: CH5 has two positions, and high means armed.
 */
export const ADDC_SWITCHES: Record<number, string> = {
  5: 'SF', // kill switch: up stops the motors, down allows them
  6: 'SA', // mode: up POSHOLD, middle LOITER, down LAND
  7: 'SD', // start switch, read by the Pi
};

const YAAPU_SCREEN = `screenData:
   0:
      LayoutId: Layout1x1AM
      layoutData:
         zones:
            0:
               widgetName: "Yaapu"
               widgetData:
                  options:
                     0:
                        type: Signed
                        value:
                           signedValue: 1
   1:
`;

/** Turns the bundled TXSIM model into the ADDC one by changing three mixer lines. */
export function addcModel(bundled: string): string {
  let model = bundled.replace('name: "TXSIM"', 'name: "ADDC"');
  for (const [channel, source] of Object.entries(ADDC_SWITCHES)) {
    const line = new RegExp(
      `(destCh: ${Number(channel) - 1}\\r?\\n\\s+srcRaw: )"\\w+"([\\s\\S]*?weight: )\\S+(\\s+offset: )\\S+`,
    );
    if (!line.test(model)) throw new Error(`The bundled model has no mixer line for CH${channel}`);
    model = model.replace(line, `$1"${source}"$2100$30`);
  }
  return model;
}

/**
 * Puts an ExpressLRS module in the bundled model and Yaapu on its first screen.
 * The model's own main view moves to the second one.
 */
export function elrsModel(bundled: string): string {
  const model = addcModel(bundled);
  const screens = /^screenData:\s*\n {3}0:\s*\n/m;
  if (/^moduleData:/m.test(model) || !screens.test(model)) throw new Error('The bundled model has changed');
  return `${model.replace(screens, YAAPU_SCREEN).trimEnd()}
moduleData:
   0:
      type: TYPE_CROSSFIRE
      channelsStart: 0
      channelsCount: 16
      failsafeMode: NOT_SET
      mod:
         crsf:
            telemetryBaudrate: 0
            crsfArmingMode: 0
`;
}

/** Tells EdgeTX that the radio was built with an ExpressLRS module inside. */
export function elrsRadio(bundled: string): string {
  if (!/^internalModule: \w+/m.test(bundled)) throw new Error('The bundled radio has no internal module setting');
  // EdgeTX accepts a file whose checksum is 0, and writes the right one when it saves.
  return bundled.replace(/^internalModule: \w+/m, 'internalModule: TYPE_CROSSFIRE').replace(/^checksum: \d+/m, 'checksum: 0');
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** Applies profile-specific overrides to a bundled default SD card file. */
export function applyProfileDefault(
  profile: ResolvedProfile,
  relPath: string,
  data: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  if (profile === 'txsim') return data;
  if (relPath === 'MODELS/model1.yml') {
    const text = decoder.decode(data);
    const next = profile === 'elrs' ? elrsModel(text) : addcModel(text);
    return encoder.encode(next) as Uint8Array<ArrayBuffer>;
  }
  if (relPath === 'RADIO/radio.yml' && profile === 'elrs') {
    const text = decoder.decode(data);
    return encoder.encode(elrsRadio(text)) as Uint8Array<ArrayBuffer>;
  }
  return data;
}
