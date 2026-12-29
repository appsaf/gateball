// ゲームのファイルを app/www に写す（アプリに入る中身）。
// 写すものは sw.js の PRECACHE の一覧。ゲームにファイルを足したら PRECACHE に足せば、アプリにも入る。
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(app, '..');
const www = join(app, 'www');

const list = readFileSync(join(root, 'sw.js'), 'utf8').match(/const PRECACHE = \[([\s\S]*?)\];/);
if (!list) throw new Error('sw.js に PRECACHE が見つかりません');
const files = [...list[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './');

const missing = files.filter(f => !existsSync(join(root, f)));
if (missing.length) throw new Error(`ファイルがありません: ${missing.join(', ')}`);

rmSync(www, { recursive: true, force: true });
for (const f of files) {
  mkdirSync(dirname(join(www, f)), { recursive: true });
  cpSync(join(root, f), join(www, f));
}
console.log(`${files.length} 個のファイルを app/www に写しました`);
