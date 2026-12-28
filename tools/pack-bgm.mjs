// BGM のファイルを、そのままでは再生できない形にする（ゲームが読み込むときに js/sound.js が元に戻す）。
// 使い方：node tools/pack-bgm.mjs <元の曲> <出力 .dat> <key（js/sound.js の BGM と同じ数）>
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
globalThis.window = globalThis;
createRequire(import.meta.url)('../js/sound.js');
const [, , src, out, key] = process.argv;
if (!key) throw new Error('使い方：node tools/pack-bgm.mjs <元の曲> <出力 .dat> <key>');
writeFileSync(out, GB.Sound.mix(new Uint8Array(readFileSync(src)), Number(key)));
