// Canvas への描画。ワールド座標(m) ⇔ 画面座標(px) の変換もここで管理。
window.GB = window.GB || {};

GB.Renderer = class {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.scale = 1;   // 1m あたりの px（= baseScale * zoom）
    this.offsetX = 0;
    this.offsetY = 0;
    // カメラ：zoom 倍率と、画面中央に映すワールド座標
    this.baseScale = 1; // コート全体が収まるスケール
    this.zoom = 1;
    this.camX = GB.Config.court.width / 2;
    this.camY = GB.Config.court.height / 2;
    // カメラ追従：target に向かって毎フレーム少しずつ近づける
    this.followTarget = null;  // { x, y }
    this.followEnabled = true; // ユーザーが手動で動かしたら false
  }

  /** 追従先を指定（手動操作で止めている間は無視） */
  follow(x, y) {
    this.followTarget = this.followEnabled ? { x, y } : null;
  }

  cancelFollow() {
    this.followEnabled = false;
    this.followTarget = null;
  }

  resumeFollow() {
    this.followEnabled = true;
  }

  /** 追従先へなめらかに近づける。全体表示（zoom≒1）のときは動かさない */
  updateCamera(dt) {
    if (!this.followTarget || this.zoom <= 1.01) return;
    const k = 1 - Math.exp(-GB.Config.view.followSpeed * dt);
    this.camX += (this.followTarget.x - this.camX) * k;
    this.camY += (this.followTarget.y - this.camY) * k;
    this.updateTransform();
  }

  /** 画面サイズに合わせて基準スケール（コート全体が収まる大きさ）を計算 */
  resize() {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.dpr = dpr;

    const { width, height, outfield } = GB.Config.court;
    const pad = outfield + 0.3; // 外野＋少しの余白
    const totalW = width + pad * 2;
    const totalH = height + pad * 2;
    this.viewW = rect.width;
    this.viewH = rect.height;
    // 縦長の画面では、横長のコートを90°回して大きく描く（allowRotate を立てた Renderer だけ。ミニマップは回さない）。
    // 回すときは、コートの +x を画面の下、+y を画面の左へ向ける（スタートエリアが画面の下に来る）。
    // vW / vH は回した後の「仮の画面」の幅と高さ。wx / wy・offset はこの仮の画面の座標
    this.rot = !!this.allowRotate && rect.height > rect.width;
    this.vW = this.rot ? rect.height : rect.width;
    this.vH = this.rot ? rect.width : rect.height;
    this.baseScale = Math.min(this.vW / totalW, this.vH / totalH);
    this.updateTransform();
  }

  /** zoom・カメラ位置から scale / offset を算出 */
  updateTransform() {
    const { width, height, outfield } = GB.Config.court;
    // カメラ中心はアウトサイドラインの範囲内に制限
    this.camX = Math.min(Math.max(this.camX, -outfield), width + outfield);
    this.camY = Math.min(Math.max(this.camY, -outfield), height + outfield);
    this.scale = this.baseScale * this.zoom;
    this.offsetX = this.vW / 2 - this.camX * this.scale;
    this.offsetY = this.vH / 2 - this.camY * this.scale;
  }

  /** 画面上の点 (sx, sy) を固定したまま factor 倍に拡大・縮小 */
  zoomAt(sx, sy, factor) {
    const { minZoom, maxZoom } = GB.Config.view;
    const before = this.screenToWorld(sx, sy);
    ({ x: sx, y: sy } = this.toVirtual(sx, sy));
    this.zoom = Math.min(Math.max(this.zoom * factor, minZoom), maxZoom);
    this.scale = this.baseScale * this.zoom;
    // before が同じ画面位置に来るようカメラを合わせる
    this.camX = before.x - (sx - this.vW / 2) / this.scale;
    this.camY = before.y - (sy - this.vH / 2) / this.scale;
    this.updateTransform();
  }

  /** 画面上で (dx, dy) px だけ表示をずらす */
  panBy(dx, dy) {
    if (this.rot) [dx, dy] = [dy, -dx]; // 画面のずれを、回した仮の画面のずれに直す
    this.camX -= dx / this.scale;
    this.camY -= dy / this.scale;
    this.updateTransform();
  }

  /** コート全体表示に戻す */
  resetView() {
    this.zoom = 1;
    this.camX = GB.Config.court.width / 2;
    this.camY = GB.Config.court.height / 2;
    this.updateTransform();
  }

  /** 本当の画面の点 → 回した仮の画面の点（回していなければそのまま） */
  toVirtual(px, py) {
    return this.rot ? { x: py, y: this.viewW - px } : { x: px, y: py };
  }

  screenToWorld(px, py) {
    ({ x: px, y: py } = this.toVirtual(px, py));
    return {
      x: (px - this.offsetX) / this.scale,
      y: (py - this.offsetY) / this.scale,
    };
  }

  worldToScreen(x, y) {
    return this.rot ? { x: this.viewW - this.wy(y), y: this.wx(x) } : { x: this.wx(x), y: this.wy(y) };
  }

  /** 演出用：コートの点 (x, y) と高さ z (m) を、本当の画面の点へ（高さは画面の上へ少しずらす） */
  project(x, y, z) {
    const p = this.worldToScreen(x, y);
    return { x: p.x, y: p.y - z * this.scale * 0.5, k: this.scale };
  }

  /** 字を書く。回して描いているときは、字だけ回し戻して読める向きにする */
  text(str, x, y, stroke) {
    const ctx = this.ctx;
    if (!this.rot) { if (stroke) ctx.strokeText(str, x, y); else ctx.fillText(str, x, y); return; }
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-Math.PI / 2);
    if (stroke) ctx.strokeText(str, 0, 0); else ctx.fillText(str, 0, 0);
    ctx.restore();
  }

  /** 1枚描く。回すときは、描く間だけ仮の画面を90°回して貼る */
  draw(game) {
    const d = this.dpr || 1;
    if (this.rot) this.ctx.setTransform(0, d, -d, 0, d * this.viewW, 0);
    try { this.drawScene(game); } finally { if (this.rot) this.ctx.setTransform(d, 0, 0, d, 0, 0); }
  }

  wx(x) { return this.offsetX + x * this.scale; }
  wy(y) { return this.offsetY + y * this.scale; }

  drawScene(game) {
    const ctx = this.ctx;
    const s = this.scale;
    const { width, height, outfield, lineWidth } = GB.Config.court;
    const lw = Math.max(1, lineWidth * s);

    // 背景（場外）：後ろからの視点と同じく、まわりは海
    ctx.fillStyle = '#2aa7d6';
    ctx.fillRect(0, 0, this.vW, this.vH);

    // 白い砂浜（外野の線から BEACH m）と浅瀬・波打ち際の泡、低い花の植え込み、ヤシの木
    const beach = GB.BehindView.BEACH, hedge = outfield + 2.0;
    const rect = (m, fill, stroke, lwm) => {
      const x0 = this.wx(-m), y0 = this.wy(-m), w = (width + m * 2) * s, h = (height + m * 2) * s;
      if (fill) { ctx.fillStyle = fill; ctx.fillRect(x0, y0, w, h); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = Math.max(1, lwm * s); ctx.strokeRect(x0, y0, w, h); }
    };
    rect(outfield + beach + 1.2, 'rgba(120,225,220,0.55)');
    rect(outfield + beach, '#f4e8c8', 'rgba(255,255,255,0.9)', 0.18);
    if (!this.compact) {
      rect(hedge, null, '#3f9e45', 0.3);
      // 花（1m ごと、赤・ピンク・黄）
      const flowers = ['#ff4f6d', '#ff8fb1', '#ffd23f', '#ff6a3d'];
      const fr = Math.max(1.2, 0.08 * s);
      let n = 0;
      const dot = (x, y) => {
        ctx.fillStyle = flowers[n++ % flowers.length];
        ctx.beginPath();
        ctx.arc(this.wx(x), this.wy(y), fr, 0, Math.PI * 2);
        ctx.fill();
      };
      for (let x = -hedge + 0.5; x < width + hedge; x += 1) { dot(x, -hedge); dot(x, height + hedge); }
      for (let y = -hedge + 0.5; y < height + hedge; y += 1) { dot(-hedge, y); dot(width + hedge, y); }
      // ヤシの木（上から見ると、放射状の葉）
      for (const p of GB.BehindView.palms()) {
        const cx = this.wx(p.x + p.lx * p.lean), cy = this.wy(p.y + p.ly * p.lean);
        const r = Math.max(4, 1.4 * s);
        ctx.fillStyle = 'rgba(80,70,40,0.18)'; // 影
        ctx.beginPath();
        ctx.arc(cx + r * 0.3, cy + r * 0.3, r * 0.9, 0, Math.PI * 2);
        ctx.fill();
        for (const [color, k] of [['#23803d', 1], ['#43b155', 0.7]]) {
          ctx.fillStyle = color;
          for (let j = 0; j < 7; j++) {
            const a = (j / 7) * Math.PI * 2 + p.seed;
            ctx.beginPath();
            ctx.ellipse(cx + Math.cos(a) * r * 0.5 * k, cy + Math.sin(a) * r * 0.5 * k, r * 0.55 * k, r * 0.18 * k, a, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.fillStyle = '#6b4a26';
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1.5, r * 0.12), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 外野（アウトサイドラインまで）：芝。周りに柔らかい影を落として浮かせる
    const ox = this.wx(-outfield), oy = this.wy(-outfield);
    const ow = (width + outfield * 2) * s, oh = (height + outfield * 2) * s;
    ctx.save();
    ctx.shadowColor = 'rgba(30, 60, 40, 0.25)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = '#74c063';
    ctx.fillRect(ox, oy, ow, oh);
    ctx.restore();

    // 内野：外野より少し濃い芝
    ctx.fillStyle = '#58b14c';
    ctx.fillRect(this.wx(0), this.wy(0), width * s, height * s);

    // 芝刈りの縞模様（1m ごと）と、中央が明るいグラデーション
    ctx.save();
    ctx.beginPath();
    ctx.rect(ox, oy, ow, oh);
    ctx.clip();
    // 芝刈りの帯：縦の帯（明るい・暗いを交互に）に、うすい横の帯を重ねる（後ろからの視点と同じ）
    const band = 1.25;
    for (let i = 0, x = -outfield; x < width + outfield; i++, x += band) {
      ctx.fillStyle = i % 2 ? 'rgba(0,60,10,0.07)' : 'rgba(255,255,255,0.09)';
      ctx.fillRect(this.wx(x), oy, band * s, oh);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    for (let j = 0, y = -outfield; y < height + outfield; j++, y += band * 2) {
      if (j % 2) ctx.fillRect(ox, this.wy(y), ow, band * 2 * s);
    }
    const cx = this.wx(width / 2), cy = this.wy(height / 2);
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(ow, oh) * 0.7);
    glow.addColorStop(0, 'rgba(255, 255, 230, 0.16)');
    glow.addColorStop(1, 'rgba(0, 40, 0, 0.12)');
    ctx.fillStyle = glow;
    ctx.fillRect(ox, oy, ow, oh);
    ctx.restore();

    // アウトサイドライン
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = Math.max(1, lw * 0.7);
    ctx.strokeRect(ox, oy, ow, oh);

    // スタートエリア
    const sa = GB.Config.startArea;
    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    ctx.fillRect(this.wx(sa.x1), this.wy(sa.y1), (sa.x2 - sa.x1) * s, (sa.y2 - sa.y1) * s);
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 1;
    ctx.strokeRect(this.wx(sa.x1), this.wy(sa.y1), (sa.x2 - sa.x1) * s, (sa.y2 - sa.y1) * s);
    ctx.setLineDash([]);

    // インサイドライン（幅5cm、ラインの内側の縁がコート境界）
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = lw;
    ctx.strokeRect(this.wx(0) - lw / 2, this.wy(0) - lw / 2, width * s + lw, height * s + lw);

    // ゲート・ポール（現在のボールの次の目標を強調）
    const target = game.currentBall.finished ? -1 : game.currentBall.nextGate;
    game.gates.forEach((g, i) => this.drawGate(g, i === target));
    this.drawPole(game.pole, target === game.gates.length);

    // 照準ライン
    if (game.aim && game.canShoot()) this.drawAim(game);

    // アウトボール（外野に止まっている球）は半透明で描く
    for (const b of game.balls) {
      if (!b.out || !b.inPlay || b.finished) continue;
      if (game.markedBalls.includes(b)) this.drawTouchMark(b);
      this.ctx.globalAlpha = 0.45;
      this.drawBall(b, false);
      this.ctx.globalAlpha = 1;
    }

    // ボール（上がった球・コートに入っていない球は描かない）
    for (const b of game.balls) {
      if (!b.active) continue;
      if (game.markedBalls.includes(b)) this.drawTouchMark(b);
      this.drawBall(b, b === game.currentBall && game.canShoot());
    }

    // ラインに掛かって止まった球は「セーフ」、外に出た球は「アウト」（ミニマップには出さない）
    if (!this.compact && game.isSettled) {
      for (const b of game.balls) {
        if (b.finished || !b.inPlay) continue;
        if (b.out) this.drawLineTag(b, 'アウト', '#e53935');
        else if (b.active && game.isOnLine(b)) this.drawLineTag(b, 'セーフ', '#2e9b4f');
      }
    }
  }

  /** 球のそばの小さな札（回した画面でも字は読める向き） */
  drawLineTag(b, text, bg) {
    const ctx = this.ctx;
    const fs = 12;
    ctx.font = `900 ${fs}px ${GB.Renderer.FONT}`;
    const w = ctx.measureText(text).width + 12, h = 20;
    const gap = Math.max(b.radius * this.scale, 3) + 4 + h / 2;
    // 札は球の画面上で上に出す（回した画面では仮の画面の x が画面の下向きなので、x を減らす）
    const x = this.wx(b.x) - (this.rot ? gap : 0);
    const y = this.wy(b.y) - (this.rot ? 0 : gap);
    ctx.save();
    ctx.translate(x, y);
    if (this.rot) ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = bg;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, h / 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 0, 1);
    ctx.restore();
  }

  /** タッチしたボールの目印（オレンジの輪） */
  drawTouchMark(b) {
    const ctx = this.ctx;
    const r = b.radius * this.scale;
    ctx.beginPath();
    ctx.arc(this.wx(b.x), this.wy(b.y), Math.max(r * 2.2, 12), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 152, 0, 0.95)';
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  drawGate(g, active) {
    const ctx = this.ctx;
    const s = this.scale;
    const [p1, p2] = g.posts;
    const pr = Math.max(1.5, GB.Config.gate.postRadius * s);

    // 目標ゲートは足元をハイライト
    const glow = 0.5 + 0.5 * Math.sin(performance.now() / 260); // 目標がゆっくり光る（後ろからの視点と同じ）
    if (active) {
      ctx.strokeStyle = `rgba(255, 214, 51, ${0.45 + 0.35 * glow})`;
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(8, 0.16 * s);
      ctx.beginPath();
      ctx.moveTo(this.wx(p1.x), this.wy(p1.y));
      ctx.lineTo(this.wx(p2.x), this.wy(p2.y));
      ctx.stroke();
    }

    // 通過方向の矢印
    const a0x = g.x - g.dir.x * 0.6, a0y = g.y - g.dir.y * 0.6;
    const a1x = g.x + g.dir.x * 0.6, a1y = g.y + g.dir.y * 0.6;
    ctx.strokeStyle = active ? 'rgba(255,235,59,0.95)' : 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(this.wx(a0x), this.wy(a0y));
    ctx.lineTo(this.wx(a1x), this.wy(a1y));
    const hx = 0.2 * g.lat.x, hy = 0.2 * g.lat.y;
    ctx.moveTo(this.wx(a1x - g.dir.x * 0.25 + hx), this.wy(a1y - g.dir.y * 0.25 + hy));
    ctx.lineTo(this.wx(a1x), this.wy(a1y));
    ctx.lineTo(this.wx(a1x - g.dir.x * 0.25 - hx), this.wy(a1y - g.dir.y * 0.25 - hy));
    ctx.stroke();

    // ゲートの横棒（真上から見たアーチ）。見た目だけで、当たり判定は柱のみ
    const bx1 = this.wx(p1.x), by1 = this.wy(p1.y);
    const bx2 = this.wx(p2.x), by2 = this.wy(p2.y);
    const bw = Math.max(3, 0.035 * s);
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(20, 50, 25, 0.25)'; // 影
    ctx.lineWidth = bw;
    ctx.beginPath();
    ctx.moveTo(bx1 + bw * 0.6, by1 + bw * 0.8);
    ctx.lineTo(bx2 + bw * 0.6, by2 + bw * 0.8);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(19,35,91,0.75)'; // 紺のふち
    ctx.lineWidth = bw + 2;
    ctx.beginPath();
    ctx.moveTo(bx1, by1);
    ctx.lineTo(bx2, by2);
    ctx.stroke();
    ctx.strokeStyle = active ? '#fff6c2' : '#ffffff';
    ctx.lineWidth = bw;
    ctx.beginPath();
    ctx.moveTo(bx1, by1);
    ctx.lineTo(bx2, by2);
    ctx.stroke();

    // 柱（影を落とし、白い柱に光を当てる）
    for (const p of [p1, p2]) {
      const px = this.wx(p.x), py = this.wy(p.y);
      this.drawShadow(px, py, pr);
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fillStyle = this.sphereGradient(px, py, pr, '#ffffff', '#f2f4f3', '#b9c2bc');
      ctx.fill();
      ctx.strokeStyle = 'rgba(19,35,91,0.8)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // 番号ラベル（通過方向の手前側、柱の外）。丸い札にして読みやすく。
    // 小さい地図（compact）では、ごちゃつかないよう次のゲートだけ小さく出す
    if (this.compact && !active) return;
    const lx = this.wx(g.x + g.lat.x * 1.0);
    const ly = this.wy(g.y + g.lat.y * 1.0);
    const fs = this.compact ? 10 : Math.round(Math.max(11, Math.min(0.45 * s, 22)));
    // 紺のふちの丸い札（目標は黄色）。後ろからの視点の札とそろえる
    ctx.beginPath();
    ctx.arc(lx, ly, fs * 0.85, 0, Math.PI * 2);
    ctx.fillStyle = active ? '#ffd23f' : '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#13235b';
    ctx.lineWidth = Math.max(1.5, fs * 0.13);
    ctx.stroke();
    ctx.fillStyle = '#13235b';
    ctx.font = `900 ${fs}px ${GB.Renderer.FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    this.text(String(g.index + 1), lx, ly + 1);
  }

  drawPole(p, active) {
    const ctx = this.ctx;
    const r = Math.max(2.5, GB.Config.pole.radius * this.scale);
    const x = this.wx(p.x), y = this.wy(p.y);
    if (active) {
      const glow = 0.5 + 0.5 * Math.sin(performance.now() / 260);
      ctx.beginPath();
      ctx.arc(x, y, Math.max(r * 2.5, 10), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 214, 51, ${0.25 + 0.25 * glow})`;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,214,51,0.95)';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    // 真上から見た赤白の柱：紺のふち・白い輪・赤いふた
    this.drawShadow(x, y, r);
    ctx.beginPath();
    ctx.arc(x, y, r + 1.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(19,35,91,0.85)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, r * 0.7, 0, Math.PI * 2);
    ctx.fillStyle = this.sphereGradient(x, y, r * 0.7, '#ff8a8d', '#e5484d', '#a92328');
    ctx.fill();
  }

  /** 右下に落ちる柔らかい影 */
  drawShadow(x, y, r) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.ellipse(x + r * 0.3, y + r * 0.4, r * 1.05, r * 0.95, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(20, 50, 25, 0.28)';
    ctx.fill();
  }

  /** 左上から光が当たったように見える球のグラデーション */
  sphereGradient(x, y, r, light, base, dark) {
    const g = this.ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
    g.addColorStop(0, light);
    g.addColorStop(0.55, base);
    g.addColorStop(1, dark);
    return g;
  }

  drawBall(b, highlight) {
    const ctx = this.ctx;
    const realR = b.radius * this.scale;
    // 全体表示などでとても小さいときも見えるよう、最低 3px の大きさで描く
    const r = Math.max(realR, 3);
    const x = this.wx(b.x);
    const y = this.wy(b.y);

    if (highlight) {
      // 今打てる球：白い輪がゆっくり広がって光る
      const t = (performance.now() % 1600) / 1600;
      const base = Math.max(r * 1.8, 10);
      ctx.beginPath();
      ctx.arc(x, y, base, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, base + t * 8, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255,255,255,${0.6 * (1 - t)})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    this.drawShadow(x, y, r);

    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = b.team === 'white'
      ? this.sphereGradient(x, y, r, '#ffffff', '#f3f3f3', '#c4cac6')
      : this.sphereGradient(x, y, r, '#ff8a8d', '#e5484d', '#a81f24');
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();

    if (!b.label) return;
    if (this.compact && r < 6) return; // 小さい地図では番号を出さない（球の色で見分ける）
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (r >= 6) {
      // 十分大きいときは球の中に番号
      ctx.fillStyle = b.textColor || '#fff';
      ctx.font = `800 ${Math.round(r * 1.1)}px ${GB.Renderer.FONT}`;
      this.text(b.label, x, y + 1);
    } else {
      // 小さいときは球の右上に、球の色の番号（黒い縁取りで読みやすく）
      const lx = x + r + 6;
      const ly = y - r - 6;
      ctx.font = `800 12px ${GB.Renderer.FONT}`;
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      this.text(b.label, lx, ly, true);
      ctx.fillStyle = b.color;
      this.text(b.label, lx, ly);
    }
  }

  drawAim(game) {
    const ctx = this.ctx;
    const b = game.currentBall;
    const { maxDragPx } = GB.Config.shot;
    // 操作感はズームに依存させないため画面px で計算
    const bx = this.wx(b.x), by = this.wy(b.y);
    let dx = this.wx(game.aim.x) - bx;
    let dy = this.wy(game.aim.y) - by;
    const len = Math.hypot(dx, dy);
    if (len < 1) return;
    const clamped = Math.min(len, maxDragPx);
    dx = (dx / len) * clamped;
    dy = (dy / len) * clamped;
    const power = clamped / maxDragPx;

    // スパーク打撃中は、相手球の置き位置（半透明）から矢印を出す
    let ax = bx, ay = by;
    const target = game.sparkTarget;
    if (target) {
      const pos = game.sparkPlacement(dx, dy); // 向きだけ使うので画面px のベクトルでよい
      ax = this.wx(pos.x);
      ay = this.wy(pos.y);
      const r = target.radius * this.scale;
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.arc(ax, ay, r, 0, Math.PI * 2);
      ctx.fillStyle = target.color;
      ctx.fill();
      ctx.globalAlpha = 1;
      // 小さく表示されているときも見えるように輪を描く
      ctx.beginPath();
      ctx.arc(ax, ay, Math.max(r * 1.8, 10), 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 152, 0, 0.95)';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 引っ張り線
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + dx, by + dy);
    ctx.stroke();

    // 打ち出し方向の矢印（強さで色が変わる）
    const hue = 120 - power * 120; // 緑→赤
    ctx.strokeStyle = `hsl(${hue}, 90%, 50%)`;
    ctx.lineWidth = 4;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax - dx * 1.5, ay - dy * 1.5);
    ctx.stroke();
    ctx.setLineDash([]);
  }
};

// キャンバスの文字に使う書体（style.css と同じ並び）
GB.Renderer.FONT = 'system-ui, -apple-system, "Hiragino Sans", "BIZ UDPGothic", "Yu Gothic UI", "Meiryo", sans-serif';
