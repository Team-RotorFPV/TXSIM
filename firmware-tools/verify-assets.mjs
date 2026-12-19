import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FW_DIR = path.join(ROOT, 'public', 'firmware');

export const EXPECTED = {
  wasm: {
    file: 'edgetx-tx16s-simulator.wasm',
    size: 5_339_736,
    sha256: '65d50a7299db4d0431835ea24b055a165571577792c71ee99f7e65bd6f6bcfe1',
  },
  sdcard: {
    file: 'c480x272.zip',
    sha256: 'b116f3875a3d82e4da18d9b4a4da77a2555596e14039bd7184e790354acf48dc',
  },
  sounds: {
    file: 'edgetx-sdcard-sounds-en-2.12.3.zip',
    size: 24_574_891,
    sha256: '7ba0755b81b44c14df824bf57e6ba6f4b8b4c77129b77bfb24078b4fc81a4852',
  },
};

function sha256(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function main() {
  const manifest = JSON.parse(readFileSync(path.join(FW_DIR, 'manifest.json'), 'utf8'));
  if (manifest.version !== '3.0.0-rc1') {
    throw new Error(`Unexpected manifest version: ${manifest.version}`);
  }

  const wasmPath = path.join(FW_DIR, manifest.module);
  const wasmSize = statSync(wasmPath).size;
  const wasmHash = sha256(wasmPath);
  if (wasmSize !== EXPECTED.wasm.size || wasmHash !== EXPECTED.wasm.sha256) {
    throw new Error(`WASM mismatch: size=${wasmSize}, sha256=${wasmHash}`);
  }

  const sdPath = path.join(FW_DIR, manifest.sdcard);
  const sdHash = sha256(sdPath);
  if (sdHash !== EXPECTED.sdcard.sha256) {
    throw new Error(`SD card archive mismatch: sha256=${sdHash}`);
  }

  if (manifest.sounds !== EXPECTED.sounds.file) {
    throw new Error(`Unexpected manifest sounds archive: ${manifest.sounds}`);
  }
  const soundsPath = path.join(FW_DIR, manifest.sounds);
  const soundsSize = statSync(soundsPath).size;
  const soundsHash = sha256(soundsPath);
  if (soundsSize !== EXPECTED.sounds.size || soundsHash !== EXPECTED.sounds.sha256) {
    throw new Error(`Sounds archive mismatch: size=${soundsSize}, sha256=${soundsHash}`);
  }

  for (const rel of manifest.defaults) {
    const p = path.join(FW_DIR, 'defaults', rel);
    if (statSync(p).size === 0) throw new Error(`Empty default file: ${rel}`);
  }

  if (statSync(path.join(FW_DIR, 'LICENSE')).size === 0) {
    throw new Error('Missing GPLv2 LICENSE file');
  }

  console.log('Verified EdgeTX firmware assets:');
  console.log(`  ${manifest.module}: ${wasmSize} bytes, sha256=${wasmHash}`);
  console.log(`  ${manifest.sdcard}: sha256=${sdHash}`);
  console.log(`  ${manifest.sounds}: ${soundsSize} bytes, sha256=${soundsHash}`);
  console.log(`  defaults: ${manifest.defaults.join(', ')}`);
}

main();
