/**
 * Reproducible provenance script for TXSIM's EdgeTX TX16S firmware assets.
 *
 * Downloads:
 *   1. Official EdgeTX c480x272 SD card pack -> verifies SHA-256.
 *   2. Official EdgeTX English SD card sound pack (v2.12.3) -> verifies SHA-256.
 *   3. EdgeTX v3.0.0-rc1 GPLv2 LICENSE.
 *
 * The firmware itself and the ELRS/Yaapu archive come from build-firmware.sh, because the
 * official simulator build does not let anything reach the radio's RF module.
 *
 * Note: Defaults in `public/firmware/defaults/` are checked into the repo.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FW_DIR = path.join(ROOT, 'public', 'firmware');

const SOURCES = {
  sdcardUrl: 'https://github.com/EdgeTX/edgetx-sdcard/releases/download/v2.12.3/c480x272.zip',
  sdcardSha256: 'b116f3875a3d82e4da18d9b4a4da77a2555596e14039bd7184e790354acf48dc',
  soundsUrl: 'https://github.com/EdgeTX/edgetx-sdcard-sounds/releases/download/v2.12.3/edgetx-sdcard-sounds-en-2.12.3.zip',
  soundsSha256: '7ba0755b81b44c14df824bf57e6ba6f4b8b4c77129b77bfb24078b4fc81a4852',
  licenseUrl: 'https://raw.githubusercontent.com/EdgeTX/edgetx/v3.0.0-rc1/LICENSE',
};

function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function downloadChecked(url, expectedSha256) {
  console.log(`Downloading ${url}...`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (expectedSha256) {
    const actual = sha256Bytes(bytes);
    if (actual !== expectedSha256) {
      throw new Error(`SHA-256 mismatch for ${url}: expected ${expectedSha256}, got ${actual}`);
    }
  }
  return bytes;
}

async function main() {
  mkdirSync(FW_DIR, { recursive: true });
  const sdBytes = await downloadChecked(SOURCES.sdcardUrl, SOURCES.sdcardSha256);
  writeFileSync(path.join(FW_DIR, 'c480x272.zip'), sdBytes);

  const soundsBytes = await downloadChecked(SOURCES.soundsUrl, SOURCES.soundsSha256);
  writeFileSync(path.join(FW_DIR, 'edgetx-sdcard-sounds-en-2.12.3.zip'), soundsBytes);

  const licenseBytes = await downloadChecked(SOURCES.licenseUrl, null);
  writeFileSync(path.join(FW_DIR, 'LICENSE'), licenseBytes);

  console.log('Fetched and verified all EdgeTX assets into public/firmware/.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
