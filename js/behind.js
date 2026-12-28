// 球の後ろから見た視点（遠近法）の描画と操作。
//   球から離れた所を左右にドラッグ → 向きを変える
//   球のあたりから下へ引く → 強さ（引いた長さと転がる距離が比例）
//   そこから上へはじく → 打つ（はじく速さで距離が少し伸び縮み、まっすぐ上でないほど狙いからずれる）
// 3D の座標：地面が (x, y)（上からの視点と同じ）、z が高さ（上向き）。
window.GB = window.GB || {};

GB.BehindView = class {
  constructor(renderer, game) {
    this.r = renderer; // ctx・画面サイズは上からの描画と共有する
    this.ctx = renderer.ctx;
    this.game = game;
    this.assist = 'on';   // 手助け：'on' あり／'less' 少なめ（距離・はじきの数字を出さない）／'off' なし（さらに向きのずれ2倍）。main が決める
    this.cam = null;      // { x, y, ang }：球の位置と見ている向き（ラジアン）
    this.active = false;  // この視点で操作を受け付けるか（main が毎フレーム決める）
    this.userAng = null;  // 左右のドラッグで決めた向き（null = 次の目標を向く）
    this.drag = null;     // { mode: 'turn' | 'shot', x, y, startAng, id }
    this.chase = true;    // 転がる球を追いかけるか（main が決める）
    this.placing = false; // 最初の球の置き場所を決めている間（main が決める）。この間は打てない
    this.focus = null;    // 追いかけている球
    this.charPos = null;  // キャラの立ち位置の基準 { x, y, ang }（打った後はその場に残る）
    this.lastShot = null; // 直前の1打 { pull, bonus, err }。ゲージに出して手ごたえを見せる
    this.lastBall = null;
    this.ballScreen = null; // 今の球の画面上の位置（つかめるかの判定に使う）
    this.turnKey = null;
    this.swing = null;    // { t, power, ang, fired }：キャラが振っている途中
    this.holdUntil = 0;   // この時刻（ms）までは打った後もこの視点のまま
    this.aim = null;      // 選んだ狙い：null（次のゲート）/ { kind: 'ball', ball } / { kind: 'corner', n }
    this.needPick = true; // 打てる状態になったら、狙いを選ぶカードを出すか（打つ機会ごとに true）
    this.picking = false; // 狙いを選ぶカードが開いている間（main が決める）。この間は画面を触っても打たない
    this.baseShift = 0;   // 縦画面のときに画面全体を上へずらす量（px。setup が決める）
    this.topSafe = 0;     // 上に札（練習のカードなど）があるとき、狙う先をこの高さ (px) より下に見せる。main.js が決める
    this.yShift = 0;      // 画面全体を上下にずらす量（px）。カードが開いている間は上へずらし、球と人がカードに隠れないようにする
    this.level = GB.Config.shot.levels.length - 1; // 強さの段階（config shot.levels の番号）
    this.cpu = false;     // CPU の番か（main が毎フレーム決める）。この間は人の操作を受け付けない

    const c = renderer.canvas;
    c.addEventListener('pointerdown', e => this.onDown(e));
    c.addEventListener('pointermove', e => this.onMove(e));
    c.addEventListener('pointerup', e => this.onUp(e));
    // 別の指の取り消しで、引いている途中の操作が消えないように、同じ指のときだけ取り消す
    c.addEventListener('pointercancel', e => { if (this.drag && e.pointerId === this.drag.id) this.cancel(); });
  }

  pointerPos(e) {
    const rect = this.r.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  onDown(e) {
    if (!this.active || this.cpu || this.picking || this.drag || this.swing || !this.game.canShoot() || !this.cam) return;
    if (!this.arrived(this.game) || this.placing) return;
    const p = this.pointerPos(e);
    const bs = this.ballScreen;
    const grab = Math.max(GB.Config.shot.grabRadiusPx * 1.5, 60);
    const mode = bs && Math.hypot(p.x - bs.x, p.y - bs.y) <= grab ? 'shot' : 'turn';
    this.drag = {
      mode, x: p.x, y: p.y, startAng: this.cam.ang, id: e.pointerId, samples: [],
      pull: 0,        // 下へ引いた長さ (px)
      locked: false,  // はじき始めたので pull を固定している
      last: { y: p.y, t: e.timeStamp },
    };
    this.addSample(p, e.timeStamp);
    try { this.r.canvas.setPointerCapture(e.pointerId); } catch (_) { /* キャプチャ不可でも続行 */ }
  }

  onMove(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const p = this.pointerPos(e);
    if (d.mode === 'turn') {
      // 右へドラッグすると右を向く。少し触っただけで狙いがずれないよう、turnDeadPx 動くまでは回さず、
      // 越えたらその位置から回し始める（急に向きが跳ばないように）
      if (!d.turning) {
        if (Math.abs(p.x - d.x) < GB.Config.shot.turnDeadPx) return;
        d.turning = true;
        d.x = p.x;
      }
      this.userAng = d.startAng + (p.x - d.x) * GB.Config.shot.turnRadPerPx;
      this.cam.ang = this.userAng;
    } else {
      this.addSample(p, e.timeStamp);
      this.trackPull(p, e.timeStamp);
    }
  }

  /**
   * 引いた長さを追う。ゆっくり動かしている間は指の位置に合わせ（戻せば弱くなる）、
   * 速く上へ動き始めたら（はじき始め）固定する。はじき始めは指が加速していて速さの判定が遅れるので、
   * 直前 pullLookbackMs の間で一番深く引いた長さを使う。下へ動かせば固定を外す
   */
  trackPull(p, t) {
    const d = this.drag;
    const dt = Math.max(t - d.last.t, 1);
    const up = (d.last.y - p.y) / dt; // 上向きの速さ (px/ms)
    d.last = { y: p.y, t };
    const cur = Math.max(0, p.y - d.y);
    d.history = (d.history || []).filter(h => t - h.t <= GB.Config.shot.pullLookbackMs);
    d.history.push({ t, pull: cur, up });
    if (up <= 0) d.risePull = cur; // 上へ動き始める前（下へ引いている・止まっている）の長さ
    if (d.locked && up < 0) d.locked = false;
    if (!d.locked && up >= GB.Config.shot.flickLockSpeed) {
      d.locked = true;
      d.pull = this.flickStartPull(d.history);
    }
    if (!d.locked) d.pull = cur;
  }

  /**
   * はじき始めの引いた長さ：新しい方から、上向きの速さが下がっていく間（＝加速の途中）だけさかのぼり、
   * 加速が始まった所（止まっていた所・ゆっくり戻していた所）の長さを使う。
   * 一番深い所まで戻すと、少し戻して微調整してからすぐはじいたとき、表示より強く飛んでしまうため
   */
  flickStartPull(history) {
    const tol = GB.Config.shot.flickAccelTol;
    let i = history.length - 1;
    while (i > 0 && history[i - 1].up < history[i].up - tol) i--;
    return history[i].pull;
  }

  /** 引いた長さの割合（0〜1） */
  pullRatio() {
    const d = this.drag;
    if (!d || d.mode !== 'shot') return 0;
    return Math.min(d.pull / this.pullMaxPx(), 1);
  }

  /** 一番強く引く長さ (px)。画面が低いときは短くして、球の下の余白に収める */
  pullMaxPx() {
    const { pullMaxPx, pullMaxFrac } = GB.Config.shot;
    return Math.max(80, Math.min(pullMaxPx, (this.H || 600) * pullMaxFrac));
  }

  onUp(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    if (d.mode === 'shot') {
      this.addSample(this.pointerPos(e), e.timeStamp);
      let f = this.flick();
      // 固定する速さに届かないゆっくりした押し上げでも、はじいたとみなすなら、押し上げた分だけ弱くならないよう、
      // 上へ動き始めた所の長さにする
      if (f && !d.locked && d.risePull > d.pull) { d.pull = d.risePull; f = this.flick(); }
      if (f && this.game.canShoot()) this.fire(f);
      // 引いたのに、はじかずに離した：打ち方を知らせる（main.js が大きく出す）
      else if (!f && this.pullRatio() >= GB.Config.shot.pullMin) {
        window.dispatchEvent(new CustomEvent('gb-hint', { detail: 'flick' }));
      }
    }
    this.cancel();
  }

  cancel() {
    this.drag = null;
  }

  /** リセット用：引いている途中も、振っている途中の打撃も取り消す */
  abort() {
    this.drag = null;
    this.swing = null;
    this.holdUntil = 0;
  }

  /** フリックの判定用に、指の位置と時刻を覚えておく（直近の分だけ） */
  addSample(p, t) {
    const s = this.drag.samples;
    s.push({ x: p.x, y: p.y, t });
    const keep = GB.Config.shot.flickWindowMs;
    while (s.length > 2 && t - s[0].t > keep) s.shift();
  }

  /**
   * 離す直前の指の動きから打ち方を決める。
   *   強さの基本は引いた長さ。はじく速さがちょうどいい速さより速いと少し遠くへ、遅いと少し手前へ。
   *   まっすぐ上でないほど、狙いからずれる。
   *   ほとんど引いていないとき・はじかずに止めてから離したときは null（打たない）
   */
  flick() {
    const s = this.drag.samples;
    if (s.length < 2) return null;
    const cfg = GB.Config.shot;
    const pull = this.pullRatio();
    if (pull < cfg.pullMin) return null;
    const a = s[0], b = s[s.length - 1];
    const dt = Math.max(b.t - a.t, 1);
    const vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt; // px/ms
    if (-vy < cfg.flickMinSpeed) return null;            // 上へはじいていない
    const speed = Math.hypot(vx, vy);
    const k = Math.max(-1, Math.min(1, (speed - cfg.flickIdealSpeed) / cfg.flickRange));
    const tilt = Math.atan2(vx, -vy);                    // まっすぐ上からの傾き（右が正）
    return { pull, bonus: k * cfg.flickBonus, err: tilt * cfg.flickErrorScale * (cfg.assistErrorScale[this.assist] ?? 1) };
  }

  /** 引いた長さの割合から、転がる距離の目安 (m)。bonus は ±の割合、maxDist は一番強く引いたときの距離 */
  static distanceFor(pull, bonus = 0, maxDist = GB.Config.shot.pullMaxDist) {
    return pull * maxDist * (1 + bonus);
  }

  /** 転がる距離 (m) から、打つ強さ（0〜1、最大初速に対する割合）。一定の減速度で止まるまでの距離から逆算 */
  static powerForDistance(dist) {
    const { friction } = GB.Config.physics;
    const { maxSpeed } = GB.Config.shot;
    return Math.min(Math.sqrt(2 * friction * Math.max(dist, 0)) / maxSpeed, 1);
  }

  /** キャラがスティックを振り始める。振り下ろした瞬間に打つ（update で処理） */
  fire({ pull, bonus, err }) {
    // 距離と強さの段階も残す（段階が変わると同じ線の位置でも距離が違うので、ゲージで薄くする）
    this.lastShot = { pull, bonus, err, level: this.level, dist: GB.BehindView.distanceFor(pull, bonus, this.currentLevel().maxDist) };
    // ゲートそのものを狙って打ったか（逆から通ったときに知らせるかどうか。回り込むためにわざと逆から抜けるときは出さない）
    const ap = this.aimPoint(this.game);
    this.firedAtGate = !this.aim && !!ap.dir && !ap.around && this.game.phase !== 'spark';
    const dist = GB.BehindView.distanceFor(pull, bonus, this.currentLevel().maxDist);
    const power = GB.BehindView.powerForDistance(dist);
    // 遠くへ転がすほど、毎回違うずれが足される（はじき方の「右・左◯°」の表示には入れない）
    this.swing = { t: 0, power, wind: pull, ang: this.cam.ang + err + this.farSpread(dist), fired: false };
  }

  /** 転がす距離 dist (m) に応じた、毎回違う向きのずれ（ラジアン）。正規分布で、標準偏差は config shot.farSpread */
  farSpread(dist) {
    const { near, base, perM } = GB.Config.shot.farSpread;
    const sdDeg = (base * Math.min(dist / near, 1) + perM * Math.max(0, dist - near))
      * (GB.Config.shot.assistErrorScale[this.assist] ?? 1);
    const g = Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
    return (g * sdDeg * Math.PI) / 180;
  }

  /** CPU が打つ：決めた強さ・向きでキャラが振り、振り下ろした瞬間に打つ（振りかぶりの大きさは強さに合わせる） */
  cpuFire(power, ang) {
    this.lastShot = null;
    this.firedAtGate = false;
    this.swing = { t: 0, power, wind: Math.min(1, 0.25 + power), ang, fired: false };
  }

  /** 見ている向きへ打つ（スパーク中は相手球を飛ばす） */
  hit(power, ang) {
    const L = power * GB.Config.shot.maxDrag;
    // game.shoot / spark は「引っ張りベクトル」を受け取り、その逆向きに飛ばす
    const dx = -Math.cos(ang) * L, dy = -Math.sin(ang) * L;
    if (this.game.phase === 'spark') this.game.spark(dx, dy);
    else this.game.shoot(dx, dy);
    this.userAng = null;
  }

  /** カメラ（とキャラ）が今の球の後ろに着いたか。着くまでは狙えない */
  arrived(game) {
    const b = game.currentBall;
    return !!this.cam && Math.hypot(this.cam.x - b.x, this.cam.y - b.y) < 0.03;
  }

  /** 振っている間と、打った直後の少しの間は、上からの画面に切り替えずこの視点のまま見せる */
  isHolding() {
    return !!this.swing || performance.now() < this.holdUntil;
  }

  /** スティックの振り具合：正なら後ろへ振りかぶり、負なら前へ振り抜き。引いている間は引いた分だけ振りかぶる */
  swingAmount() {
    const s = this.swing;
    const { downTime, followTime } = GB.Config.character;
    if (!s) return this.pullRatio();
    if (s.t < downTime) return s.wind * (1 - s.t / downTime);
    return -Math.min((s.t - downTime) / followTime, 1) * 0.6;
  }

  /**
   * 球 b の次の目標 { x, y, dir, label, note, around }。from（打つ所。ふだんは b の位置）から見て：
   *   ゲートの中で止まっている → ゲートの向こう側（抜ける）
   *   ゲートの裏側・斜めすぎる（gate.aimMaxAngleDeg より横）→ ゲートの手前の正面（CPU と同じ cpu.approachBack）へ寄せる
   *   ほか → ゲートの中心。ゲートを全部通ったらポール
   */
  targetOf(game, b, from = b) {
    const label = game.nextTargetLabel(b);
    const g = game.gates[b.nextGate];
    if (!g || b.finished) return { x: game.pole.x, y: game.pole.y, dir: null, label, note: '', around: false };
    if (from === b && b.gateEntry === b.nextGate) {
      return { x: g.x + g.dir.x * 0.5, y: g.y + g.dir.y * 0.5, dir: g.dir, label: `${label}を抜ける`, note: 'ゲートの中', around: false };
    }
    const vx = from.x - g.x, vy = from.y - g.y;
    const along = vx * g.dir.x + vy * g.dir.y;           // 負 = 入口側
    const side = Math.abs(vx * g.lat.x + vy * g.lat.y);   // ゲートの正面からの横のずれ
    const max = Math.tan((GB.Config.gate.aimMaxAngleDeg * Math.PI) / 180);
    if (along < 0 && side <= -along * max) return { x: g.x, y: g.y, dir: g.dir, label, note: '', around: false };
    const back = GB.Config.cpu.approachBack;
    return {
      x: g.x - g.dir.x * back, y: g.y - g.dir.y * back, dir: g.dir,
      label: `${label}の前へ`, note: along >= 0 ? 'うら側' : '角度がきつい', around: true,
    };
  }

  /**
   * 今狙っている所 { x, y, dir, label }。選んでいなければ（または選んだ球がもうコートにない）次のゲート・ポール
   */
  aimPoint(game) {
    const b = game.currentBall;
    const a = this.aim;
    if (a && a.kind === 'ball' && GB.BehindView.isAimableBall(game, a.ball)) {
      return { x: a.ball.x, y: a.ball.y, dir: null, label: game.ballName(a.ball) };
    }
    if (a && a.kind === 'corner') {
      const c = GB.BehindView.corners()[a.n - 1];
      return { x: c.x, y: c.y, dir: null, label: `第${a.n}コーナー` };
    }
    if (a && a.kind === 'out') {
      const o = GB.BehindView.nearestOut(b);
      return { x: o.x, y: o.y, dir: null, label: `第${o.n}ラインの外` };
    }
    // 味方の球のスパーク：その球の次のゲート（ポール）へ送る。選ぶ前もこれを狙っておく
    const t = game.phase === 'spark' ? game.sparkTarget : null;
    if (t && (a ? a.kind === 'send' : t.team === b.team)) {
      // 飛ばす球は自球にくっつけて置くので、自球の位置から見て決める
      const s = this.targetOf(game, t, b);
      return { ...s, label: `${game.ballName(t)}を${s.around ? s.label : `${s.label}へ`}` };
    }
    return this.targetOf(game, b);
  }

  /** 狙える球：今の球以外で、コートの中にある（スタート前・上がり・アウトボールでない）球 */
  static isAimableBall(game, ball) {
    return !!ball && ball !== game.currentBall && ball.inPlay && !ball.finished && !ball.out;
  }

  /**
   * いちばん近いラインの外の狙い点（スパークで相手球を外へ出すとき）。ラインに垂直に、ラインから 1m 外。
   * 第1 = 右辺、第2 = 上辺、第3 = 左辺、第4 = 下辺。{ x, y, n, dist（ラインまで） }
   */
  static nearestOut(b) {
    const { width: w, height: h } = GB.Config.court;
    const beyond = 1;
    const cands = [
      { n: 1, dist: w - b.x, x: w + beyond, y: b.y },
      { n: 2, dist: b.y, x: b.x, y: -beyond },
      { n: 3, dist: b.x, x: -beyond, y: b.y },
      { n: 4, dist: h - b.y, x: b.x, y: h + beyond },
    ];
    return cands.reduce((p, q) => (q.dist < p.dist ? q : p));
  }

  /** 第1〜第4コーナー（第1 = 右下、第2 = 右上、第3 = 左上、第4 = 左下） */
  static corners() {
    const { width: w, height: h } = GB.Config.court;
    return [{ x: w, y: h }, { x: w, y: 0 }, { x: 0, y: 0 }, { x: 0, y: h }];
  }

  /** 狙いを決める（カードで選んだとき）。カメラはそちらへ回り込み、強さの段階は距離に合うものにする */
  setAim(aim) {
    this.aim = aim;
    this.userAng = null;
    this.needPick = false;
    this.level = this.autoLevel(this.game);
  }

  /** 狙いまでの距離に合う強さの段階：levelMargin 倍まで届く段階のうち一番弱いもの */
  autoLevel(game) {
    const { levels, levelMargin } = GB.Config.shot;
    const b = game.currentBall, p = this.aimPoint(game);
    const D = Math.hypot(p.x - b.x, p.y - b.y);
    const i = levels.findIndex(l => l.maxDist >= D * levelMargin);
    return i < 0 ? levels.length - 1 : i;
  }

  /** 今の強さの段階 { name, maxDist, view } */
  currentLevel() {
    const { levels } = GB.Config.shot;
    return levels[Math.min(Math.max(this.level, 0), levels.length - 1)];
  }

  /** 狙いを選ぶカードを出す時か */
  wantsPicker(game) {
    return this.needPick && this.active && !this.cpu && !this.placing && !this.swing && !this.drag && game.canShoot();
  }

  /** カメラが向かうべき位置と向き：今の球から狙っている所を向く */
  desired(game) {
    const b = game.currentBall;
    const t = this.aimPoint(game);
    if (this.placing && game.entering) {
      // 置き場所を決めている間は、カメラは球の動きの placeFollow 倍だけ動く
      // （球を追いきらないので、◀ ▶ で球がゲートやエリアの枠に対して動いて見え、画面からも出ない）
      const s = GB.Config.start;
      const x = s.x + (b.x - s.x) * GB.Config.view.behind.placeFollow;
      return { x, y: s.y, ang: Math.atan2(t.y - s.y, t.x - x) };
    }
    const dx = t.x - b.x, dy = t.y - b.y;
    // 目標のすぐそばでは向きが定まらないので、ゲートの通る向きを使う
    const ang = Math.hypot(dx, dy) < 0.3 && t.dir
      ? Math.atan2(t.dir.y, t.dir.x)
      : Math.atan2(dy, dx);
    return { x: b.x, y: b.y, ang };
  }

  /** 球が止まっている間だけ、カメラを今の球の後ろへなめらかに動かす */
  update(game, dt) {
    if (!this.active) this.cancel();
    // カードが開いている間は、画面を上へずらす（なめらかに）
    // ただし狙う先（ゲートなど）が画面の上に隠れない所まで（pickTop px より下に残す）
    // 練習のカードなど上に札が出ているときは（topSafe px）、狙う先がその下に見えるよう少し下げる
    const { pickShift, pickTop, safeDownMax } = GB.Config.view.behind;
    let wantShift = 0, top = this.topSafe || 0;
    if (this.picking) { wantShift = -(this.H || 0) * pickShift; top = Math.max(top, pickTop); }
    if (top > 0 && this.focal && !game.balls.some(b => b.moving)) {
      const t = this.aimPoint(game);
      const c = t && this.toCam(t.x, t.y, 0);
      if (c && c.d > 0.1) {
        const y0 = this.toScreen(c).y - this.yShift; // ずらさないときの高さ
        wantShift = Math.min((this.H || 0) * safeDownMax, Math.max(wantShift, top - y0));
      }
    }
    this.yShift += (wantShift - this.yShift) * Math.min(1, dt * 8);
    // スティックの振り：振り下ろし終わったら打ち、振り抜き終わったら終わる
    const s = this.swing;
    if (s) {
      const { downTime, followTime, holdMs } = GB.Config.character;
      s.t += dt;
      if (!s.fired && s.t >= downTime) {
        s.fired = true;
        this.hit(s.power, s.ang);
        this.holdUntil = performance.now() + holdMs;
      }
      if (s.t >= downTime + followTime + 0.1) this.swing = null;
    }
    // 打つ球や打ち方が変わったら、自分で決めた向きは忘れて次の目標を向き直す
    const key = `${game.balls.indexOf(game.currentBall)}/${game.phase}/${game.sparkQueue.length}`;
    if (key !== this.turnKey || !game.isSettled) this.userAng = null;
    if (key !== this.turnKey) { // 打つ機会ごとに狙いを選び直す（強さの段階も次のゲートまでの距離に合わせ直す）
      this.aim = null;
      this.needPick = true;
      this.level = this.autoLevel(game);
    }
    this.turnKey = key;
    if (game.currentBall !== this.lastBall) this.lastShot = null; // 別の球の番になったらゲージを空に
    this.lastBall = game.currentBall;

    const want = this.desired(game);
    if (this.userAng !== null) want.ang = this.userAng;
    if (!this.cam) { this.cam = want; this.charPos = { ...want }; return; }
    if (!game.isSettled) {
      // 転がっている間：追いかけるなら球を追い、そうでなければその場で見送る
      if (this.chase) this.followRolling(game, dt);
      return;
    }
    this.focus = null;
    const k = 1 - Math.exp(-GB.Config.view.behind.followSpeed * dt);
    this.cam.x += (want.x - this.cam.x) * k;
    this.cam.y += (want.y - this.cam.y) * k;
    let da = want.ang - this.cam.ang;
    da = Math.atan2(Math.sin(da), Math.cos(da)); // 近い回り方で回す
    this.cam.ang += da * k;
    // キャラは止まっている間はカメラ（今の球の後ろ）と一緒に動き、打った後はその場に残る
    //（置き場所を決めている間は、カメラは止まっていてもキャラは球のそばに立つ）
    const me = game.currentBall;
    this.charPos = this.placing && game.entering
      ? { x: me.x, y: me.y, ang: this.cam.ang }
      : { x: this.cam.x, y: this.cam.y, ang: this.cam.ang };
    this.updateShape(game, dt);
  }

  /**
   * カメラの形（球の何m後ろ・高さ・どこを見るか）。強さの段階の view（0〜1）で決める：
   * 0 は普段の後ろから、1 は高く上げて見下ろす（近くを打つとき）。なめらかに切り替える
   */
  updateShape(game, dt) {
    const base = GB.Config.view.behind;
    const { back, height, ballBelowDeg } = base.close;
    const t = Math.max(0, Math.min(1, this.currentLevel().view));
    const lerp = (a, z) => a + (z - a) * t;
    const wb = lerp(base.back, back), wh = lerp(base.height, height);
    // 球が画面の中央からどれだけ下に見えるか（角度）。普段の形のときの角度から ballBelowDeg へ寄せる。
    // こうすると、見下ろしても球は画面の同じくらいの高さにあり、下へ引く余白が残る
    const baseBelow = Math.atan2(base.height, base.back) - Math.atan2(base.height, base.back + base.lookAhead);
    const below = lerp(baseBelow, (ballBelowDeg * Math.PI) / 180);
    const pitch = Math.atan2(wh, wb) - below;
    const want = { back: wb, height: wh, lookAhead: wh / Math.tan(pitch) - wb };
    if (!this.shape) { this.shape = want; return; }
    const k = 1 - Math.exp(-base.followSpeed * dt);
    for (const key of ['back', 'height', 'lookAhead']) this.shape[key] += (want[key] - this.shape[key]) * k;
  }

  /** 転がっている球を後ろから追いかける。追うのはいちばん速い球（止まるまで同じ球） */
  followRolling(game, dt) {
    if (!this.focus || !this.focus.moving) {
      let best = null, bestSpeed = 0;
      for (const b of game.balls) {
        const sp = Math.hypot(b.vx, b.vy);
        if (b.moving && sp > bestSpeed) { best = b; bestSpeed = sp; }
      }
      if (best) this.focus = best;
    }
    const f = this.focus;
    if (!f) return;
    const { chaseSpeed, chaseTurn } = GB.Config.view.behind;
    const k = 1 - Math.exp(-chaseSpeed * dt);
    this.cam.x += (f.x - this.cam.x) * k;
    this.cam.y += (f.y - this.cam.y) * k;
    // 当たって向きが変わったら、ゆっくり球の進む向きへ回り込む
    if (Math.hypot(f.vx, f.vy) > 0.3) {
      let da = Math.atan2(f.vy, f.vx) - this.cam.ang;
      da = Math.atan2(Math.sin(da), Math.cos(da));
      this.cam.ang += da * (1 - Math.exp(-chaseTurn * dt));
    }
  }

  /** カメラの位置・向きから、投影に使う値を決める */
  setup() {
    const { fov } = GB.Config.view.behind;
    const { back, height, lookAhead } = this.shape || GB.Config.view.behind;
    const c = this.cam;
    this.fx = Math.cos(c.ang); this.fy = Math.sin(c.ang); // 前
    this.rx = -this.fy; this.ry = this.fx;                // 右
    this.ex = c.x - this.fx * back;                       // カメラの位置
    this.ey = c.y - this.fy * back;
    this.ez = height;
    const pitch = Math.atan2(height, back + lookAhead);  // 少し見下ろす
    this.cp = Math.cos(pitch); this.sp = Math.sin(pitch);
    this.W = this.r.viewW; this.H = this.r.viewH;
    // 縦長・横長どちらでも見え方がそろうよう、短い辺に合わせる。
    // ただしスマホの縦画面では上の空と下の芝が広く余るので、縦の余りの分だけ少し寄せ（大きく映し）、
    // 画面全体も少し上へずらす（狙う先が大きく、下に引く余白が残る）
    const { portraitZoom = 0, portraitLift = 0 } = GB.Config.view.behind;
    const extra = Math.max(0, this.H - this.W);
    this.focal = ((Math.min(this.W, this.H) + extra * portraitZoom) / 2) / Math.tan((fov * Math.PI) / 360);
    this.baseShift = -extra * portraitLift;
  }

  /** 3D の点 → カメラから見た値（右・上・奥行き） */
  toCam(x, y, z) {
    const dx = x - this.ex, dy = y - this.ey, dz = z - this.ez;
    const h = dx * this.fx + dy * this.fy;
    return {
      r: dx * this.rx + dy * this.ry,
      u: h * this.sp + dz * this.cp,
      d: h * this.cp - dz * this.sp,
    };
  }

  /** カメラから見た値 → 画面の位置 */
  toScreen(c) {
    return { x: this.W / 2 + (this.focal * c.r) / c.d, y: this.H / 2 + this.yShift + this.baseShift - (this.focal * c.u) / c.d };
  }

  /** 3D の点 → 画面の位置（カメラの後ろなら null） */
  project(x, y, z = 0) {
    const c = this.toCam(x, y, z);
    if (c.d < GB.Config.view.behind.near) return null;
    const p = this.toScreen(c);
    p.d = c.d;
    return p;
  }

  /** 地面の多角形を塗る。カメラの後ろにはみ出す部分は切り取る */
  fillGround(pts, style) {
    const near = GB.Config.view.behind.near;
    const cs = pts.map(([x, y]) => this.toCam(x, y, 0));
    const out = [];
    for (let i = 0; i < cs.length; i++) {
      const a = cs[i], b = cs[(i + 1) % cs.length];
      const ain = a.d >= near, bin = b.d >= near;
      if (ain) out.push(a);
      if (ain !== bin) {
        const t = (near - a.d) / (b.d - a.d);
        out.push({ r: a.r + (b.r - a.r) * t, u: a.u + (b.u - a.u) * t, d: near });
      }
    }
    if (out.length < 3) return;
    const ctx = this.ctx;
    ctx.beginPath();
    out.forEach((c, i) => {
      const p = this.toScreen(c);
      if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
    ctx.fillStyle = style;
    ctx.fill();
  }

  fillRect(x1, y1, x2, y2, style) {
    this.fillGround([[x1, y1], [x2, y1], [x2, y2], [x1, y2]], style);
  }

  /** 地面に引いた線（幅 w の細長い四角） */
  groundLine(x1, y1, x2, y2, w, style) {
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len === 0) return;
    const nx = (-(y2 - y1) / len) * (w / 2), ny = ((x2 - x1) / len) * (w / 2);
    this.fillGround([[x1 + nx, y1 + ny], [x2 + nx, y2 + ny], [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]], style);
  }

  /** 地面の四角の枠線 */
  groundRectLine(x1, y1, x2, y2, w, style) {
    this.groundLine(x1, y1, x2, y1, w, style);
    this.groundLine(x2, y1, x2, y2, w, style);
    this.groundLine(x2, y2, x1, y2, w, style);
    this.groundLine(x1, y2, x1, y1, w, style);
  }

  /** 地面に置いた円（影や目印に使う） */
  groundCircle(x, y, rad, style) {
    const pts = [];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      pts.push([x + Math.cos(a) * rad, y + Math.sin(a) * rad]);
    }
    this.fillGround(pts, style);
  }

  draw(game) {
    if (!this.cam) return;
    this.setup();
    this.drawSky();
    this.drawCourt();

    // 立っている物・球は、遠い順に描く（近い物が手前に重なる）
    const target = game.currentBall.finished ? -1 : game.currentBall.nextGate;
    const items = [];
    game.gates.forEach((g, i) => items.push({ d: this.toCam(g.x, g.y, 0).d, draw: () => this.drawGate(g, i === target) }));
    const p = game.pole;
    items.push({ d: this.toCam(p.x, p.y, 0).d, draw: () => this.drawPole(p, target === game.gates.length) });
    for (const b of game.balls) {
      const isOut = b.out && b.inPlay && !b.finished;
      if (!b.active && !isOut) continue;
      items.push({
        d: this.toCam(b.x, b.y, 0).d,
        draw: () => this.drawBall(b, isOut && !b.active, b === game.currentBall, game.markedBalls.includes(b)),
      });
    }
    items.sort((a, b) => b.d - a.d);
    for (const it of items) it.draw();
    // ラインに掛かって止まった球は「セーフ」、外に出た球は「アウト」の札（転がっている間は出さない）
    if (game.isSettled) {
      const tags = [];
      for (const b of game.balls) {
        if (b.finished || !b.inPlay) continue;
        if (b.out) tags.push([b, 'アウト', '#e53935']);
        else if (b.active && game.isOnLine(b)) tags.push([b, 'セーフ', '#2e9b4f']);
      }
      tags.sort((a, b) => this.toCam(b[0].x, b[0].y, 0).d - this.toCam(a[0].x, a[0].y, 0).d); // 遠い札から
      for (const t of tags) this.drawLineTag(...t);
    }

    const me = game.currentBall;
    this.ballScreen = this.project(me.x, me.y, me.radius);
    const ready = this.active && game.canShoot() && !this.swing;
    const aiming = ready && !this.placing && this.arrived(game);
    if (aiming || (ready && this.placing)) this.drawAim(game);
    if (!game.winner) this.drawCharacter(game);
    if (ready && !this.placing) this.drawAimMarker(game); // 狙いの札はキャラに隠れないよう、キャラより後に描く
    if (this.cpu) return; // CPU の番：ゲージ・矢印・操作の案内は出さない（狙いの線だけ見せる）
    if (aiming && !this.picking) this.drawPowerGauge();
    if (aiming && !this.picking) this.drawOffscreenArrow(game);
    if ((aiming && !this.picking) || (ready && this.placing)) this.drawHint(game);
  }

  /** 打順 index（0〜。7人目からは頭からくり返す）の人の絵。読み込みが終わっていなければ null */
  static charImage(index) {
    const list = GB.Config.character.images || [];
    const src = list[(index + list.length) % list.length];
    if (!src) return null;
    const cache = (GB.BehindView.images = GB.BehindView.images || {});
    if (!cache[src]) {
      const img = new Image();
      img.src = src;
      cache[src] = img;
    }
    const img = cache[src];
    return img.complete && img.naturalWidth > 0 ? img : null;
  }

  /** スティック：握り hands から、地面の近くの頭（h1〜h2）まで */
  drawStick(hands, top, h1, h2) {
    if (!hands || !top || !h1 || !h2) return;
    const ctx = this.ctx;
    const seg = (a, b, w, color, cap = 'round') => {
      ctx.lineCap = cap;
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    };
    const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    const shift = (p, v) => ({ x: p.x + v.x, y: p.y + v.y });
    // 線の向きに直角で、画面の上（左上）側へ向く長さ1のベクトル（つやを置く側）
    const side = (a, b) => {
      const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
      let nx = -dy / l, ny = dx / l;
      if (ny + nx * 0.3 > 0) { nx = -nx; ny = -ny; }
      return { x: nx, y: ny };
    };

    // 柄：紺のシャフトに細いつや。握る所（上の3割）は黒いグリップと、巻いたテープの筋
    const sw = Math.max(2, (this.focal * 0.016) / top.d);
    const sn = side(hands, top);
    seg(hands, top, sw, '#27304a');
    seg(shift(lerp(hands, top, 0.3), { x: sn.x * sw * 0.22, y: sn.y * sw * 0.22 }), shift(top, { x: sn.x * sw * 0.22, y: sn.y * sw * 0.22 }),
      Math.max(1, sw * 0.3), 'rgba(170,185,215,0.75)');
    const gripEnd = lerp(hands, top, 0.3);
    const gw = sw * 1.35;
    seg(lerp(hands, top, -0.02), gripEnd, gw, '#15161c');
    if (gw >= 3) {
      for (let i = 1; i <= 4; i++) { // テープの筋（斜めの短い線）
        const c = lerp(hands, gripEnd, i / 5);
        ctx.lineCap = 'butt';
        ctx.strokeStyle = 'rgba(255,255,255,0.28)';
        ctx.lineWidth = Math.max(1, gw * 0.18);
        ctx.beginPath();
        ctx.moveTo(c.x + sn.x * gw * 0.5, c.y + sn.y * gw * 0.5 - gw * 0.15);
        ctx.lineTo(c.x - sn.x * gw * 0.5, c.y - sn.y * gw * 0.5 + gw * 0.15);
        ctx.stroke();
      }
    }

    // 頭：木の円筒（明るい面のつや）、両端に濃いキャップ、柄が刺さる所に銀の金具
    const hw = Math.max(4, (this.focal * 0.032) / top.d);
    const hn = side(h1, h2);
    seg(h1, h2, hw, '#b8783c', 'butt');
    seg(shift(h1, { x: hn.x * hw * 0.2, y: hn.y * hw * 0.2 }), shift(h2, { x: hn.x * hw * 0.2, y: hn.y * hw * 0.2 }),
      hw * 0.38, '#e3ad6e', 'butt');
    seg(shift(lerp(h1, h2, 0.04), { x: -hn.x * hw * 0.32, y: -hn.y * hw * 0.32 }), shift(lerp(h2, h1, 0.04), { x: -hn.x * hw * 0.32, y: -hn.y * hw * 0.32 }),
      hw * 0.18, 'rgba(90,50,20,0.45)', 'butt'); // 下側の影
    const cap = Math.min(0.14, 2.2 * hw / (Math.hypot(h2.x - h1.x, h2.y - h1.y) || 1));
    seg(h1, lerp(h1, h2, cap), hw * 1.08, '#3b2a1f', 'butt');
    seg(lerp(h2, h1, cap), h2, hw * 1.08, '#3b2a1f', 'butt');
    const mid = lerp(h1, h2, 0.5); // 柄は頭のまん中に刺さる
    const axis = { x: (h2.x - h1.x), y: (h2.y - h1.y) };
    const al = Math.hypot(axis.x, axis.y) || 1;
    const band = Math.max(1.5, hw * 0.35);
    seg({ x: mid.x - axis.x / al * band, y: mid.y - axis.y / al * band }, { x: mid.x + axis.x / al * band, y: mid.y + axis.y / al * band },
      hw * 1.12, '#c9ced6', 'butt');
    seg({ x: mid.x - axis.x / al * band * 0.4, y: mid.y - axis.y / al * band * 0.4 }, { x: mid.x + axis.x / al * band * 0.4, y: mid.y + axis.y / al * band * 0.4 },
      hw * 1.12, '#f4f6f9', 'butt');
  }

  /**
   * 絵のキャラ（横向き・右向き）。足元を立ち位置に合わせ、手描きのキャラと同じくらいの背の高さで描く。
   * 絵はスティックを持っていないので、絵の手の位置からスティックを描く
   */
  drawCharacterImage(img, feet, k, top, h1, h2) {
    const ctx = this.ctx;
    const { imageFoot, imageHand, imageTop, imageHeight } = GB.Config.character;
    const sx = img.naturalWidth / 133; // 絵の大きさが変わっても同じ位置を指すように
    const s = (imageHeight * k) / ((imageFoot.y - imageTop) * sx); // 絵の 1px が画面の何px か
    const breath = Math.sin(performance.now() / 600) * 0.003 * k; // 立っている間の小さな揺れ
    const x0 = feet.x + 0.02 * k - imageFoot.x * sx * s;
    const y0 = feet.y - imageFoot.y * sx * s;

    // 影
    ctx.fillStyle = 'rgba(20,50,25,0.28)';
    ctx.beginPath();
    ctx.ellipse(feet.x + 0.03 * k, feet.y, 0.13 * k, 0.03 * k, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.drawImage(img, x0, y0 + breath, img.naturalWidth * s, img.naturalHeight * s);
    const hands = { x: x0 + imageHand.x * sx * s, y: y0 + imageHand.y * sx * s + breath };
    this.drawStick(hands, top, h1, h2);
  }

  /**
   * 今打つ人のキャラ（2頭身・後ろ姿）。球の左に立ち、スティックで球を打つ。
   * 体は画面に向いた板として描き、スティックだけは 3D の点から描く。
   */
  drawCharacter(game) {
    const ctx = this.ctx;
    const me = game.currentBall;
    const c = this.charPos || this.cam; // 打った球の位置・向きを立ち位置の基準にする
    const fx = Math.cos(c.ang), fy = Math.sin(c.ang), rx = -fy, ry = fx;
    const { side, back, size } = GB.Config.character;
    const px = c.x - rx * side - fx * back, py = c.y - ry * side - fy * back;
    const feet = this.project(px, py, 0);
    if (!feet) return;
    // 転がる球を追いかける間に、カメラがその場に残ったキャラのすぐ近くを通ると、手前に巨大に映る。
    // 球が動いている間は、カメラに近いほど薄くし、近すぎたら描かない
    let fade = 1;
    if (!game.isSettled) {
      const { charFadeFar = 0.9, charFadeNear = 0.5 } = GB.Config.view.behind;
      fade = Math.min(1, Math.max(0, (feet.d - charFadeNear) / (charFadeFar - charFadeNear)));
      if (fade <= 0) return;
    }
    ctx.save();
    ctx.globalAlpha *= fade;
    try {
      this.drawCharacterBody(game, me, c, fx, fy, rx, ry, px, py, feet, size);
    } finally {
      ctx.restore();
    }
  }

  /** drawCharacter の本体（立ち位置とカメラからの距離を決めた後） */
  drawCharacterBody(game, me, c, fx, fy, rx, ry, px, py, feet, size) {
    const ctx = this.ctx;
    const k = (this.focal / feet.d) * size; // 体を描くときの 1 単位あたりの px

    // スティックの位置（3D）。真後ろから見ると前後の動きは見えにくいので、振ったときは高く上げて見せる
    const sw = this.swingAmount();
    const off = 0.1 + sw * 0.18;            // 頭が球の何m後ろにあるか（前へ振り抜くと負）
    const hz = 0.025 + Math.abs(sw) * 0.35; // 振ると頭が上がる
    const hx = c.x - fx * off, hy = c.y - fy * off;
    // 握り：体の右（球の側）に腕を下ろした所
    const hands = this.project(px + rx * 0.13 * size, py + ry * 0.13 * size, 0.2 * size);
    const top = this.project(hx, hy, hz + 0.02);
    const h1 = this.project(hx - fx * 0.035, hy - fy * 0.035, hz);
    const h2 = this.project(hx + fx * 0.035, hy + fy * 0.035, hz);

    // 絵が読み込めていれば絵で描く（読み込めないときは下の手描きのキャラ）
    const img = GB.BehindView.charImage(game.balls.indexOf(me));
    if (img) {
      this.drawCharacterImage(img, feet, k, top, h1, h2);
      return;
    }

    // 色：ポロシャツはチームの色。髪型・肌・ズボンなどは球ごとの人で変える
    const style = GB.BehindView.PEOPLE[(game.balls.indexOf(me) + 600) % GB.BehindView.PEOPLE.length];
    const shirt = me.color || '#e5484d';
    const ink = me.textColor || '#fff';
    const { skin, skinDark, hair, pants, pantsDark } = style;
    const outline = 'rgba(40,30,30,0.55)';
    const breath = Math.sin(performance.now() / 600) * 0.003; // 立っている間の小さな揺れ
    // 握りの位置を、体を描く座標（足元が原点・上がマイナス）に直す
    const gx = hands ? (hands.x - feet.x) / k : 0.14;
    const gy = hands ? (hands.y - feet.y) / k - breath : -0.22;

    /** 体を描く座標にして fn を実行する */
    const body = fn => {
      ctx.save();
      ctx.translate(feet.x, feet.y);
      ctx.scale(k, k);
      ctx.lineWidth = 1.6 / k;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = outline;
      fn();
      ctx.restore();
    };
    /** 輪郭付きの太い線（腕・足） */
    const limb = (pts, w, color) => {
      const path = () => {
        ctx.beginPath();
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      };
      path();
      ctx.strokeStyle = outline;
      ctx.lineWidth = w + 3.2 / k;
      ctx.stroke();
      path();
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.stroke();
      ctx.lineWidth = 1.6 / k;
      ctx.strokeStyle = outline;
    };
    const blob = (x, y, rx2, ry2, fill, rot = 0) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx2, ry2, rot, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.stroke();
    };
    const shoulder = [0.03, -0.375];
    /** 肩から握りまでの腕（ひじを少し曲げる）と手 */
    const arm = (sx, armColor, sleeve) => {
      const [x0, y0] = [shoulder[0] + sx, shoulder[1]];
      const ex = (x0 + gx) / 2 + 0.015, ey = (y0 + gy) / 2 + 0.01; // ひじ
      limb([[x0, y0], [ex, ey], [gx, gy]], 0.034, armColor);
      limb([[x0, y0], [x0 + (ex - x0) * 0.45, y0 + (ey - y0) * 0.45]], 0.05, sleeve); // 半袖
      blob(gx, gy, 0.022, 0.022, armColor); // 手
    };

    // ① 体（球のほうを向いた横向き。顔は右。少し前かがみで構える）
    body(() => {
      ctx.fillStyle = 'rgba(20,50,25,0.28)'; // 影
      ctx.beginPath();
      ctx.ellipse(0.03, 0, 0.13, 0.03, 0, 0, Math.PI * 2);
      ctx.fill();

      // 足：ひざを少し曲げる。奥の足は少し暗く
      const leg = (dx, color) => {
        limb([[dx - 0.005, -0.25], [dx + 0.03, -0.13], [dx + 0.005, -0.03]], 0.052, color);
        blob(dx + 0.03, -0.018, 0.045, 0.02, '#f4f4f4'); // くつ
      };
      leg(-0.03, pantsDark);
      ctx.translate(0, breath);
      arm(-0.015, skinDark, shirt); // 奥の腕
      ctx.translate(0, -breath);
      leg(0.015, pants);
      ctx.translate(0, breath);

      // 胴：腰から少し前へ傾ける
      ctx.save();
      ctx.translate(0, -0.24);
      ctx.rotate(0.22);
      ctx.beginPath();
      ctx.roundRect(-0.055, -0.16, 0.11, 0.175, 0.045);
      ctx.fillStyle = shirt;
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(0,0,0,0.12)'; // ポロシャツのすそ
      ctx.fillRect(-0.055, 0.0, 0.11, 0.012);
      ctx.fillStyle = ink;                // 胸の番号（球と同じ番号）
      ctx.font = `800 0.05px ${GB.Renderer.FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(me.label || '', 0.01, -0.08);
      ctx.restore();

      // 首と頭（少しうつむいて球を見る）
      ctx.save();
      ctx.translate(0.035, -0.4);
      ctx.rotate(0.18);
      ctx.fillStyle = skin;
      ctx.fillRect(-0.016, -0.04, 0.032, 0.05); // 首
      ctx.strokeRect(-0.016, -0.04, 0.032, 0.05);
      ctx.beginPath(); // えり
      ctx.moveTo(-0.03, 0.0);
      ctx.lineTo(0.0, 0.02);
      ctx.lineTo(0.03, 0.0);
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 0.012;
      ctx.stroke();
      ctx.lineWidth = 1.6 / k;
      ctx.strokeStyle = outline;

      const headPath = () => {
        ctx.beginPath();
        ctx.ellipse(0, -0.1, 0.072, 0.085, 0, 0, Math.PI * 2);
      };
      // 頭の後ろに垂れる髪（ポニーテール・ボブ）は、頭より先に描く
      if (style.cut === 'ponytail') {
        blob(-0.085, -0.08, 0.03, 0.06, hair, 0.5);
        blob(-0.07, -0.13, 0.014, 0.012, '#d9534f'); // 髪どめ
      } else if (style.cut === 'bob') {
        ctx.beginPath();
        ctx.ellipse(-0.032, -0.085, 0.066, 0.08, 0, 0, Math.PI * 2);
        ctx.fillStyle = hair;
        ctx.fill();
        ctx.stroke();
      } else if (style.cut === 'curly') {
        for (const [cx, cy] of [[-0.065, -0.085], [-0.06, -0.13], [-0.03, -0.165], [0.01, -0.178], [0.045, -0.165]]) {
          blob(cx, cy, 0.024, 0.022, hair);
        }
      }
      headPath();
      ctx.fillStyle = skin;
      ctx.fill();
      // 鼻（横顔の出っ張り）
      ctx.beginPath();
      ctx.moveTo(0.066, -0.115);
      ctx.quadraticCurveTo(0.088, -0.09, 0.068, -0.085);
      ctx.fillStyle = skin;
      ctx.fill();
      ctx.stroke();
      // 頭にかかる髪（頭の形で切り抜く）
      ctx.save();
      headPath();
      ctx.clip();
      ctx.fillStyle = hair;
      ctx.beginPath();
      if (style.cut === 'thin') {
        // 年配の男性：てっぺんは薄く、横と後ろだけ
        ctx.ellipse(-0.05, -0.1, 0.05, 0.05, 0, 0, Math.PI * 2);
      } else {
        ctx.ellipse(-0.035, -0.15, 0.08, 0.07, -0.2, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.restore();
      headPath();
      ctx.stroke();
      // 前髪の毛先（年配の男性・巻き毛にはなし）
      if (style.cut !== 'thin' && style.cut !== 'curly') {
        ctx.beginPath();
        ctx.moveTo(0.02, -0.18);
        ctx.quadraticCurveTo(0.065, -0.17, 0.072, -0.13);
        ctx.quadraticCurveTo(0.04, -0.15, 0.02, -0.15);
        ctx.fillStyle = hair;
        ctx.fill();
      }
      blob(-0.005, -0.095, 0.014, 0.02, skin); // 耳
      // 目・まゆ・口（小さく、自然に）
      ctx.beginPath();
      ctx.ellipse(0.045, -0.105, 0.007, 0.01, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#2b2222';
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0.034, -0.128);
      ctx.lineTo(0.058, -0.126);
      ctx.strokeStyle = hair;
      ctx.lineWidth = 0.008;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0.05, -0.058);
      ctx.lineTo(0.064, -0.06);
      ctx.strokeStyle = '#9a5a4a';
      ctx.lineWidth = 0.005;
      ctx.stroke();
      if (style.glasses) {
        // 眼鏡（横から見たレンズとつる）
        ctx.strokeStyle = '#4a4a4a';
        ctx.lineWidth = 0.006;
        ctx.beginPath();
        ctx.roundRect(0.032, -0.117, 0.03, 0.022, 0.006);
        ctx.moveTo(0.032, -0.108);
        ctx.lineTo(0.0, -0.104);
        ctx.stroke();
      }
      ctx.restore();
    });

    // ② スティック（手前の腕で握るので、体のあと・手前の腕の前に描く）
    this.drawStick(hands, top, h1, h2);

    // ③ 手前の腕と手（スティックを握る）
    body(() => {
      ctx.translate(0, breath);
      arm(0.01, skin, shirt);
    });
  }

  /**
   * 今の向きにまっすぐ打つと当たってしまう「当てると反則」の球（なければ null）。
   * この番ですでにスパークした球、アウトボールの打ち入れならほかの全部の球。
   * 引いている間は転がる距離まで、引く前は狙いの所（短くても 6m）までを調べる
   */
  foulBallOnLine(game) {
    if (game.phase === 'spark' || !this.cam) return null;
    const me = game.currentBall;
    const bad = game.reentering ? game.balls.filter(o => o !== me && o.active) : game.sparked.filter(o => o.active);
    if (bad.length === 0) return null;
    const fx = Math.cos(this.cam.ang), fy = Math.sin(this.cam.ang);
    const pull = this.pullRatio();
    const p = this.aimPoint(game);
    const len = pull > 0
      ? GB.BehindView.distanceFor(pull, 0, this.currentLevel().maxDist) + me.radius
      : Math.max(6, Math.hypot(p.x - me.x, p.y - me.y));
    let hit = null, best = Infinity;
    for (const o of bad) {
      const dx = o.x - me.x, dy = o.y - me.y;
      const along = dx * fx + dy * fy;
      const side = Math.abs(dx * fy - dy * fx);
      if (along > 0 && along < len + o.radius && side < me.radius + o.radius && along < best) { hit = o; best = along; }
    }
    return hit;
  }

  /** 狙う向きの線（地面に点線）。スパーク中は相手球の置き位置も出す。当てると反則の球が線の上にあれば赤くする */
  drawAim(game) {
    const me = game.currentBall;
    const fx = Math.cos(this.cam.ang), fy = Math.sin(this.cam.ang);
    const foul = this.foulBallOnLine(game);
    const color = foul ? 'rgba(229,57,53,0.9)' : 'rgba(255,255,255,0.75)';
    for (let s = 0.15; s < 6; s += 0.4) {
      const e = Math.min(s + 0.22, 6);
      this.groundLine(me.x + fx * s, me.y + fy * s, me.x + fx * e, me.y + fy * e, 0.025, color);
    }
    const fc = foul && this.project(foul.x, foul.y, foul.radius);
    if (fc) { // 当たってしまう球に赤い輪（広がりながら薄くなる輪と、太い輪）
      const ctx = this.ctx;
      const sr = Math.max(4, (this.focal * foul.radius) / fc.d);
      const t = (performance.now() % 900) / 900;
      ctx.strokeStyle = `rgba(229,57,53,${0.9 * (1 - t)})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(fc.x, fc.y, sr + 5 + t * 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(229,57,53,0.95)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(fc.x, fc.y, sr + 4, 0, Math.PI * 2);
      ctx.stroke();
    }
    this.drawReach(game);

    const target = game.sparkTarget;
    if (!target) return;
    const pos = game.sparkPlacement(-fx, -fy);
    const c = pos && this.project(pos.x, pos.y, target.radius);
    if (!c) return;
    const ctx = this.ctx;
    const sr = Math.max(2, (this.focal * target.radius) / c.d);
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.arc(c.x, c.y, sr, 0, Math.PI * 2);
    ctx.fillStyle = target.color;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(255,152,0,0.95)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(c.x, c.y, sr + 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /** 引いている間、狙いの線の上に「ここまで転がる」目安の印と距離を出す（何にも当たらないとき） */
  drawReach(game) {
    const pull = this.pullRatio();
    if (pull <= 0) return;
    const me = game.currentBall;
    const fx = Math.cos(this.cam.ang), fy = Math.sin(this.cam.ang);
    const dist = GB.BehindView.distanceFor(pull, 0, this.currentLevel().maxDist);
    const ex = me.x + fx * dist, ey = me.y + fy * dist;
    // 地面に横棒の印（狙いの向きに直角）と、球からそこまでの濃い線
    const rx = -fy * 0.25, ry = fx * 0.25;
    this.groundLine(me.x, me.y, ex, ey, 0.03, 'rgba(255,225,77,0.85)');
    this.groundLine(ex - rx, ey - ry, ex + rx, ey + ry, 0.06, 'rgba(255,152,0,0.95)');
    const p = this.project(ex, ey, 0.25);
    if (!p) return;
    const ctx = this.ctx;
    const text = dist < 1 ? `約${Math.round(dist * 100)}cm` : `約${dist.toFixed(1)}m`;
    ctx.font = `800 13px ${GB.Renderer.FONT}`;
    const w = ctx.measureText(text).width + 14;
    const x = Math.max(4, Math.min(this.W - w - 4, p.x - w / 2));
    const y = Math.max(this.horizonY || 0, p.y) - 22;
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, 20, 10);
    ctx.fill();
    ctx.fillStyle = '#c25e00';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + w / 2, y + 10);
  }

  /**
   * 右端のゲージ：引いている間は今の強さ。同じ球の直前の1打の強さは細い線で残し、
   * 下にその1打のはじき方（強め・弱め）と狙いからのずれを出す（手ごたえの目安）
   */
  drawPowerGauge() {
    const ctx = this.ctx;
    const shot = this.lastShot;
    const now = this.pullRatio();
    const h = Math.min(this.H * 0.4, 220), w = 12;
    const x = this.W - w - 16, y = (this.H - h) / 2;
    // ゲージ全体を半透明に（引いている間は少し濃く）
    const ga = GB.Config.view.behind.gaugeAlpha;
    const A = now > 0 ? ga.pull : ga.idle;
    ctx.save();
    ctx.globalAlpha = A;
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.beginPath();
    ctx.roundRect(x - 3, y - 3, w + 6, h + 6, 9);
    ctx.fill();
    if (now > 0) {
      const g = ctx.createLinearGradient(0, y + h, 0, y);
      g.addColorStop(0, 'hsl(120, 80%, 45%)');
      g.addColorStop(0.5, 'hsl(60, 90%, 50%)');
      g.addColorStop(1, 'hsl(0, 85%, 52%)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.roundRect(x, y + h * (1 - now), w, h * now, 6);
      ctx.fill();
    }
    // 前の1打の強さの線。強さの段階が違うときは、今の段階の目盛りで同じ距離の高さに動かして薄くする。
    // 今の段階では届かない距離なら出さない
    const sameLevel = shot && shot.level === this.level;
    const shotPull = shot && (sameLevel ? shot.pull : shot.dist / this.currentLevel().maxDist);
    if (shot && shotPull <= 1) {
      const ly = y + h * (1 - shotPull);
      ctx.globalAlpha = A * (sameLevel ? 1 : 0.5);
      ctx.fillStyle = '#3c4a40';
      ctx.fillRect(x - 6, ly - 1, w + 12, 2);
      // 線の左に「前 約5.5m」（手助けが「あり」のときだけ）
      if (this.assist === 'on') {
      ctx.font = `700 10px ${GB.Renderer.FONT}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      const d = shot.dist;
      ctx.fillText(`前 約${d < 1 ? `${Math.round(d * 100)}cm` : `${d.toFixed(1)}m`}`, x - 9, ly);
      }
      ctx.globalAlpha = A;
    }
    ctx.fillStyle = '#13235b';
    ctx.font = `800 13px ${GB.Renderer.FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const cx = x + w / 2 - 14;
    const label = now > 0 || !shot ? '強さ' : '前の1打';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)'; // 芝の上でも読めるよう白いふち
    ctx.strokeText(label, cx, y + h + 8);
    ctx.fillText(label, cx, y + h + 8);
    ctx.font = `700 12px ${GB.Renderer.FONT}`;
    if (shot && sameLevel && this.assist === 'on') { // 打った後の数字も「あり」のときだけ
      const pct = Math.round(shot.bonus * 100);
      ctx.fillText(pct === 0 ? 'はじき:ちょうど' : `はじき:${pct > 0 ? '強め+' : '弱め'}${pct}%`, cx, y + h + 24);
      const deg = (shot.err * 180) / Math.PI;
      ctx.fillText(Math.abs(deg) < 0.05 ? 'まっすぐ' : `${deg > 0 ? '右' : '左'}${Math.abs(deg).toFixed(1)}°`, cx, y + h + 40);
    }
    ctx.restore();
  }

  /** 空と海（リゾート）：濃い青の空、遠くの島影、雲、地平線まで広がる海ときらめき */
  drawSky() {
    const ctx = this.ctx;
    const { W, H } = this;
    // 地平線：前方のずっと遠くの地面が映る高さ
    const hy = H / 2 + this.yShift + this.baseShift - this.focal * (this.sp / this.cp);
    this.horizonY = hy;
    const sky = ctx.createLinearGradient(0, 0, 0, Math.max(hy, 1));
    sky.addColorStop(0, '#3fa9ee');
    sky.addColorStop(1, '#c4e9fb');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, Math.max(hy, 0) + 1);

    // 遠くの島影：決まった方角にだけ、低くかすんだ山の形（向きを変えると流れる）
    const angAt = x => this.cam.ang + Math.atan((x - W / 2) / this.focal);
    const islands = [{ a: 0.7, w: 0.35, h: 14 }, { a: 2.6, w: 0.22, h: 9 }, { a: 4.4, w: 0.45, h: 18 }, { a: 5.6, w: 0.18, h: 7 }];
    ctx.fillStyle = 'rgba(96,150,170,0.45)';
    ctx.beginPath();
    ctx.moveTo(0, hy);
    for (let x = 0; x <= W; x += 3) {
      let h = 0;
      for (const isl of islands) {
        const da = Math.atan2(Math.sin(angAt(x) - isl.a), Math.cos(angAt(x) - isl.a));
        const t = 1 - (da / isl.w) ** 2;
        if (t > 0) h = Math.max(h, isl.h * Math.sqrt(t) * (0.85 + 0.15 * Math.sin(da * 23)));
      }
      ctx.lineTo(x, hy - h * Math.min(1.4, this.focal / 400));
    }
    ctx.lineTo(W, hy);
    ctx.closePath();
    ctx.fill();

    // 雲：方角に固定して、向きを変えると流れる（ごくゆっくり動く）
    const halfW = Math.atan((W / 2) / this.focal) + 0.4;
    const along = b => { // 方角 b が画面のどこに映るか（見えなければ null）
      let da = Math.atan2(Math.sin(b - this.cam.ang), Math.cos(b - this.cam.ang));
      if (Math.abs(da) > halfW) return null;
      return W / 2 + this.focal * Math.tan(da);
    };
    const rand = k => { const v = Math.sin(k * 12.9898) * 43758.5453; return v - Math.floor(v); };
    if (hy > 30) {
      const drift = performance.now() / 600000;
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      for (let i = 0; i < 9; i++) {
        const x = along((i / 9) * Math.PI * 2 + rand(i) * 0.5 + drift);
        if (x === null) continue;
        const y = hy * (0.22 + rand(i + 20) * 0.4);
        const sz = (14 + rand(i + 40) * 16) * Math.min(1.4, this.focal / 400);
        ctx.beginPath();
        ctx.ellipse(x, y, sz * 1.6, sz * 0.55, 0, 0, Math.PI * 2);
        ctx.arc(x - sz * 0.6, y - sz * 0.25, sz * 0.6, 0, Math.PI * 2);
        ctx.arc(x + sz * 0.3, y - sz * 0.45, sz * 0.75, 0, Math.PI * 2);
        ctx.arc(x + sz * 1.0, y - sz * 0.1, sz * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 海：地平線は濃い青、手前ほど明るいエメラルド（手前は砂浜が上に描かれる）
    const sea = ctx.createLinearGradient(0, hy, 0, H);
    sea.addColorStop(0, '#1b7fc4');
    sea.addColorStop(0.25, '#2aa7d6');
    sea.addColorStop(1, '#5fd0dc');
    ctx.fillStyle = sea;
    ctx.fillRect(0, hy, W, H - hy);
    // きらめき：方角に固定した短い白い線が、ゆっくり光ったり消えたりする
    const hh = Math.max(0, Math.min(H - hy, H * 0.14));
    const now = performance.now() / 1000;
    const step = 0.03;
    const k0 = Math.floor((this.cam.ang - halfW) / step), k1 = Math.ceil((this.cam.ang + halfW) / step);
    ctx.lineCap = 'round';
    for (let k = k0; k <= k1; k++) {
      const x = along(k * step + rand(k) * step);
      if (x === null) continue;
      const depth = rand(k + 3) ** 1.6;                     // 地平線に近いほど多く・小さく
      const y = hy + 2 + depth * hh;
      const a = Math.max(0, Math.sin(now * (0.8 + rand(k + 5)) + k * 1.7));
      if (a < 0.2) continue;
      const len = 3 + depth * 9;
      ctx.strokeStyle = `rgba(255,255,255,${0.75 * a})`;
      ctx.lineWidth = 1 + depth * 1.5;
      ctx.beginPath();
      ctx.moveTo(x - len / 2, y);
      ctx.lineTo(x + len / 2, y);
      ctx.stroke();
    }
  }

  drawCourt() {
    const { width, height, outfield, lineWidth } = GB.Config.court;
    const o = outfield;

    // コートの周りの白い砂浜（その先は海）。波打ち際には白い泡の線と、浅瀬の明るい帯
    const beach = GB.BehindView.BEACH;
    this.fillRect(-o - beach - 1.2, -o - beach - 1.2, width + o + beach + 1.2, height + o + beach + 1.2, 'rgba(120,225,220,0.55)'); // 浅瀬
    this.fillRect(-o - beach, -o - beach, width + o + beach, height + o + beach, '#f4e8c8');
    this.groundRectLine(-o - beach, -o - beach, width + o + beach, height + o + beach, 0.18, 'rgba(255,255,255,0.9)'); // 泡
    this.groundRectLine(-o - 0.06, -o - 0.06, width + o + 0.06, height + o + 0.06, 0.12, 'rgba(150,120,60,0.22)'); // 芝との境目の影
    this.fillRect(-o, -o, width + o, height + o, '#74c063'); // 外野
    this.fillRect(0, 0, width, height, '#58b14c');           // 内野
    // 芝刈りの帯：縦の帯（明るい・暗いを交互に）に、うすい横の帯を重ねて格子に見せる
    const band = 1.25;
    for (let i = 0, x = -o; x < width + o; i++, x += band) {
      const x2 = Math.min(x + band, width + o);
      this.fillRect(x, -o, x2, height + o, i % 2 ? 'rgba(0,60,10,0.07)' : 'rgba(255,255,255,0.09)');
    }
    for (let j = 0, y = -o; y < height + o; j++, y += band * 2) {
      if (j % 2) this.fillRect(-o, y, width + o, Math.min(y + band * 2, height + o), 'rgba(255,255,255,0.05)');
    }
    // スタートエリア
    const sa = GB.Config.startArea;
    this.fillRect(sa.x1, sa.y1, sa.x2, sa.y2, 'rgba(255,255,255,0.2)');
    // 置き場所を決めている間は、動かせる範囲（スタートエリア）の枠を黄色く太く
    if (this.placing) this.groundRectLine(sa.x1, sa.y1, sa.x2, sa.y2, 0.035, 'rgba(255,225,77,0.95)');
    else this.groundRectLine(sa.x1, sa.y1, sa.x2, sa.y2, 0.02, 'rgba(255,255,255,0.9)');
    // アウトサイドライン・インサイドライン
    this.groundRectLine(-o, -o, width + o, height + o, lineWidth * 0.7, 'rgba(255,255,255,0.85)');
    // インサイドライン：上からの図と同じく、ラインの内側の縁がコートの境目（ラインの幅はコートの外側）
    const h = lineWidth / 2;
    this.groundRectLine(-h, -h, width + h, height + h, lineWidth, '#fff');

    this.drawHedge(o + 2.0);
    this.drawPalms();

    // 遠くほど白くかすむ
    const ctx = this.ctx;
    const hy = this.horizonY;
    const hh = this.H * 0.12;
    const haze = ctx.createLinearGradient(0, hy, 0, hy + hh);
    haze.addColorStop(0, 'rgba(196,233,251,0.7)'); // 空の地平線の色でかすませる
    haze.addColorStop(1, 'rgba(196,233,251,0)');
    ctx.fillStyle = haze;
    ctx.fillRect(0, hy, this.W, hh);
  }

  /**
   * 砂浜のヤシの木の位置（毎回同じ）。コートの線から 4〜5.5m 外のぐるりに、だいたい 6m おき。
   * { x, y, h（高さ m）, lx, ly（傾く向き）, lean（てっぺんのずれ m）, seed }
   */
  static palms() {
    if (GB.BehindView.palmList) return GB.BehindView.palmList;
    const { width: w, height: h, outfield: o } = GB.Config.court;
    const rand = k => { const v = Math.sin(k * 78.233 + 1.7) * 43758.5453; return v - Math.floor(v); };
    const m = o + 3.5;
    const x1 = -m, y1 = -m, x2 = w + m, y2 = h + m;
    const sides = [[x1, y1, x2, y1, 0, -1], [x2, y1, x2, y2, 1, 0], [x2, y2, x1, y2, 0, 1], [x1, y2, x1, y1, -1, 0]];
    const list = [];
    let k = 0;
    for (const [ax, ay, bx, by, nx, ny] of sides) {
      const len = Math.hypot(bx - ax, by - ay);
      const n = Math.max(2, Math.round(len / 6));
      for (let i = 0; i < n; i++, k++) {
        const t = (i + 0.3 + rand(k) * 0.4) / n;
        const out = rand(k + 50) * 1.5;                       // 外へ 0〜1.5m ずらす
        const a = Math.atan2(ny, nx) + (rand(k + 90) - 0.5) * 1.6; // だいたい海の方へ傾く
        list.push({
          x: ax + (bx - ax) * t + nx * out, y: ay + (by - ay) * t + ny * out,
          // 実物より低め（カメラが低いので、本物の高さだと葉が画面の上に切れる）
          h: 2.2 + rand(k + 20) * 1.2, lx: Math.cos(a), ly: Math.sin(a), lean: 0.3 + rand(k + 30) * 0.6, seed: k,
        });
      }
    }
    return (GB.BehindView.palmList = list);
  }

  /** ヤシの木を遠い順に描く（幹は少し曲がって傾き、てっぺんから葉が垂れる）。遠いほどうすく */
  drawPalms() {
    const ctx = this.ctx;
    const items = [];
    for (const p of GB.BehindView.palms()) {
      const base = this.project(p.x, p.y, 0);
      if (base) items.push({ p, base });
    }
    items.sort((a, b) => b.base.d - a.base.d);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const { p, base } of items) {
      const pts = [];
      for (let i = 0; i <= 6; i++) {
        const t = i / 6, off = p.lean * t * t;
        const q = this.project(p.x + p.lx * off, p.y + p.ly * off, p.h * t);
        if (!q) break;
        pts.push(q);
      }
      if (pts.length < 7) continue;
      const k = this.focal / base.d; // 1m が何 px か
      ctx.globalAlpha = Math.max(0.35, Math.min(1, 1.35 - base.d / 45));
      // 影（砂の上、斜め右下へ）
      this.groundLine(p.x, p.y, p.x + 1.2, p.y + 0.9, 0.25, 'rgba(120,100,60,0.18)');
      // 幹：根元は太く、上は細く。ところどころに節の線
      for (let i = 0; i < 6; i++) {
        ctx.strokeStyle = i % 2 ? '#9c6f43' : '#b07f50';
        ctx.lineWidth = Math.max(1.5, k * (0.3 - i * 0.025));
        ctx.beginPath();
        ctx.moveTo(pts[i].x, pts[i].y);
        ctx.lineTo(pts[i + 1].x, pts[i + 1].y);
        ctx.stroke();
      }
      // 葉：てっぺんから放射状に、先が垂れる葉を7枚（濃い緑の上に明るい緑）
      const top = pts[6];
      const L = k * 2.1;
      for (const [color, shrink] of [['#23803d', 1], ['#43b155', 0.78]]) {
        ctx.fillStyle = color;
        for (let j = 0; j < 7; j++) {
          const a = Math.PI * (1.05 + (j / 6) * 0.9) + Math.sin(p.seed * 3 + j) * 0.12 + (j % 2 ? 0 : Math.PI); // 上半分と、垂れる下側
          const len = L * shrink * (j % 2 ? 1 : 0.85);
          const ex = top.x + Math.cos(a) * len, ey = top.y + Math.sin(a) * len * 0.55 + len * 0.35; // 先は下へ垂れる
          const cx = top.x + Math.cos(a) * len * 0.55, cy = top.y + Math.sin(a) * len * 0.55 - len * 0.12;
          const wdt = len * 0.16;
          const nx = -Math.sin(a) * wdt, ny = Math.cos(a) * wdt;
          ctx.beginPath();
          ctx.moveTo(top.x, top.y);
          ctx.quadraticCurveTo(cx + nx, cy + ny, ex, ey);
          ctx.quadraticCurveTo(cx - nx, cy - ny, top.x, top.y);
          ctx.fill();
        }
      }
      // ヤシの実
      ctx.fillStyle = '#6b4a26';
      for (const dx of [-0.12, 0.1]) {
        ctx.beginPath();
        ctx.arc(top.x + dx * k, top.y + 0.1 * k, Math.max(1.5, k * 0.11), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /**
   * コートを囲む低い花の植え込み（コートの線から m だけ外）：1m ごとに、緑の植え込みの面と丸い茂み、
   * 赤・ピンク・黄色の花（ハイビスカス風）。遠い順に描き、遠いほどうすく
   */
  drawHedge(m) {
    const { width, height } = GB.Config.court;
    const ctx = this.ctx;
    const x1 = -m, y1 = -m, x2 = width + m, y2 = height + m;
    const pts = [];
    const side = (ax, ay, bx, by) => {
      const n = Math.round(Math.hypot(bx - ax, by - ay));
      for (let i = 0; i < n; i++) pts.push([ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n]);
    };
    side(x1, y1, x2, y1); side(x2, y1, x2, y2); side(x2, y2, x1, y2); side(x1, y2, x1, y1);
    const hh = 0.18; // 低め（高いと近くから見たとき海が隠れる）
    const flowers = ['#ff4f6d', '#ff8fb1', '#ffd23f', '#ff6a3d'];
    const segs = [];
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
      const a0 = this.project(ax, ay, 0), b0 = this.project(bx, by, 0);
      const aT = this.project(ax, ay, hh), bT = this.project(bx, by, hh);
      if (!a0 || !b0 || !aT || !bT) continue;
      segs.push({ i, ax, ay, bx, by, a0, b0, aT, bT, d: (a0.d + b0.d) / 2 });
    }
    segs.sort((p, q) => q.d - p.d);
    for (const s of segs) {
      ctx.globalAlpha = Math.max(0.4, Math.min(1, 1.3 - s.d / 35));
      // 植え込みの面（下は濃く）
      ctx.fillStyle = '#2f7d34';
      ctx.beginPath();
      ctx.moveTo(s.a0.x, s.a0.y); ctx.lineTo(s.b0.x, s.b0.y); ctx.lineTo(s.bT.x, s.bT.y); ctx.lineTo(s.aT.x, s.aT.y);
      ctx.closePath();
      ctx.fill();
      // 上の丸い茂みと花（1m に2つずつ）
      for (const t of [0.25, 0.75]) {
        const c = this.project(s.ax + (s.bx - s.ax) * t, s.ay + (s.by - s.ay) * t, hh);
        if (!c) continue;
        const r = Math.max(1.5, (this.focal * 0.15) / c.d);
        ctx.fillStyle = '#3f9e45';
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        ctx.beginPath();
        ctx.arc(c.x - r * 0.3, c.y - r * 0.35, r * 0.45, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = flowers[(s.i * 2 + (t > 0.5 ? 1 : 0)) % flowers.length];
        ctx.beginPath();
        ctx.arc(c.x + r * 0.25, c.y - r * 0.2, Math.max(1, r * 0.32), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** 縦の棒や線の太さ：実際の太さを映した大きさ。ただし細くなりすぎない */
  thick(realW, d, min) {
    return Math.max(min, (this.focal * realW) / d);
  }

  /** 目標を光らせる強さ（0〜1）：ゆっくり明るくなったり暗くなったりする */
  glow() {
    return 0.5 + 0.5 * Math.sin(performance.now() / 260);
  }

  /** 縦の棒・横の棒をつないだ線を、紺のふち・白い本体・光の筋の3重で描く（芝の上でもくっきり見える） */
  strokeBar(pts, w, active) {
    const ctx = this.ctx;
    const path = () => {
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    };
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (active) { // 目標：黄色い光の輪
      path();
      ctx.strokeStyle = `rgba(255,214,51,${0.35 + 0.35 * this.glow()})`;
      ctx.lineWidth = w + Math.max(8, w * 2.2);
      ctx.stroke();
    }
    path();
    ctx.strokeStyle = 'rgba(19,35,91,0.75)';
    ctx.lineWidth = w + Math.max(2, w * 0.6);
    ctx.stroke();
    path();
    ctx.strokeStyle = active ? '#fff6c2' : '#ffffff';
    ctx.lineWidth = w;
    ctx.stroke();
    if (w >= 3) { // 近いときだけ、棒の左側に光の筋
      ctx.save();
      ctx.translate(-w * 0.18, -w * 0.1);
      path();
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = w * 0.3;
      ctx.stroke();
      ctx.restore();
    }
  }

  drawGate(g, active) {
    const ctx = this.ctx;
    const gh = GB.Config.gate.height;
    const [p1, p2] = g.posts;
    const a = this.project(p1.x, p1.y, 0), at = this.project(p1.x, p1.y, gh);
    const b = this.project(p2.x, p2.y, 0), bt = this.project(p2.x, p2.y, gh);
    if (!a || !at || !b || !bt) return; // カメラの後ろ

    // 目標ゲートは足元を黄色く光らせる
    if (active) {
      this.groundLine(p1.x, p1.y, p2.x, p2.y, 0.1, `rgba(255,225,77,${0.5 + 0.35 * this.glow()})`);
      // 通る向きの矢印（入口の手前から出口の先へ）。逆から通しても通過にならないので、向きを見せる
      const { dir: d, lat: l } = g;
      const col = 'rgba(255,214,51,0.95)';
      this.groundLine(g.x - d.x * 0.32, g.y - d.y * 0.32, g.x + d.x * 0.16, g.y + d.y * 0.16, 0.035, col);
      this.fillGround([
        [g.x + d.x * 0.32, g.y + d.y * 0.32],
        [g.x + d.x * 0.14 + l.x * 0.09, g.y + d.y * 0.14 + l.y * 0.09],
        [g.x + d.x * 0.14 - l.x * 0.09, g.y + d.y * 0.14 - l.y * 0.09],
      ], col);
    }
    // 影（右下へ少し落とす）。足元には小さな丸い影
    this.groundLine(p1.x + 0.02, p1.y + 0.03, p2.x + 0.02, p2.y + 0.03, 0.025, 'rgba(20,50,25,0.28)');
    this.groundCircle(p1.x, p1.y, 0.02, 'rgba(20,50,25,0.3)');
    this.groundCircle(p2.x, p2.y, 0.02, 'rgba(20,50,25,0.3)');

    const d = (a.d + b.d) / 2;
    this.strokeBar([a, at, bt, b], this.thick(GB.Config.gate.postRadius * 2, d, 2.2), active);

    // 番号の札：ゲートの上に浮かべる。紺のふちの丸（目標は黄色で少し大きく、上下にゆれる）
    const lp = this.project(g.x, g.y, gh + 0.2);
    if (!lp) return;
    let fs = Math.round(Math.min(24, Math.max(12, this.focal * 0.13 / lp.d)));
    let y = lp.y;
    if (active) { fs = Math.round(fs * 1.15); y -= 3 * this.glow(); }
    const r = fs * 0.85;
    // 札からゲートの真ん中へ細い線（どのゲートの札か分かるように）
    const mid = this.project(g.x, g.y, gh);
    if (mid && mid.y - (y + r) > 4) {
      ctx.strokeStyle = active ? 'rgba(255,214,51,0.9)' : 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(lp.x, y + r);
      ctx.lineTo(mid.x, mid.y - 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(lp.x, y + 2, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(19,35,91,0.3)'; // 札の影
    ctx.fill();
    ctx.beginPath();
    ctx.arc(lp.x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = active ? '#ffd23f' : '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#13235b';
    ctx.lineWidth = Math.max(2, fs * 0.14);
    ctx.stroke();
    ctx.fillStyle = '#13235b';
    ctx.font = `900 ${fs}px ${GB.Renderer.FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(g.index + 1), lp.x, y + 1);
  }

  drawPole(p, active) {
    const ctx = this.ctx;
    const { radius, height } = GB.Config.pole;
    const bot = this.project(p.x, p.y, 0), top = this.project(p.x, p.y, height);
    if (!bot || !top) return;
    if (active) {
      this.groundCircle(p.x, p.y, 0.16, `rgba(255,225,77,${0.35 + 0.3 * this.glow()})`);
      this.groundCircle(p.x, p.y, 0.09, 'rgba(255,225,77,0.6)');
    }
    this.groundLine(p.x, p.y, p.x + 0.06, p.y + 0.09, 0.03, 'rgba(20,50,25,0.28)'); // 影
    this.groundCircle(p.x, p.y, radius * 1.6, 'rgba(20,50,25,0.3)');

    const w = this.thick(radius * 2, bot.d, 4);
    const h = bot.y - top.y;
    const x0 = bot.x - w / 2;
    // 目標：黄色い光の柱
    if (active) {
      ctx.fillStyle = `rgba(255,214,51,${0.3 + 0.3 * this.glow()})`;
      const pad = Math.max(5, w * 0.8);
      ctx.beginPath();
      ctx.roundRect(x0 - pad, top.y - pad, w + pad * 2, h + pad * 2, pad);
      ctx.fill();
    }
    // 紺のふち
    const edge = Math.max(1.5, w * 0.15);
    ctx.fillStyle = 'rgba(19,35,91,0.8)';
    ctx.beginPath();
    ctx.roundRect(x0 - edge, top.y - edge, w + edge * 2, h + edge, [w / 2 + edge, w / 2 + edge, 0, 0]);
    ctx.fill();
    // 赤白の縞（上から赤・白・赤・白・赤）。丸みは横のグラデーションで
    const bands = 5;
    for (let i = 0; i < bands; i++) {
      const y1 = top.y + (h * i) / bands, y2 = top.y + (h * (i + 1)) / bands;
      const red = i % 2 === 0;
      const gr = ctx.createLinearGradient(x0, 0, x0 + w, 0);
      gr.addColorStop(0, red ? '#ff7a7e' : '#ffffff');
      gr.addColorStop(0.45, red ? '#e5484d' : '#f3f5f4');
      gr.addColorStop(1, red ? '#a92328' : '#b9c1bd');
      ctx.fillStyle = gr;
      ctx.fillRect(x0, y1, w, y2 - y1 + 0.5);
    }
    // てっぺんの丸いふた
    ctx.beginPath();
    ctx.ellipse(top.x, top.y, w / 2, Math.max(1.5, w * 0.22), 0, 0, Math.PI * 2);
    ctx.fillStyle = '#ff8a8d';
    ctx.fill();
  }

  drawBall(b, faded, current, marked) {
    const ctx = this.ctx;
    const r = b.radius;

    // 地面の目印（今の球は広がる輪、タッチした球はオレンジの輪）
    if (current) {
      const t = (performance.now() % 1600) / 1600;
      this.groundCircle(b.x, b.y, r * 1.6 + t * 0.05, `rgba(255,255,255,${0.4 * (1 - t)})`);
    }
    if (marked) this.groundCircle(b.x, b.y, r * 2.4, 'rgba(255,152,0,0.7)');
    this.groundCircle(b.x + r * 0.35, b.y + r * 0.45, r * 1.05, 'rgba(20,50,25,0.3)'); // 影

    const c = this.project(b.x, b.y, r);
    if (!c) return;
    const sr = Math.max(2, (this.focal * r) / c.d);
    if (faded) ctx.globalAlpha = 0.45;
    ctx.beginPath();
    ctx.arc(c.x, c.y, sr, 0, Math.PI * 2);
    ctx.fillStyle = b.team === 'white'
      ? this.r.sphereGradient(c.x, c.y, sr, '#ffffff', '#f3f3f3', '#c4cac6')
      : this.r.sphereGradient(c.x, c.y, sr, '#ff8a8d', '#e5484d', '#a81f24');
    ctx.fill();
    // 白い球は明るい芝やスタートエリアに溶けやすいので、輪郭を濃く
    ctx.strokeStyle = b.team === 'white' ? 'rgba(0,0,0,0.6)' : 'rgba(0,0,0,0.35)';
    ctx.lineWidth = b.team === 'white' ? 1.5 : 1;
    ctx.stroke();
    if (b.label && sr >= 7) {
      ctx.fillStyle = b.textColor || '#fff';
      ctx.font = `800 ${Math.round(sr * 1.1)}px ${GB.Renderer.FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.label, c.x, c.y + 1);
    }
    ctx.globalAlpha = 1;
  }

  /** 球の上の小さな札（「セーフ」「アウト」）。遠くの球にも出す（遠いほど見分けにくいため） */
  drawLineTag(b, text, bg) {
    const lp = this.project(b.x, b.y, b.radius * 2.5);
    if (!lp) return;
    const sr = (this.focal * b.radius) / lp.d;
    const ctx = this.ctx;
    const fs = Math.round(Math.min(15, Math.max(11, sr * 1.4)));
    ctx.font = `900 ${fs}px ${GB.Renderer.FONT}`;
    const w = ctx.measureText(text).width + fs * 1.1, h = fs * 1.6;
    const bx = lp.x - w / 2, by = lp.y - h;
    ctx.fillStyle = bg;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(bx, by, w, h, h / 2);
    ctx.moveTo(lp.x - fs * 0.3, by + h);
    ctx.lineTo(lp.x, by + h + fs * 0.35);
    ctx.lineTo(lp.x + fs * 0.3, by + h);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, lp.x, by + h / 2 + 1);
  }

  /**
   * カードで選んだ狙い（球・コーナー・ラインの外）に、足元の光る輪と名前の札を出す。
   * 次のゲート（選んでいないとき）はゲートの札が黄色く光るので、ここでは描かない
   */
  drawAimMarker(game) {
    const a = this.aim;
    if (!a || !['ball', 'corner', 'out'].includes(a.kind)) return;
    const p = this.aimPoint(game);
    if (a.kind === 'ball' && !GB.BehindView.isAimableBall(game, a.ball)) return; // 選んだ球がもうない
    let { x, y } = p;
    if (a.kind === 'out') { // 1m 外の狙い点ではなく、ラインの上に印を出す
      const { width, height } = GB.Config.court;
      x = Math.min(Math.max(x, 0), width);
      y = Math.min(Math.max(y, 0), height);
    }
    const t = (performance.now() % 1400) / 1400;
    const bc = a.kind === 'ball' && this.project(x, y, a.ball.radius);
    if (bc) {
      // 狙う球：地面を塗ると球に重なって見えなくなるので、球のまわりに黄色い輪（広がる輪と太い輪）
      const ctx = this.ctx;
      const sr = Math.max(4, (this.focal * a.ball.radius) / bc.d);
      ctx.strokeStyle = `rgba(255,214,51,${0.9 * (1 - t)})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(bc.x, bc.y, sr + 5 + t * 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,214,51,0.95)';
      ctx.beginPath();
      ctx.arc(bc.x, bc.y, sr + 4, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      this.groundCircle(x, y, 0.16 + t * 0.08, `rgba(255,225,77,${0.75 * (1 - t)})`);
      this.groundCircle(x, y, 0.12, 'rgba(255,225,77,0.45)');
    }

    const lp = this.project(x, y, a.kind === 'ball' ? 0.4 : 0.32); // 球のときは少し高く（球に札がかからないように）
    if (!lp) return;
    const ctx = this.ctx;
    const fs = Math.round(Math.min(18, Math.max(12, this.focal * 0.1 / lp.d)));
    ctx.font = `800 ${fs}px ${GB.Renderer.FONT}`;
    const text = `🎯 ${p.label}`;
    const w = ctx.measureText(text).width + fs * 1.2, h = fs * 1.7;
    const bx = lp.x - w / 2, by = lp.y - h;
    ctx.fillStyle = '#ffe14d';
    ctx.strokeStyle = 'rgba(74,59,0,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, by, w, h, h / 2);
    ctx.moveTo(lp.x - fs * 0.35, by + h);  // 下向きの小さな三角
    ctx.lineTo(lp.x, by + h + fs * 0.4);
    ctx.lineTo(lp.x + fs * 0.35, by + h);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#4a3b00';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, lp.x, by + h / 2 + 1);
  }

  /**
   * 狙っている先（次のゲート・ポール、またはカードで選んだ所）が画面の外にあるとき、
   * 画面の端にその向きの黄色い矢印と「🎯 名前 ○m」を出す。後ろにあるときは、回ればよい側の端に出す
   */
  drawOffscreenArrow(game) {
    const p = this.aimPoint(game);
    const b = game.currentBall;
    const inset = GB.Config.view.behind.arrowInset;
    const W = this.W, H = this.H;
    const left = inset.left, right = W - inset.right, upper = inset.top, lower = H - inset.bottom;
    if (right <= left || lower <= upper) return;

    const c = this.toCam(p.x, p.y, 0.1);
    const cx = W / 2, cy = H / 2 + this.yShift + this.baseShift;
    let dx, dy;
    if (c.d > GB.Config.view.behind.near) {
      const s = this.toScreen(c);
      if (s.x >= left && s.x <= right && s.y >= upper && s.y <= lower) return; // 画面の中に見えている
      dx = s.x - cx; dy = s.y - cy;
    } else {
      // カメラの後ろ：回ればよい側（左右）の端に、少し下向きで出す（下の真ん中は球とキャラに重なるため）
      dx = c.r < 0 ? -1 : 1; dy = 0.35;
    }
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return;
    dx /= len; dy /= len;

    // 中心から矢印の向きに進んで、内側の枠に当たる所
    const tx = dx > 0 ? (right - cx) / dx : dx < 0 ? (left - cx) / dx : Infinity;
    const ty = dy > 0 ? (lower - cy) / dy : dy < 0 ? (upper - cy) / dy : Infinity;
    const t = Math.max(0, Math.min(tx, ty));
    const ax = cx + dx * t, ay = cy + dy * t;

    const ctx = this.ctx;
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 260);
    const size = 15 + pulse * 2;
    const ang = Math.atan2(dy, dx);
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(ang);
    ctx.beginPath();
    ctx.moveTo(size, 0);
    ctx.lineTo(-size * 0.7, -size * 0.8);
    ctx.lineTo(-size * 0.35, 0);
    ctx.lineTo(-size * 0.7, size * 0.8);
    ctx.closePath();
    ctx.fillStyle = '#ffe14d';
    ctx.strokeStyle = '#4a3b00';
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // 札は矢印の内側（画面の中心寄り）に、はみ出さないように置く
    const D = Math.hypot(p.x - b.x, p.y - b.y);
    const text = `🎯 ${p.label} ${D < 10 ? D.toFixed(1) : Math.round(D)}m`;
    const fs = 13;
    ctx.font = `800 ${fs}px ${GB.Renderer.FONT}`;
    const w = ctx.measureText(text).width + fs * 1.2, h = fs * 1.8;
    let lx = ax - dx * (size + w / 2 + 6), ly = ay - dy * (size + h / 2 + 4);
    lx = Math.min(Math.max(lx, w / 2 + 4), W - w / 2 - 4);
    ly = Math.min(Math.max(ly, h / 2 + 4), H - h / 2 - 4);
    ctx.fillStyle = 'rgba(255,225,77,0.95)';
    ctx.strokeStyle = 'rgba(74,59,0,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(lx - w / 2, ly - h / 2, w, h, h / 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#4a3b00';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, lx, ly + 1);
  }

  /** 下の操作の案内 */
  drawHint(game) {
    const ctx = this.ctx;
    const foul = !this.placing && this.foulBallOnLine(game);
    if (foul) { // 当てると反則の球が線の上にあるときは、案内の代わりに赤い注意を出す
      const warn = `⚠ ${game.ballName(foul)}に当たると反則（アウト）`;
      ctx.font = `800 13px ${GB.Renderer.FONT}`;
      const w = ctx.measureText(warn).width + 24;
      const x = this.W / 2 - w / 2, y = this.H - 36;
      ctx.fillStyle = '#e53935';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(x, y, w, 26, 13);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(warn, this.W / 2, y + 13);
      return;
    }
    const text = this.placing
      ? '◀ ▶ で置き場所を動かして「ここに置く」'
      : this.drag && this.drag.mode === 'shot'
      ? '下へ引いて強さ → 上へはじいて打つ（止めて離すとやめる）'
      : game.sparkTarget
        ? `左右ドラッグで向き／球から下へ引いて上へはじき、${game.ballName(game.sparkTarget)}を飛ばす`
        : '左右ドラッグで向き／球から下へ引いて、上へはじいて打つ';
    // 13px（読みやすさの目安）。画面の幅に入らないときだけ小さくする
    let size = 13;
    ctx.font = `700 ${size}px ${GB.Renderer.FONT}`;
    while (size > 10 && ctx.measureText(text).width + 20 > this.W - 12) ctx.font = `700 ${--size}px ${GB.Renderer.FONT}`;
    const w = ctx.measureText(text).width + 20;
    const x = this.W / 2 - w / 2, y = this.H - 34;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, 24, 12);
    ctx.fill();
    ctx.fillStyle = '#3c4a40';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, this.W / 2, y + 12);
  }
};

// リゾートの背景：外野の線から砂浜の波打ち際までの幅 (m)。その外は海。上からの地図（renderer.js）も同じ値を使う
GB.BehindView.BEACH = 7;

// 球ごとの人（打順 1〜6 の順）。ポロシャツの色はチームの色
//   cut：short 短髪 / ponytail ポニーテール / thin 薄い（年配の男性）/ curly 巻き毛 / bob ボブ
GB.BehindView.PEOPLE = [
  { cut: 'short',    hair: '#2b2420', skin: '#f2cba8', skinDark: '#dcae8a', pants: '#3d4a63', pantsDark: '#2f3a50', glasses: false }, // 1 若い男性
  { cut: 'ponytail', hair: '#6b4428', skin: '#f6d3b5', skinDark: '#e0b794', pants: '#6b7280', pantsDark: '#565d69', glasses: false }, // 2 若い女性
  { cut: 'short',    hair: '#3a2a20', skin: '#eec3a0', skinDark: '#d6a985', pants: '#b8a88a', pantsDark: '#9e8f73', glasses: true },  // 3 若い男性（眼鏡）
  { cut: 'ponytail', hair: '#1f1a17', skin: '#f3cdb0', skinDark: '#dbb08f', pants: '#34405e', pantsDark: '#283350', glasses: false }, // 4 若い女性（黒髪）
  { cut: 'short',    hair: '#7a5230', skin: '#e2b48e', skinDark: '#c99a75', pants: '#2b2b2b', pantsDark: '#1e1e1e', glasses: false }, // 5 若い男性（茶髪）
  { cut: 'bob',      hair: '#1f1a17', skin: '#f4cfb0', skinDark: '#ddb38f', pants: '#4a5a4a', pantsDark: '#3a483a', glasses: true },  // 6 女性（ボブ・眼鏡）
];
