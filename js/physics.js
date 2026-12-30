// ボールと物理演算。描画や入力には依存しない（アプリ化時もそのまま流用可能）。
window.GB = window.GB || {};

GB.Ball = class {
  constructor(x, y, opts = {}) {
    this.x = x;
    this.y = y;
    this.prevX = x;
    this.prevY = y;
    this.vx = 0;
    this.vy = 0;
    this.radius = opts.radius ?? GB.Config.ball.radius;
    this.color = opts.color ?? '#e53935';
    this.label = opts.label ?? '';
    this.textColor = opts.textColor ?? '#fff';
    this.team = opts.team ?? 'red'; // 'red' | 'white'
    this.nextGate = 0;     // 次に通過すべきゲート番号（0始まり。ゲート数と同じならゴール待ち）
    this.finished = false; // 上がり済み
    this.inPlay = opts.inPlay ?? true; // コートに入っているか（まだ打っていない球・やり直しの球は false）
    this.out = false;      // アウトボール（外野に止まっていて、次の番で打ち入れる）
    this.exitX = null;     // 最後にインサイドラインを越えて出た地点（打ち入れ位置に使う）
    this.exitY = null;
  }

  /** コート上にあって、動いたりぶつかったりする球か */
  get active() {
    return this.inPlay && !this.finished && !this.out;
  }

  get moving() {
    return this.vx !== 0 || this.vy !== 0;
  }

  stop() {
    this.vx = 0;
    this.vy = 0;
  }
};

GB.Physics = {
  /** balls を dt 秒進める（移動・摩擦・壁） */
  step(balls, dt) {
    const { friction, restitution, stopSpeed } = GB.Config.physics;
    const { width, height, outfield } = GB.Config.court;
    // 外野の外周（アウトサイドライン）を壁とする
    const minX = -outfield, maxX = width + outfield;
    const minY = -outfield, maxY = height + outfield;

    for (const b of balls) {
      b.prevX = b.x;
      b.prevY = b.y;
      if (!b.active || !b.moving) continue;

      b.x += b.vx * dt;
      b.y += b.vy * dt;

      // 摩擦による一定減速
      const speed = Math.hypot(b.vx, b.vy);
      const next = speed - friction * dt;
      if (next <= stopSpeed) {
        b.stop();
      } else {
        const k = next / speed;
        b.vx *= k;
        b.vy *= k;
      }

      // 外野の外周（アウトサイドライン）で反射。アウトボールの判定は game.js で行う
      if (b.x - b.radius < minX) { b.x = minX + b.radius; b.vx = -b.vx * restitution; }
      if (b.x + b.radius > maxX) { b.x = maxX - b.radius; b.vx = -b.vx * restitution; }
      if (b.y - b.radius < minY) { b.y = minY + b.radius; b.vy = -b.vy * restitution; }
      if (b.y + b.radius > maxY) { b.y = maxY - b.radius; b.vy = -b.vy * restitution; }
    }

    return this.collideBalls(balls);
  },

  /**
   * ボール同士の衝突（同じ重さの球の弾性衝突）。
   * ぶつかった組を [{ a, b }] で返す（タッチ判定で使う）。
   */
  collideBalls(balls) {
    const e = GB.Config.ball.restitution;
    const hits = [];
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (!a.active) continue;
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j];
        if (!b.active) continue;
        if (!a.moving && !b.moving) continue;

        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const min = a.radius + b.radius;
        // 明らかに離れている組は、重い Math.hypot の前に飛ばす（境目は少し余裕を見て、下の元の判定に任せる）
        if (dx * dx + dy * dy > min * min * 1.001) continue;
        const d = Math.hypot(dx, dy);
        if (d >= min || d === 0) continue;

        const nx = dx / d; // b → a の向き
        const ny = dy / d;
        // めり込みを半分ずつ解消
        const push = (min - d) / 2;
        a.x += nx * push; a.y += ny * push;
        b.x -= nx * push; b.y -= ny * push;

        // 近づいているときだけ法線方向の速度をやり取りする
        const vrel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
        if (vrel >= 0) continue;
        const imp = -(1 + e) * vrel / 2;
        // 相手に向かって転がっていた球は、当たった後に回転で前へ転がり出す（止まっていた球・離れていく球は回っていないので、そのまま）
        const aFollow = a.moving && a.vx * nx + a.vy * ny < 0;
        const bFollow = b.moving && b.vx * nx + b.vy * ny > 0;
        const avx = a.vx, avy = a.vy, bvx = b.vx, bvy = b.vy;
        a.vx += imp * nx; a.vy += imp * ny;
        b.vx -= imp * nx; b.vy -= imp * ny;
        const f = GB.Config.ball.follow || 0;
        if (aFollow) { a.vx += (avx - a.vx) * f; a.vy += (avy - a.vy) * f; }
        if (bFollow) { b.vx += (bvx - b.vx) * f; b.vy += (bvy - b.vy) * f; }
        hits.push({ a, b });
      }
    }
    return hits;
  },

  /** 固定された円（柱・ポール）との衝突。grip：斜めに当たったときにこすれて落ちる勢い。当たったら true */
  collideStatic(b, cx, cy, cr, restitution, grip = 0) {
    const dx = b.x - cx;
    const dy = b.y - cy;
    const min = b.radius + cr;
    if (dx * dx + dy * dy > min * min * 1.001) return false; // 明らかに離れている（collideBalls と同じ）
    const d = Math.hypot(dx, dy);
    if (d >= min || d === 0) return false;

    const nx = dx / d;
    const ny = dy / d;
    // めり込み解消
    b.x = cx + nx * min;
    b.y = cy + ny * min;
    // 法線方向の速度を反転
    const vn = b.vx * nx + b.vy * ny;
    if (vn < 0) {
      b.vx -= (1 + restitution) * vn * nx;
      b.vy -= (1 + restitution) * vn * ny;
      // こすれる向き（柱に沿う向き）の速さを、当たりの強さに比例して落とす。かすっただけならほとんど落ちない
      const vt = b.vy * nx - b.vx * ny;
      const loss = Math.sign(vt) * Math.min(Math.abs(vt), -grip * (1 + restitution) * vn);
      b.vx += loss * ny;
      b.vy -= loss * nx;
    }
    return true;
  },
};
