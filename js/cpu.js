// CPU の頭：今の試合を「試し用のゲーム」に写して、いくつもの打ち方を裏で試し打ちし、
// 結果に点をつけて一番よい打ち方を選ぶ。描画・入力には依存しない。
// 強さ（GB.Config.cpu.levels）で、試す打ち方の種類（作戦）と、打つときのずれが変わる。
//
// plan(game, levelIndex) の答え（打てないときは null）
//   { type: 'shoot', ang, power, placeX }  自球を打つ。placeX はスタートの置き場所（決めないときは null）
//   { type: 'spark', ang, power, target }  target の球をスパークする（target を先にしてから打つ）
//   ang は打つ向き（ラジアン、0 = x の正の向き）、power は 0〜1（GB.BehindView.hit と同じ）
window.GB = window.GB || {};

GB.Cpu = class {
  constructor() {
    this.sb = new GB.Game(); // 試し用のゲーム（画面には出さない）
    this.sb2 = new GB.Game(); // 2打の組み立て用：1打目のあとの状態を置いておく
    this.flags = {};
    this.sb.on('foul', () => { this.flags.foul = true; });
    this.sb.on('retry', () => { this.flags.retry = true; });
    this.sims = 0; // 試し打ちの回数（確かめ用）
  }

  /** 強さの設定 */
  static level(i) {
    const lv = GB.Config.cpu.levels;
    return lv[Math.min(Math.max(i | 0, 0), lv.length - 1)];
  }

  /** 平均 0・標準偏差 1 の乱数 */
  static gauss() {
    let u = 0;
    while (u === 0) u = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
  }

  /** 強さ（0〜1）→ 転がる距離 (m)。powerFor の逆 */
  static distFor(power) {
    const v = power * GB.Config.shot.maxSpeed;
    return (v * v) / (2 * GB.Config.physics.friction);
  }

  /** 向きのずれ（度）。遠くへ打つほど大きくなる（ユーザー要望：遠い球は外れやすく） */
  static angErrAt(err, dist) {
    const { farErr, farFrom } = GB.Config.cpu;
    return err * (1 + (farErr || 0) * Math.max(dist - (farFrom ?? 3), 0) / 5);
  }

  /**
   * 打つときのずれを入れる。向きは angErr°（遠くへ打つほど大きく）、強さは「転がる距離」が powErr の割合だけずれる
   * （距離は強さの2乗に比例するので、強さには平方根でかける）
   */
  static jitter(a, lv, za = GB.Cpu.gauss(), zp = GB.Cpu.gauss()) {
    const err = GB.Cpu.angErrAt(lv.angErr, GB.Cpu.distFor(a.power));
    const ang = a.ang + za * err * Math.PI / 180;
    const k = Math.max(1 + zp * lv.powErr, 0.2);
    return { ang, power: Math.min(Math.max(a.power * Math.sqrt(k), 0.03), 1) };
  }

  /** 転がる距離 (m) → 打つ強さ（0〜1）。一定の減速度で止まるまでの距離から逆算 */
  static powerFor(dist) {
    const { friction } = GB.Config.physics;
    const p = Math.sqrt(2 * friction * Math.max(dist, 0)) / GB.Config.shot.maxSpeed;
    return Math.min(Math.max(p, 0.03), 1);
  }

  /** 球の次の目標（ゲートかポール）の位置 */
  static targetOf(game, b) {
    const g = game.gates[b.nextGate];
    return g ? { x: g.x, y: g.y, gate: g } : { x: game.pole.x, y: game.pole.y, gate: null };
  }

  /** ゲートを通りやすい位置：ゲートの少し手前の正面 */
  static approachOf(game, b) {
    const t = GB.Cpu.targetOf(game, b);
    if (!t.gate) return { x: t.x, y: t.y };
    const back = GB.Config.cpu.approachBack;
    return { x: t.x - t.gate.dir.x * back, y: t.y - t.gate.dir.y * back };
  }

  // ===== 別の流れ（Web Worker）へ渡す形 =====

  /** 考えるのに要る試合の状態を、そのまま送れる形（球は番号）にする。cpu-worker.js へ渡す */
  static pack(game) {
    const idx = arr => arr.map(b => game.balls.indexOf(b));
    return {
      teamSize: game.teamSize,
      balls: game.balls.map(b => Object.fromEntries(GB.Cpu.LOAD_KEYS.map(k => [k, b[k]]))),
      current: game.balls.indexOf(game.currentBall),
      phase: game.phase,
      touched: idx(game.touched),
      sparkQueue: idx(game.sparkQueue),
      sparked: idx(game.sparked),
      entering: game.entering,
      reentering: game.reentering,
      scores: { ...game.scores },
      startedAt: game.startedAt ?? 0,
      continueReason: game.continueReason,
      bonus: game.bonus || 0,
    };
  }

  /** pack の形から、ゲーム g を同じ状態にする（試し打ちと同じ写し方を使う） */
  static unpack(d, g, cpu) {
    const balls = d.balls;
    const pick = arr => arr.map(i => balls[i]);
    cpu.load({ ...d, balls, currentBall: balls[d.current], touched: pick(d.touched), sparkQueue: pick(d.sparkQueue), sparked: pick(d.sparked) }, g);
  }

  // ===== 試し打ち =====

  /** 本物の試合の状態を、試し用のゲーム（決めなければ this.sb）に写す */
  load(game, s = this.sb) {
    if (s.balls.length !== game.balls.length) s.reset(game.teamSize); // 球の数をそろえる
    const keys = GB.Cpu.LOAD_KEYS;
    game.balls.forEach((b, i) => {
      const t = s.balls[i];
      for (const k of keys) t[k] = b[k];
    });
    const map = arr => arr.map(b => s.balls[game.balls.indexOf(b)]);
    s.currentBall = s.balls[game.balls.indexOf(game.currentBall)];
    s.phase = game.phase;
    s.touched = map(game.touched);
    s.sparkQueue = map(game.sparkQueue);
    s.sparked = map(game.sparked);
    s.retouchFoul = false;
    s.reenterFoul = false;
    s.gatePassed = false;
    s.entering = game.entering;
    s.reentering = game.reentering;
    s.snapshot = null;
    s.scores = { ...game.scores };
    s.winner = null;
    s.startedAt = game.startedAt ?? 0;
    s.endedAt = null;
    s.justFinished = [];
    s.continueReason = game.continueReason;
    s.bonus = game.bonus || 0;
  }

  /**
   * 打ち方 a を試し打ちして、止まった後の試し用ゲームを返す（打てなければ null）。
   * a = { kind: 'shoot'|'spark', ang, power, placeX?, target?（本物の球）}
   */
  simulate(game, a, dt) {
    this.load(game);
    this.flags = {};
    this.sims++;
    const s = this.sb;
    const me = s.currentBall;
    if (a.placeX != null) { me.x = me.prevX = a.placeX; }
    const L = a.power * GB.Config.shot.maxDrag;
    const dx = -Math.cos(a.ang) * L, dy = -Math.sin(a.ang) * L;
    let ok;
    if (a.kind === 'spark') {
      if (a.target) s.chooseSpark(s.balls[game.balls.indexOf(a.target)]);
      ok = s.spark(dx, dy);
    } else {
      ok = s.shoot(dx, dy);
    }
    if (!ok) return null;
    for (let n = 0; n < 40000 && !s.isSettled; n++) s.update(dt);
    if (!s.isSettled) { s.balls.forEach(b => b.stop()); s.update(dt); }
    return s;
  }

  // ===== 点のつけ方 =====

  /** 1つの球の値（ゲートの数・上がり・次の目標への近さ） */
  ballValue(s, b, lv) {
    if (b.finished) return 50;
    if (!b.inPlay) return 0; // スタート前・やり直し
    const base = b.nextGate * 12;
    if (b.out) return base - 10; // 次の番は打ち入れの1打だけ（番をほぼ1回なくす。ゲート1つ分くらいの損）
    return base + this.posValue(s, b, lv);
  }

  /** 次の目標に向けて、よい位置にあるか（0〜8くらい） */
  posValue(s, b, lv) {
    const t = GB.Cpu.targetOf(s, b);
    if (!lv.approach || !t.gate) {
      const d = Math.hypot(b.x - t.x, b.y - t.y);
      return 6 * Math.exp(-d / 2.5) + (t.gate ? 0 : (d < 1 ? 2 : 0));
    }
    const g = t.gate;
    const ap = GB.Cpu.approachOf(s, b);
    const dAp = Math.hypot(b.x - ap.x, b.y - ap.y);
    const along = (b.x - g.x) * g.dir.x + (b.y - g.y) * g.dir.y; // 負ならゲートの手前
    if (along > -0.05) return 1.5 * Math.exp(-dAp / 3); // ゲートの向こう側：回り込まないと通れない
    const lat = Math.abs((b.x - g.x) * g.lat.x + (b.y - g.y) * g.lat.y);
    const line = Math.exp(-(lat / -along) * 6); // ゲートを正面から見ているほど 1 に近い
    return 5 * Math.exp(-dAp / 2.5) + 3 * line * Math.exp(-(-along) / 4);
  }

  /**
   * まとまりの値：コートにある味方の球どうしが近いほど高い（タッチ→スパーク→次の味方へ、とつなげやすい）。
   * 2球の組ごとに最大 1.5、さらに味方2球以上が近くにいる球（3球のまとまり）ごとに +1
   */
  clusterValue(s, team) {
    const near = GB.Config.cpu.clusterNear;
    const bs = s.balls.filter(b => b.team === team && b.active && b.nextGate > 0);
    const count = bs.map(() => 0);
    let v = 0;
    for (let i = 0; i < bs.length; i++) {
      for (let j = i + 1; j < bs.length; j++) {
        const d = Math.hypot(bs[i].x - bs[j].x, bs[i].y - bs[j].y);
        v += d <= near ? 1.5 : 1.5 * Math.exp(-(d - near) / 1.5);
        if (d <= near) { count[i]++; count[j]++; }
      }
    }
    for (const c of count) if (c >= 2) v += 1;
    return v;
  }

  /**
   * 試し打ちのあと、球 b があと何番目に打つか（1 = 次）。打った球は、続けて打てるなら 0、そうでなければ最後
   */
  static turnsUntil(s, b, meIndex) {
    const n = s.balls.length;
    const i = s.balls.indexOf(b);
    if (i === meIndex) return s.balls.indexOf(s.currentBall) === meIndex && s.phase !== 'shot' ? 0 : n;
    return (i - meIndex + n) % n;
  }

  /**
   * 送り込みの値。
   * ア：味方の球が、それより後に打つ相手の球のそば（当てやすい）にある → 1球ごとに最大 5
   * イ：相手の球が、相手の次の目標から遠い → 1球ごとに 0.3 × 距離（10m まで）
   */
  sendInValue(s, team, meIndex) {
    const inCourt = b => b.active && b.nextGate > 0;
    let v = 0;
    for (const b of s.balls) {
      // アウトになった相手の球は「一番遠い」扱い（コートの中で遠くへ飛ばすより得にならないように）
      if (b.team !== team && b.out && b.nextGate > 0) { v += 3; continue; }
      if (!inCourt(b)) continue;
      if (b.team === team) {
        const tb = GB.Cpu.turnsUntil(s, b, meIndex);
        let best = 0;
        for (const o of s.balls) {
          if (o.team === team || !inCourt(o) || GB.Cpu.turnsUntil(s, o, meIndex) < tb) continue;
          const d = Math.hypot(o.x - b.x, o.y - b.y);
          if (d > 3) continue;
          best = Math.max(best, 5 * Math.exp(-Math.max(d - 0.8, 0) / 1.2));
        }
        v += best;
      } else {
        const t = GB.Cpu.targetOf(s, b);
        v += 0.3 * Math.min(Math.hypot(b.x - t.x, b.y - t.y), 10);
      }
    }
    return v;
  }

  /** 誤差関数（当てられる確率の見積もり用。近似式） */
  static erf(x) {
    const t = 1 / (1 + 0.3275911 * Math.abs(x));
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return x >= 0 ? y : -y;
  }

  /**
   * 相手の球 o から、球 b に当てられる確率の見積もり。向きのずれ（遠いほど大きい）で横にずれる幅が、
   * 球2つ分（中心どうしの距離が直径以内）に入る割合。b のすぐ後ろがライン外なら、外すと相手がアウトになるので狙いにくい
   */
  static hitChance(o, b, d) {
    const gm = GB.Config.cpu.guard;
    const { width, height } = GB.Config.court;
    const err = GB.Cpu.angErrAt(gm.threatErr, d) * Math.PI / 180;
    const sig = Math.max(d * Math.tan(err), 1e-4);
    let p = GB.Cpu.erf((2 * b.radius) / (sig * Math.SQRT2));
    const bx = b.x + ((b.x - o.x) / d) * gm.backDist, by = b.y + ((b.y - o.y) / d) * gm.backDist;
    if (bx < 0 || by < 0 || bx > width || by > height) p *= 1 - gm.lineBack;
    return p;
  }

  /**
   * すきの値（守り）。味方の球ごとに：
   * ・次の番までに先に打つ相手の球から、当てられる確率 × 当てられたときの損（アウトにされ、よい位置も失う）を引く。
   *   一番ねらわれやすい相手の球を重く、ほかの相手の球は少しだけ
   * ・ライン際（内側 0.4〜1.5m）にある → 少し得（相手が外すとアウトになりやすい）。次の目標から遠いときは少なめ
   * ・ラインに近すぎる（0.4m 未満）→ 少し損（少し当てられただけで外へ出る）
   */
  guardValue(s, team, meIndex, lv) {
    const gm = GB.Config.cpu.guard;
    const { width, height } = GB.Config.court;
    const inCourt = b => b.active && b.nextGate > 0;
    let v = 0;
    for (const b of s.balls) {
      if (b.team !== team || !inCourt(b)) continue;
      const tb = GB.Cpu.turnsUntil(s, b, meIndex);
      let worst = 0, sum = 0;
      for (const o of s.balls) {
        if (o.team === team || !inCourt(o) || GB.Cpu.turnsUntil(s, o, meIndex) > tb) continue;
        const d = Math.hypot(o.x - b.x, o.y - b.y);
        if (d > gm.reach || d === 0) continue;
        const t = GB.Cpu.hitChance(o, b, d) * (gm.loss + this.posValue(s, b, lv));
        worst = Math.max(worst, t);
        sum += t;
      }
      v -= worst + (s.teamSize >= 4 ? 0 : gm.others) * (sum - worst);
      if (this.starting && s.balls.indexOf(b) === meIndex) continue; // スタートの1打は、ライン際より第2ゲートへの近さで選ぶ（startValue）
      const m = Math.min(b.x, width - b.x, b.y, height - b.y); // 一番近いラインまで
      if (m < 0.4) v -= 1;
      else if (m <= 1.5) {
        const t = GB.Cpu.targetOf(s, b);
        v += gm.lineBonus * (Math.hypot(b.x - t.x, b.y - t.y) <= 8 ? 1 : 0.3);
      }
    }
    return v;
  }

  /** チームの値（自分の球の合計 − 相手の球の合計×重み）。強い CPU は球のまとまり・送り込み・すきも見る */
  teamValue(s, team, lv, meIndex) {
    let v = 0;
    for (const b of s.balls) {
      const bv = this.ballValue(s, b, lv);
      if (b.team === team) v += bv;
      else if (lv.opponents) v -= 0.7 * bv;
    }
    if (lv.cluster) {
      v += lv.cluster * this.clusterValue(s, team);
      if (lv.opponents) {
        const other = s.balls.find(b => b.team !== team).team;
        v -= 0.7 * lv.cluster * this.clusterValue(s, other);
      }
    }
    if (lv.sendIn) v += lv.sendIn * this.sendInValue(s, team, meIndex);
    if (lv.guard) {
      // 勝っているときは守りを重く、負けているときは攻めを重く（点差 3 点で最大）
      const other = team === 'red' ? 'white' : 'red';
      const lead = Math.max(-1, Math.min(1, ((s.scores[team] || 0) - (s.scores[other] || 0)) / 3));
      const gm = GB.Config.cpu.guard;
      v += lv.guard * (gm.bySize[s.teamSize] ?? 1) * (1 + gm.lead * lead) * this.guardValue(s, team, meIndex, lv);
    }
    return v;
  }

  /** 試し打ちの結果の点（CPU のチームにとってよいほど高い） */
  score(s, team, meIndex, lv) {
    if (!s) return -Infinity;
    let v = this.teamValue(s, team, lv, meIndex);
    if (s.winner === team) v += 10000;
    else if (s.winner) v -= 10000;
    if (this.flags.foul) v -= 15;
    if (this.flags.retry) v -= 10;
    // もう1回打てる（ゲート通過の継続打撃）。タッチしてスパークなら、スパークする球ごとにさらに上乗せ
    // （スパークで相手をアウトにしたり、味方を進めたりできる）
    if (!s.winner && s.balls.indexOf(s.currentBall) === meIndex) {
      if (s.phase === 'continue') v += 10;
      if (s.phase === 'spark') v += 10 + 6 * s.sparkQueue.length;
      // ゲート通過＋タッチで取っておいた継続打撃も、1回ごとに上乗せ（番が終わると消えるので、残せる手ほどよい）
      if (s.phase !== 'shot') v += 10 * (s.bonus || 0);
    }
    return v;
  }

  /** 打ち方 a を試して点をつける */
  rate(game, a, lv, dt) {
    const team = game.currentBall.team;
    const meIndex = game.balls.indexOf(game.currentBall);
    const s = this.simulate(game, a, dt);
    this.starting = game.entering && lv.place;
    const v = this.score(s, team, meIndex, lv) + (this.starting && s ? this.startValue(s, s.balls[meIndex]) : 0);
    this.starting = false;
    return v;
  }

  /** スタートの1打の値：第1ゲートを通った球が、第2ゲートの手前に近いほど高い（第1ゲートからの距離を基準に、1m ごとに startNear） */
  startValue(s, b) {
    if (!b.active || b.nextGate === 0 || b.finished) return 0;
    const ap = GB.Cpu.approachOf(s, b), g = s.gates[0];
    return GB.Config.cpu.startNear * (Math.hypot(g.x - ap.x, g.y - ap.y) - Math.hypot(b.x - ap.x, b.y - ap.y));
  }

  // ===== 考える =====

  plan(game, levelIndex) {
    if (!game.canShoot() || game.winner) return null;
    const lv = GB.Cpu.level(levelIndex);
    this.sims = 0;
    const t0 = performance.now();
    const best = game.phase === 'spark' ? this.planSpark(game, lv) : this.planShoot(game, lv);
    this.lastMs = performance.now() - t0;
    if (!best) return null;
    // 打つときのずれ（強さごと）
    const { ang, power } = GB.Cpu.jitter(best, lv);
    return {
      type: best.kind,
      ang, power,
      placeX: best.placeX ?? null,
      target: best.target ?? null,
      intended: { ang: best.ang, power: best.power, value: best.value },
    };
  }

  /** 自球を打つ（通常打撃・継続打撃・スタートからの1打・打ち入れ） */
  planShoot(game, lv) {
    const me = game.currentBall;
    const deg = Math.PI / 180;
    // スタートの置き場所：強い CPU は左右の何か所かを試す
    let places = [null];
    if (game.entering && lv.place) {
      const { x1, x2 } = GB.Config.startArea;
      const lo = x1 + me.radius, hi = x2 - me.radius;
      places = [0, 0.25, 0.5, 0.75, 1].map(f => lo + (hi - lo) * f);
    }
    const cands = [];
    // group：打ち方の種類（ゲート・手前の位置・球ごと）。種類ごとによいものを残して比べる
    const add = (group, from, tx, ty, angStep, dists, placeX) => {
      const a0 = Math.atan2(ty - from.y, tx - from.x);
      const D = Math.hypot(tx - from.x, ty - from.y);
      for (let k = -lv.spread; k <= lv.spread; k++) {
        for (const f of dists(D)) cands.push({ kind: 'shoot', group: `${group}@${placeX}`, ang: a0 + k * angStep, power: GB.Cpu.powerFor(f), placeX });
      }
    };
    for (const placeX of places) {
      const from = { x: placeX ?? me.x, y: me.y };
      const t = GB.Cpu.targetOf(game, me);
      // 次のゲート（ポール）の真ん中：通り抜けて少し先で止まる強さ
      add('gate', from, t.x, t.y, 0.4 * deg, D => (t.gate ? [D + 0.4, D + 1.2, D + 2.5] : [D + 0.3, D + 1]), placeX);
      if (game.entering) continue; // スタートからの1打は第1ゲートを通すことだけ考える
      // ゲートの手前のよい位置へ寄せる
      if (lv.approach && t.gate) {
        const ap = GB.Cpu.approachOf(game, me);
        add('approach', from, ap.x, ap.y, 3 * deg, D => [D * 0.85, D, D * 1.15], placeX);
      }
      // 守る CPU：ねらわれにくい場所（ライン際など）で待つ手。周りの向き × いくつかの距離
      if (lv.guard) {
        for (let a = 0; a < 360; a += 30) {
          for (const d of [2, 4, 7]) cands.push({ kind: 'shoot', group: `hold@${placeX}`, ang: a * deg, power: GB.Cpu.powerFor(d), placeX });
        }
        // ライン際の安全な場所：今の球の位置と、次のゲートの手前の位置を、4本のラインへ寄せた所（ラインの内側 inset m）
        const { width, height } = GB.Config.court;
        const ins = GB.Config.cpu.guard.inset;
        const ap = GB.Cpu.approachOf(game, me);
        for (const p of [from, ap]) {
          for (const [sx, sy] of [[ins, p.y], [width - ins, p.y], [p.x, ins], [p.x, height - ins]]) {
            const D = Math.hypot(sx - from.x, sy - from.y);
            if (D < 0.5 || D > 12) continue;
            const a0 = Math.atan2(sy - from.y, sx - from.x);
            for (const k of [-1, 0, 1]) {
              for (const f of [0.9, 1, 1.1]) cands.push({ kind: 'shoot', group: `safe@${placeX}`, ang: a0 + k * 2 * deg, power: GB.Cpu.powerFor(D * f), placeX });
            }
          }
        }
      }
      // 当てられる球（タッチ → スパーク）。打ち入れの1打は当てると反則なので狙わない
      if (lv.aimBalls && !game.reentering && me.nextGate > 0) {
        game.balls.forEach((o, i) => {
          if (o === me || !o.active || o.nextGate === 0 || game.sparked.includes(o)) return;
          const D = Math.hypot(o.x - from.x, o.y - from.y);
          if (D > 14) return;
          const step = Math.min(3 * deg, Math.atan2(0.03, D));
          add(`ball${i}`, from, o.x, o.y, step, d => [d + 0.4, d + 1.5], placeX);
        });
      }
    }
    return this.choose(game, cands, lv);
  }

  /** スパーク打撃：どの向き・強さで相手球（自分の球）を飛ばすか */
  planSpark(game, lv) {
    const me = game.currentBall;
    const queue = game.sparkQueue;
    if (lv.spark === 'random') {
      return { kind: 'spark', ang: Math.random() * Math.PI * 2, power: GB.Cpu.powerFor(2 + Math.random() * 5), target: queue[0] };
    }
    if (lv.spark === 'simple') {
      const t = queue[0];
      if (t.team === me.team) {
        // 自分の球：次のゲートの手前へ
        const ap = GB.Cpu.approachOf(game, t);
        const D = Math.hypot(ap.x - me.x, ap.y - me.y);
        return { kind: 'spark', ang: Math.atan2(ap.y - me.y, ap.x - me.x), power: GB.Cpu.powerFor(D), target: t };
      }
      // 相手の球：一番近いラインの外へ
      const o = GB.BehindView.nearestOut(me);
      const D = Math.hypot(o.x - me.x, o.y - me.y);
      return { kind: 'spark', ang: Math.atan2(o.y - me.y, o.x - me.x), power: GB.Cpu.powerFor(D + 1), target: t };
    }
    // 'search'：360° × いくつかの強さを2段で試す（粗く試し、よかった手の周りだけ細かく）。
    // 強い CPU はスパークする順番も選ぶ
    const targets = lv.pickOrder ? queue.slice() : [queue[0]];
    const cands = [];
    const deg = Math.PI / 180;
    const { simDt } = GB.Config.cpu;
    for (const target of targets) {
      const ti = game.balls.indexOf(target);
      const coarse = [];
      for (let a = 0; a < 360; a += 15) {
        for (const d of [2, 5, 10]) coarse.push({ kind: 'spark', group: `around${ti}-${Math.floor(a / 60)}`, ang: a * deg, power: GB.Cpu.powerFor(d), target });
      }
      for (const c of coarse) c.value = this.rate(game, c, lv, simDt);
      cands.push(...coarse);
      // 粗く試して上位3つの周り（±5°・強さ ±15%）
      for (const c of coarse.slice().sort((x, y) => y.value - x.value).slice(0, 3)) {
        for (const da of [-5, 0, 5]) {
          for (const fp of [0.85, 1, 1.15]) {
            if (da === 0 && fp === 1) continue;
            cands.push({ ...c, value: undefined, ang: c.ang + da * deg, power: Math.min(c.power * fp, 1) });
          }
        }
      }
      // 相手の球は近いラインの外へ、自分の球は次のゲートの手前へ、のまっすぐな手も入れておく
      const o = target.team === me.team ? GB.Cpu.approachOf(game, target) : GB.BehindView.nearestOut(me);
      const D = Math.hypot(o.x - me.x, o.y - me.y);
      for (const k of [-2, -1, 0, 1, 2]) {
        for (const f of [0.9, 1, 1.15]) {
          cands.push({ kind: 'spark', group: `direct${ti}`, ang: Math.atan2(o.y - me.y, o.x - me.x) + k * 3 * deg, power: GB.Cpu.powerFor(D * f + (target.team === me.team ? 0 : 1)), target });
        }
      }
    }
    return this.choose(game, cands, lv);
  }

  /** 種類（group）ごとに、点の高い順に n 個ずつ残す */
  static bestPerGroup(cands, n, key = 'value') {
    const groups = new Map();
    for (const c of cands) {
      if (!groups.has(c.group)) groups.set(c.group, []);
      groups.get(c.group).push(c);
    }
    const out = [];
    for (const list of groups.values()) {
      list.sort((a, b) => b[key] - a[key]);
      out.push(...list.slice(0, n));
    }
    return out.sort((a, b) => b[key] - a[key]);
  }

  /**
   * 候補を試して一番よいものを選ぶ。
   * 弱い CPU：うまくいったときの点だけで選ぶ（難しい手も平気で選ぶ）。
   * ふつう以上：種類ごとによい手の周りを細かく試し、さらに自分のずれを入れて何回か試した平均（期待値）で選ぶ
   */
  choose(game, cands, lv) {
    const { simDt } = GB.Config.cpu;
    const realDt = GB.Config.physics.fixedDt;
    for (const c of cands) if (c.value === undefined) c.value = this.rate(game, c, lv, simDt); // 試し済みの候補はそのまま
    const { refineTop } = GB.Config.cpu;
    let pool;
    if (!lv.refine) {
      if (!lv.samples) return GB.Cpu.bestPerGroup(cands, 1)[0] || null;
      pool = GB.Cpu.bestPerGroup(cands, 1).slice(0, refineTop); // 細かく試さず、平均だけとる（2打目の読み）
    } else {
      // 種類ごとに一番よい手のうち、上位 refineTop 種類だけ、その周りを本物と同じ刻みで細かく試す
      // （本物の刻みは重いので、見込みのない種類は試さない。スマホでも速く考えるため）
      const deg = Math.PI / 180;
      const fine = [];
      for (const c of GB.Cpu.bestPerGroup(cands, 1).slice(0, refineTop)) {
        for (const da of [-0.25, 0, 0.25]) {
          for (const fp of [0.96, 1, 1.04]) {
            fine.push({ ...c, ang: c.ang + da * deg, power: Math.min(c.power * fp, 1) });
          }
        }
      }
      for (const c of fine) c.value = this.rate(game, c, lv, realDt);
      pool = GB.Cpu.bestPerGroup(fine, 2);
      if (!lv.samples) return pool[0] || null;
    }

    // 自分のずれを入れて試した平均で選ぶ（ずれると失敗する難しい手は点が下がる）。
    // もう1回打てた割合（contRate）も数えておく（2打の組み立てで使う）
    const meIndex = game.balls.indexOf(game.currentBall);
    // スタートの1打は、どの置き場所も同じずれで試して比べる（くじ運で置き場所が決まらないように）
    const same = game.entering && lv.place ? Array.from({ length: lv.samples }, () => [GB.Cpu.gauss(), GB.Cpu.gauss()]) : null;
    for (const c of pool) {
      let sum = 0, cont = 0;
      for (let i = 0; i < lv.samples; i++) {
        sum += this.rate(game, { ...c, ...GB.Cpu.jitter(c, lv, ...(same ? same[i] : [])) }, lv, simDt);
        const s = this.sb;
        if (!s.winner && s.phase !== 'shot' && s.balls.indexOf(s.currentBall) === meIndex) cont++;
      }
      c.expected = sum / lv.samples;
      c.contRate = cont / lv.samples;
    }
    pool.sort((a, b) => b.expected - a.expected);
    if (lv.comboTop) this.combo(game, pool, lv);
    return pool[0] || null;
  }

  /**
   * 2打の組み立て：上位 comboTop 個のうち、もう1回打てる（継続打撃・スパーク）手は、
   * 1打目のあとの配置で2打目を粗く試し、「2打目で一番よくなる分 × もう1回打てた割合 × comboWeight」を
   * 期待値に足して並べ直す（2打目もずれるので、全部は足さない）
   */
  combo(game, pool, lv) {
    const realDt = GB.Config.physics.fixedDt;
    const team = game.currentBall.team;
    const meIndex = game.balls.indexOf(game.currentBall);
    // 2打目は軽く：細かく試さない・ずれの平均は3回だけ・向きの数を減らす・さらに先は読まない
    // （ずれを入れないと、難しい手も必ず成功する前提で数えてしまう）
    const lv2 = { ...lv, refine: false, samples: 3, comboTop: 0, place: false, spread: Math.min(lv.spread, 2) };
    const before = pool[0];
    for (const c of pool.slice(0, lv.comboTop)) {
      const s = this.simulate(game, c, realDt);
      if (!s || s.winner || s.phase === 'shot' || s.balls.indexOf(s.currentBall) !== meIndex) continue;
      const v1 = this.score(s, team, meIndex, lv);
      this.load(s, this.sb2);
      const g2 = this.sb2;
      const best = g2.phase === 'spark' ? this.planSpark(g2, lv2) : this.planShoot(g2, lv2);
      if (best) {
        // 2打目が打てるのは1打目がうまくいったときだけなので、もう1回打てた割合をかける
        c.second = best.expected ?? best.value;
        c.expected += lv.comboWeight * (c.contRate ?? 1) * (c.second - v1);
      }
    }
    pool.sort((a, b) => b.expected - a.expected);
    this.comboChanged = pool[0] !== before; // 2打先を読んで選ぶ手が変わったか（確かめ用）
  }
};

/** 試し用のゲームへ写す、球ごとの値 */
GB.Cpu.LOAD_KEYS = ['x', 'y', 'prevX', 'prevY', 'vx', 'vy', 'nextGate', 'finished', 'inPlay', 'out', 'exitX', 'exitY', 'gateEntry', 'reverseEntry'];
