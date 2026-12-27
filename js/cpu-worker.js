// CPU の考えを、画面とは別の流れ（Web Worker）で動かす。
// 考えている間も画面が止まらないようにするため（球が多いとスマホで1秒近くかかることがある）。
// main.js から { id, state: GB.Cpu.pack(game), level } を受け取り、{ id, plan, ms } を返す。
// plan の target は球の番号（game.balls の何番目か）。打てないときは plan = null。
self.window = self;
importScripts('config.js', 'physics.js', 'game.js', 'behind.js', 'cpu.js');

const cpu = new GB.Cpu();
const game = new GB.Game();

self.onmessage = e => {
  const { id, state, level } = e.data;
  let plan = null;
  try {
    GB.Cpu.unpack(state, game, cpu);
    const p = cpu.plan(game, level);
    if (p) plan = { ...p, target: p.target ? game.balls.indexOf(p.target) : null };
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
    return;
  }
  self.postMessage({ id, plan, ms: cpu.lastMs || 0 });
};
