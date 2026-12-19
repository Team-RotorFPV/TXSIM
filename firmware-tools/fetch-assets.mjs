/**
 * Reproducible provenance script for TXSIM's EdgeTX TX16S firmware assets.
 *
 * Downloads:
 *   1. EdgeTX Companion v3.0.0-rc1 Windows ZIP -> verifies SHA-256 -> extracts
 *      `edgetx-tx16s-simulator.wasm` (using PowerShell/.NET or `unzip` if present)
 *      -> verifies WASM SHA-256.
 *   2. Official EdgeTX c480x272 SD card pack -> verifies SHA-256.
 *   3. Official EdgeTX English SD card sound pack (v2.12.3) -> verifies SHA-256.
 *   4. EdgeTX v3.0.0-rc1 GPLv2 LICENSE.
 *
 * Note: Defaults in `public/firmware/defaults/` are checked into the repo.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FW_DIR = path.join(ROOT, 'public', 'firmware');

const SOURCES = {
  companionUrl:
    'https://github.com/EdgeTX/edgetx/releases/download/v3.0.0-rc1/edgetx-companion-windows-v3.0.0-rc1.zip',
  companionSha256: 'e1a1ace105c44336429faea37813ebc04c3632421491136dad3a06cfd1d175de',
  wasmSha256: '65d50a7299db4d0431835ea24b055a165571577792c71ee99f7e65bd6f6bcfe1',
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
  const work = mkdtempSync(path.join(tmpdir(), 'txsim-fetch-'));
  try {
    const companionZip = path.join(work, 'companion.zip');
    writeFileSync(companionZip, await downloadChecked(SOURCES.companionUrl, SOURCES.companionSha256));

    // Extract installer NSIS exe and pull edgetx-tx16s-simulator.wasm via 7z/tar if available.
    const extractDir = path.join(work, 'out');
    mkdirSync(extractDir);
    if (process.platform === 'win32') {
      execFileSync('powershell', [
        '-NoProfile',
        '-Command',
        `Expand-Archive -Path '${companionZip}' -DestinationPath '${extractDir}' -Force`,
      ]);
    } else {
      execFileSync('unzip', ['-q', companionZip, '-d', extractDir]);
    }
    const exePath = path.join(extractDir, 'edgetx-companion-windows-v3.0.0-rc1.exe');
    const nsisDir = path.join(work, 'nsis');
    execFileSync('7z', ['x', `-o${nsisDir}`, '-y', exePath, 'edgetx-tx16s-simulator.wasm'], {
      stdio: 'inherit',
    });
    const wasmSrc = path.join(nsisDir, 'edgetx-tx16s-simulator.wasm');
    const wasmHash = sha256Bytes(readFileSync(wasmSrc));
    if (wasmHash !== SOURCES.wasmSha256) {
      throw new Error(`Extracted WASM SHA-256 mismatch: ${wasmHash}`);
    }
    copyFileSync(wasmSrc, path.join(FW_DIR, 'edgetx-tx16s-simulator.wasm'));

    const sdBytes = await downloadChecked(SOURCES.sdcardUrl, SOURCES.sdcardSha256);
    writeFileSync(path.join(FW_DIR, 'c480x272.zip'), sdBytes);

    const soundsBytes = await downloadChecked(SOURCES.soundsUrl, SOURCES.soundsSha256);
    writeFileSync(path.join(FW_DIR, 'edgetx-sdcard-sounds-en-2.12.3.zip'), soundsBytes);

    const licenseBytes = await downloadChecked(SOURCES.licenseUrl, null);
    writeFileSync(path.join(FW_DIR, 'LICENSE'), licenseBytes);

    console.log('Fetched and verified all EdgeTX assets into public/firmware/.');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
