// コートの上の演出：ゲート通過の光と広がる輪、球どうしがぶつかった火花、上がりの光の柱。
// 位置はワールド座標(m)で持ち、描くときに今の視点（後ろから / 上から）の変換で画面に出す。
window.GB = window.GB || {};

GB.Effects = class {
  constructor() {
    this.list = []; // { kind, t0, life, ... }
  }

  /** ゲートを通った：ゲートが光り、足元から輪が広がる */
  gate(g) {
    const [p1, p2] = g.posts;
    this.list.push({ kind: 'gate', t0: performance.now(), life: 900, p1, p2, x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 });
  }

  /** 球どうしがぶつかった：当たった所から火花が散る。speed（m/s）が大きいほど多く・遠くへ */
  clack(x, y, speed) {
    const n = Math.round(Math.min(12, 4 + speed * 3));
    const sparks = [];
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = (0.3 + Math.random() * 0.7) * Math.min(1.2, 0.4 + speed * 0.3);
      sparks.push({ vx: Math.cos(a) * v, vy: Math.sin(a) * v, vz: 0.4 + Math.random() * 0.8 });
    }
    this.list.push({ kind: 'clack', t0: performance.now(), life: 450, x, y, sparks });
  }

  /** 上がり：ポールから光の柱が立ち、輪が広がる */
  goal(p) {
    this.list.push({ kind: 'goal', t0: performance.now(), life: 1400, x: p.x, y: p.y });
  }

  clear() { this.list.length = 0; }

  /**
   * 描く。P(x, y, z) は画面の位置 { x, y, k }（k = その場所の 1m あたりの px）か、見えなければ null を返す。
   * boost：輪・柱・火花の広がりを何倍にするか（上からの全体図はコートが小さく映るので大きくする）
   */
  draw(ctx, P, boost = 1) {
    this.boost = boost;
    const now = performance.now();
    this.list = this.list.filter(e => now - e.t0 < e.life);
    if (!this.list.length) return;
    ctx.save();
    for (const e of this.list) {
      const t = (now - e.t0) / e.life; // 0 → 1
      if (e.kind === 'gate') this.drawGate(ctx, P, e, t);
      else if (e.kind === 'clack') this.drawClack(ctx, P, e, t, now);
      else this.drawGoal(ctx, P, e, t);
    }
    ctx.restore();
  }

  /** 地面に置いた輪（中心 x, y・半径 rad m） */
  ring(ctx, P, x, y, rad, width, style) {
    ctx.beginPath();
    let started = false;
    for (let i = 0; i <= 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      const p = P(x + Math.cos(a) * rad, y + Math.sin(a) * rad, 0);
      if (!p) { started = false; continue; }
      if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
    }
    ctx.lineWidth = width;
    ctx.strokeStyle = style;
    ctx.stroke();
  }

  drawGate(ctx, P, e, t) {
    const gh = GB.Config.gate.height;
    const a = P(e.p1.x, e.p1.y, 0), at = P(e.p1.x, e.p1.y, gh);
    const b = P(e.p2.x, e.p2.y, 0), bt = P(e.p2.x, e.p2.y, gh);
    const fade = 1 - t;
    // ゲートの形に沿って黄色く光る（だんだん消える）
    if (a && at && b && bt) {
      const k = (a.k + b.k) / 2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.shadowColor = '#ffd23f';
      ctx.shadowBlur = 18 * fade;
      ctx.strokeStyle = `rgba(255, 236, 120, ${fade})`;
      ctx.lineWidth = Math.max(3, k * 0.04) * (1 + 0.6 * Math.sin(t * Math.PI));
      ctx.beginPath();
      ctx.moveTo(a.x, a.y); ctx.lineTo(at.x, at.y); ctx.lineTo(bt.x, bt.y); ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.shadowBlur = 0;
    }
    // 足元から輪が2つ広がる
    for (const lag of [0, 0.25]) {
      const tt = (t - lag) / (1 - lag);
      if (tt <= 0) continue;
      const ease = 1 - (1 - tt) ** 3;
      const c = P(e.x, e.y, 0);
      const w = c ? Math.max(2, c.k * 0.05) * (1 - tt) : 2;
      this.ring(ctx, P, e.x, e.y, (0.1 + ease * 0.9) * this.boost, w, `rgba(255, 230, 90, ${(1 - tt) * 0.9})`);
    }
  }

  drawClack(ctx, P, e, t) {
    const c = P(e.x, e.y, 0.04);
    if (!c) return;
    // 当たった瞬間の白い光
    if (t < 0.35) {
      const r = Math.max(6, c.k * 0.12) * (0.6 + t * 2);
      const g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, r);
      g.addColorStop(0, `rgba(255, 255, 255, ${0.95 * (1 - t / 0.35)})`);
      g.addColorStop(1, 'rgba(255, 240, 160, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    // 火花：少し跳ね上がりながら飛び散る線
    const s = (t * e.life / 1000) * this.boost; // 秒（boost の分だけ遠くへ）
    ctx.lineCap = 'round';
    for (const sp of e.sparks) {
      const z = 0.04 + sp.vz * s - 4 * s * s;
      const p = P(e.x + sp.vx * s, e.y + sp.vy * s, Math.max(0, z));
      const q = P(e.x + sp.vx * s * 0.4, e.y + sp.vy * s * 0.4, Math.max(0, 0.04 + sp.vz * s * 0.4 - 4 * (s * 0.4) ** 2));
      if (!p || !q) continue;
      ctx.strokeStyle = `rgba(255, ${200 + Math.round(55 * (1 - t))}, 80, ${1 - t})`;
      ctx.lineWidth = Math.max(2.5, c.k * 0.015);
      ctx.beginPath();
      ctx.moveTo(q.x, q.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }
  }

  drawGoal(ctx, P, e, t) {
    const base = P(e.x, e.y, 0);
    const top = P(e.x, e.y, 2.2 * this.boost);
    if (!base || !top) return;
    // 光の柱：すっと伸びて、少しそのまま、細くなって消える
    const grow = Math.min(1, t / 0.2);
    const fade = t < 0.6 ? 1 : 1 - (t - 0.6) / 0.4;
    const w = Math.max(14, base.k * 0.25) * (t < 0.6 ? 1 : fade);
    const ty = base.y + (top.y - base.y) * grow;
    const tx = base.x + (top.x - base.x) * grow;
    const g = ctx.createLinearGradient(base.x, base.y, tx, ty);
    g.addColorStop(0, `rgba(255, 245, 170, ${0.95 * fade})`);
    g.addColorStop(0.6, `rgba(255, 220, 80, ${0.6 * fade})`);
    g.addColorStop(1, 'rgba(255, 220, 80, 0)');
    ctx.fillStyle = g;
    ctx.shadowColor = '#ffd23f';
    ctx.shadowBlur = 24 * fade;
    ctx.beginPath();
    ctx.moveTo(base.x - w / 2, base.y);
    ctx.lineTo(tx - w * 0.35, ty);
    ctx.lineTo(tx + w * 0.35, ty);
    ctx.lineTo(base.x + w / 2, base.y);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    // 柱の中を上る光の粒
    for (let i = 0; i < 6; i++) {
      const u = ((t * 1.6 + i / 6) % 1);
      const p = P(e.x + Math.sin(i * 2.1) * 0.05, e.y + Math.cos(i * 2.1) * 0.05, u * 2.0 * grow * this.boost);
      if (!p) continue;
      ctx.fillStyle = `rgba(255, 255, 255, ${(1 - u) * fade})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(2, p.k * 0.02), 0, Math.PI * 2);
      ctx.fill();
    }
    // 足元の輪
    const ease = 1 - (1 - t) ** 3;
    this.ring(ctx, P, e.x, e.y, (0.15 + ease * 1.4) * this.boost, Math.max(2, base.k * 0.05) * (1 - t), `rgba(255, 230, 90, ${1 - t})`);
  }
};
