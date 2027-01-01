// ゲーム状態とルール。描画・入力から独立させている。
window.GB = window.GB || {};

GB.Game = class {
  constructor() {
    this.listeners = {};
    this.teamSize = GB.Config.team.size; // 1チームの球の数
    this.timeLimit = 0; // 試合時間の上限（秒）。0 = なし。reset では変えない
    this.practice = false; // 練習：同じ球が打ち続ける。番は回らず（nextPracticeBall で移る）、勝ち負けもない。reset では変えない
    this.buildCourt();
    this.reset();
  }

  /** config のレイアウトからゲート（柱の位置を含む）とポールを作る */
  buildCourt() {
    const { width, postRadius } = GB.Config.gate;
    this.gates = GB.Config.layout.gates.map((g, i) => {
      const lx = -g.dir.y; // 通過方向に直交する向き
      const ly = g.dir.x;
      const h = width / 2 + postRadius; // 柱の中心（内幅が width になる位置）
      return {
        index: i,
        x: g.x, y: g.y,
        dir: g.dir,
        lat: { x: lx, y: ly },
        posts: [
          { x: g.x + lx * h, y: g.y + ly * h },
          { x: g.x - lx * h, y: g.y - ly * h },
        ],
      };
    });
    this.pole = { ...GB.Config.layout.pole };
  }

  /** 試合を始めからにする。teamSize：1チームの球の数（省くと今の数のまま）。quiet：番の始まりを知らせない（restore の準備用） */
  reset(teamSize, quiet = false) {
    const { min, max } = GB.Config.team;
    if (teamSize) this.teamSize = Math.min(max, Math.max(min, Math.round(teamSize)));
    const s = GB.Config.start;
    // 公式ルールと同じく、奇数が赤・偶数が白。この並び順が打つ順番
    this.balls = Array.from({ length: this.teamSize * 2 }, (_, i) => i + 1).map(n => {
      const red = n % 2 === 1;
      return new GB.Ball(s.x, s.y, {
        label: String(n),
        team: red ? 'red' : 'white',
        color: red ? '#e53935' : '#f5f5f5',
        textColor: red ? '#fff' : '#d62f35', // 白い球の番号は赤い字（白地で見やすく）
        inPlay: false, // 最初は全球コートの外
      });
    });
    this.scores = { red: 0, white: 0 };
    this.winner = null; // 勝ったチーム（'red' | 'white'）。決まるまで null
    this.startedAt = null; // 1打目を打った時刻（ms）。経過時間はここから数える
    this.endedAt = null;   // 勝敗が決まった時刻（ms）。経過時間はここで止まる
    this.finalTurn = false; // 時間切れのあと、後攻まで打つための最後の番か
    this.byTime = false;    // 時間切れで点数の勝負になったか
    this.aim = null; // { x, y } 引っ張り中のポインタ位置（ワールド座標）
    this.turnNote = ''; // 前の番がどう終わったか（表示用）
    this.outNote = '';  // 直前に止まったとき上がった球・アウトボールになった球（表示用）
    this.justFinished = []; // 前に止まってから上がった球
    this.startTurn(this.balls[0], quiet);
  }

  /** b の番を始める。コートの外の球はスタートエリアに置く。quiet なら 'turn' を出さない */
  startTurn(b, quiet = false) {
    this.currentBall = b;
    this.phase = 'shot';  // 'shot' 通常打撃 / 'spark' スパーク打撃 / 'continue' 継続打撃
    this.touched = [];    // この1打で自球が直接当たったボール（当たった順）
    this.sparkQueue = []; // これからスパークする相手球（当たった順）
    this.sparked = [];    // この番ですでにスパークした球（もう一度自球が当たったら反則）
    this.retouchFoul = false; // この1打で、スパーク済みの球に自球が当たった（反則）
    this.gatePassed = false; // この1打でゲートを通過したか
    this.bonus = 0;          // 取っておいた継続打撃の数（ゲート通過＋タッチのとき、ゲートの分を後で打つ。ユーザー決定）
    this.entering = !b.inPlay; // スタートエリアからの最初の1打か
    this.reentering = b.inPlay && b.out; // アウトボールの打ち入れの1打か（タッチは無効）
    this.reenterFoul = false; // 打ち入れの1打で他の球に当たった（反則）
    this.snapshot = null;     // 打ち入れの1打の前の状態（反則のとき元に戻す）
    if (this.entering) this.placeAtStart(b);
    if (this.reentering) this.placeAtExit(b);
    if (!quiet) this.emit('turn', { ball: b });
    this.emit('change');
  }

  /** スタートエリアの空いている場所に球を置く（中央から左右に探す） */
  placeAtStart(b) {
    const { x1, x2 } = GB.Config.startArea;
    const s = GB.Config.start;
    const gap = b.radius * 2 + 0.01;
    for (let i = 0; i < 40; i++) {
      const off = Math.ceil(i / 2) * gap * (i % 2 ? 1 : -1); // 0, +, -, ++, -- …
      const x = s.x + off;
      if (x < x1 || x > x2) continue;
      const free = this.balls.every(o => o === b || !o.active || Math.hypot(o.x - x, o.y - s.y) > gap);
      if (free) { b.x = b.prevX = x; b.y = b.prevY = s.y; break; }
    }
    b.stop();
    b.inPlay = true;
    b.gateEntry = null;
    b.reverseEntry = null;
  }

  /** スタートエリアからの1打の前に、球を左右に動かす（スタートエリアの中だけ） */
  slideStart(dx) {
    if (!this.entering || !this.canShoot()) return;
    const b = this.currentBall;
    const { x1, x2 } = GB.Config.startArea;
    b.x = b.prevX = Math.min(Math.max(b.x + dx, x1 + b.radius), x2 - b.radius);
    this.emit('change');
  }

  /**
   * (x, y) に半径 r の球を置いたとき、ほかの球（アウトボールも含む）・ゲートの柱・ゴールポールと重ならないか。
   * ignore に入れた球は調べない
   */
  isFreeSpot(x, y, r, ignore = []) {
    const gap = 0.001;
    for (const o of this.balls) {
      if (ignore.includes(o) || !o.inPlay || o.finished) continue;
      if (Math.hypot(o.x - x, o.y - y) < r + o.radius + gap) return false;
    }
    const pr = GB.Config.gate.postRadius;
    for (const g of this.gates) {
      for (const p of g.posts) {
        if (Math.hypot(p.x - x, p.y - y) < r + pr + gap) return false;
      }
    }
    return Math.hypot(this.pole.x - x, this.pole.y - y) >= r + GB.Config.pole.radius + gap;
  }

  /**
   * アウトボールを、ラインを越えた地点から外側へ reentryBack（10cm）下がった所に置く（ユーザー決定）。
   * ほかの球などと重なる場合は、ラインに沿って左右に少しずつずらす
   */
  placeAtExit(b) {
    const { width, height, lineWidth, reentryBack } = GB.Config.court;
    const d = Math.max(reentryBack ?? 0.1, b.radius + lineWidth + 0.01); // ラインの内側の縁から球の中心まで（必ずラインの外になるように）
    let x = b.exitX, y = b.exitY;
    let along; // ずらす向き（ラインに沿う向き）
    if (y >= height) { y = height + d; along = { x: 1, y: 0 }; }    // 第4ライン（下辺）から出た
    else if (y <= 0) { y = -d; along = { x: 1, y: 0 }; }            // 第2ライン（上辺）
    else if (x >= width) { x = width + d; along = { x: 0, y: 1 }; } // 第1ライン（右辺）
    else { x = -d; along = { x: 0, y: 1 }; }                        // 第3ライン（左辺）
    const step = b.radius * 2 + 0.01;
    let px = x, py = y;
    for (let i = 0; i < 60; i++) {
      const off = Math.ceil(i / 2) * step * (i % 2 ? 1 : -1); // 0, +, -, ++, -- …
      const cx = x + along.x * off;
      const cy = y + along.y * off;
      if (this.isFreeSpot(cx, cy, b.radius, [b])) { px = cx; py = cy; break; }
    }
    b.x = b.prevX = px;
    b.y = b.prevY = py;
    b.stop();
    b.out = false;
    b.gateEntry = null;
    b.reverseEntry = null;
  }

  /** 試合時間の残り（秒）。上限なしなら null。1打目の前は上限のまま */
  timeLeft() {
    if (!this.timeLimit) return null;
    return Math.max(0, this.timeLimit - (this.elapsedSec() ?? 0));
  }

  /**
   * 番を終えて、次の（上がっていない）球の番にする。
   * 時間の上限があるとき：番の終わりで時間切れなら、後攻（白）の番が終わったところで点数の勝負。
   * 先攻（赤）の番で時間切れなら、次の番まで打ってから終える（必ず後攻まで）
   */
  endTurn() {
    if (this.practice) { // 練習は同じ球のまま。上がった球だけ、コートに出ている遊び方（自由に打つ）なら次の球へ
      const me = this.currentBall;
      this.startTurn((me.finished && this.teamSize > 1 && this.nextUnfinished()) || me);
      return;
    }
    if (this.timeLimit && this.startedAt !== null && !this.winner) {
      if (this.finalTurn || (this.timeLeft() <= 0 && this.currentBall.team === 'white')) { this.finishByTime(); return; }
      if (this.timeLeft() <= 0) { this.finalTurn = true; this.emit('timeup', {}); }
    }
    // null にはならない（どちらかのチームの球が全部上がった時点で試合終了になるため）
    const next = this.nextUnfinished();
    if (next) this.startTurn(next);
  }

  /** 打順で次の、上がっていない球（ほかになければ自分。全部上がっていれば null） */
  nextUnfinished() {
    const n = this.balls.length;
    const i = this.balls.indexOf(this.currentBall);
    for (let k = 1; k <= n; k++) {
      const next = this.balls[(i + k) % n];
      if (!next.finished) return next;
    }
    return null;
  }

  /** 練習（自由に打つ）：打順で次の球に移る。残っているスパーク・継続打撃は打たない。移れなければ false */
  nextPracticeBall() {
    const me = this.currentBall;
    const next = this.practice && this.isSettled && this.nextUnfinished();
    if (!next || next === me) return false;
    this.unplace();
    this.startTurn(next);
    return true;
  }

  /** スタートや打ち入れの場所に置いたまま打たずに番を終えるとき、置く前（コートの外・アウトボール）に戻す */
  unplace() {
    if (this.entering) this.currentBall.inPlay = false;
    if (this.reentering) this.currentBall.out = true;
  }

  /**
   * 練習の場面を作る：1チーム size 個（お題は1個＝赤1・白2）。spec.red / spec.white = { x, y, nextGate }（白を省くとコートに出さない）。
   * red を省くと赤1はスタートから打ち入れ
   */
  setupPractice(spec = {}, size = 1) {
    this.practice = true;
    this.timeLimit = 0;
    this.reset(size);
    const [red, white] = this.balls;
    const put = (b, p) => { Object.assign(b, { x: p.x, y: p.y, prevX: p.x, prevY: p.y, nextGate: p.nextGate || 0, inPlay: true, out: false, finished: false }); b.stop(); };
    if (spec.red) put(red, spec.red);
    if (spec.white) put(white, spec.white);
    if (spec.red || spec.white) this.startTurn(red); // 置き直したときだけ番を始め直す（スタートからの打ち入れは reset のまま）
  }

  /** 時間切れ：点数の多いチームの勝ち。同点なら引き分け（winner = 'draw'） */
  finishByTime() {
    const { red, white } = this.scores;
    this.winner = red > white ? 'red' : white > red ? 'white' : 'draw';
    this.byTime = true;
    this.endedAt = performance.now();
    this.emit('win', { team: this.winner, byTime: true });
    this.emit('change');
  }

  /** 時間の上限がある試合で、打たずに持ち時間（shotClock）がたったとき：この打撃は終わり（継続打撃・スパークも打たずに番を終える） */
  forfeitShot() {
    if (!this.canShoot()) return false;
    const me = this.currentBall;
    this.sparkQueue = [];
    this.touched = [];
    this.turnNote = `${this.ballName(me)}は${GB.Config.match.shotClock}秒たったので打撃終了。`;
    this.unplace(); // 戻さないと、次に止まったときアウトボールになってしまう
    this.emit('timeout', { ball: me });
    this.endTurn();
    this.emit('change');
    return true;
  }

  /** 結果の文字：「赤チームの勝ち」または「引き分け」 */
  resultText() {
    if (this.winner === 'draw') return '引き分け';
    return this.winner ? `${this.teamName(this.winner)}チームの勝ち` : '';
  }

  get isSettled() {
    return this.balls.every(b => !b.moving);
  }

  canShoot() {
    return !this.winner && this.isSettled && this.currentBall.active;
  }

  /** 表示用のチーム名 */
  teamName(team) {
    return team === 'white' ? '白' : '赤';
  }

  /** 次にスパークする相手球（スパーク打撃中でなければ null） */
  get sparkTarget() {
    return this.phase === 'spark' ? this.sparkQueue[0] || null : null;
  }

  /** 複数の球にタッチしたとき、次にスパークする球を選ぶ（公式ルール：順番は打者が選べる。ユーザー決定） */
  chooseSpark(ball) {
    if (this.phase !== 'spark' || !this.canShoot()) return false;
    const i = this.sparkQueue.indexOf(ball);
    if (i < 0) return false;
    this.sparkQueue.splice(i, 1);
    this.sparkQueue.unshift(ball);
    this.emit('change');
    return true;
  }

  /** 輪の目印を付けるボール（スパーク中は残りのスパーク対象、通常はタッチした球） */
  get markedBalls() {
    return this.phase === 'spark' ? this.sparkQueue : this.touched;
  }

  /**
   * スパーク時に相手球を置く位置（自球にくっつけ、打ち出す向きの側）。dx, dy は引っ張りベクトル。
   * ほかの球・柱・ポールと重なる場合は、自球の周りを少しずつ回して空いている所に置く（最大80°まで）
   */
  sparkPlacement(dx, dy) {
    const me = this.currentBall;
    const target = this.sparkTarget;
    const len = Math.hypot(dx, dy);
    if (!target || len < 1e-9) return null;
    const d = me.radius + target.radius + 0.001; // わずかに離して重なりを防ぐ
    const base = Math.atan2(-dy, -dx); // 打ち出す向き
    const stepDeg = 5;
    // まずコートの中（ラインに掛かっていればよい）で探し、なければコートの外も許して探す
    for (const insideOnly of [true, false]) {
      for (let i = 0; i <= 32; i++) {
        const deg = Math.ceil(i / 2) * stepDeg * (i % 2 ? 1 : -1); // 0, +5, -5, +10, -10 … ±80
        const a = base + (deg * Math.PI) / 180;
        const x = me.x + Math.cos(a) * d;
        const y = me.y + Math.sin(a) * d;
        if (insideOnly && this.isOutside(target, x, y)) continue;
        if (this.isFreeSpot(x, y, target.radius, [me, target])) return { x, y };
      }
    }
    // どこも空いていなければ、打ち出す向きの側にそのまま置く
    return { x: me.x + Math.cos(base) * d, y: me.y + Math.sin(base) * d };
  }

  /** スパーク打撃：相手球を自球にくっつけて置き、相手球だけを飛ばす（自球は動かない） */
  spark(dx, dy) {
    if (!this.canShoot() || !this.sparkTarget) return false;
    const len = Math.hypot(dx, dy);
    if (len < GB.Config.shot.minDrag) return false;
    const { maxDrag, maxSpeed } = GB.Config.shot;
    const speed = (Math.min(len, maxDrag) / maxDrag) * maxSpeed;

    const pos = this.sparkPlacement(dx, dy); // 先頭の相手球の置き位置（shift より前に計算）
    const target = this.sparkQueue.shift();
    this.sparked.push(target);
    const me = this.currentBall;
    target.x = target.prevX = pos.x;
    target.y = target.prevY = pos.y;
    target.out = false; // タッチ後にアウトボールになった球も、自球にくっつけてスパークできる（公式ルール）
    // 前のアウトで記録した「出た地点」は捨てる。コートの外に置くしかなかったときは、置いた所を出た地点にする
    target.exitX = target.exitY = null;
    target.gateEntry = null; // 手で置き直したので、ゲートに入っていたことも取り消し
    target.reverseEntry = null;
    if (this.isOutside(target)) {
      const { width, height } = GB.Config.court;
      target.exitX = Math.min(Math.max(target.x, 0), width);
      target.exitY = Math.min(Math.max(target.y, 0), height);
    }
    target.vx = (-dx / len) * speed;
    target.vy = (-dy / len) * speed;
    this.emit('spark', { ball: me, target, power: speed / GB.Config.shot.maxSpeed });
    this.emit('change');
    return true;
  }

  /** dx, dy: 引っ張りベクトル（ボール→ポインタ）。逆方向に打ち出す */
  shoot(dx, dy) {
    if (!this.canShoot() || this.phase === 'spark') return false;
    const { maxDrag, maxSpeed } = GB.Config.shot;
    const len = Math.hypot(dx, dy);
    if (len < GB.Config.shot.minDrag) return false;

    const power = Math.min(len, maxDrag) / maxDrag; // 0〜1
    const speed = power * maxSpeed;
    // 反則で元に戻すことがある1打（打ち入れ・スパークした後の継続打撃）は、打つ前の状態を残す
    if (this.entering || this.reentering || this.sparked.length > 0) this.saveSnapshot();
    this.retouchFoul = false;
    if (this.startedAt === null) this.startedAt = performance.now();
    this.currentBall.vx = (-dx / len) * speed;
    this.currentBall.vy = (-dy / len) * speed;
    this.touched = [];
    this.gatePassed = false;
    this.phase = 'shot'; // 継続打撃も、打った後は通常の打撃と同じ扱い
    this.emit('shot', { ball: this.currentBall, power });
    this.emit('change');
    return true;
  }

  /** 全球の位置と状態・得点・勝敗を保存する（打ち入れの反則で元に戻すため） */
  saveSnapshot() {
    const keys = ['x', 'y', 'nextGate', 'gateEntry', 'reverseEntry', 'finished', 'inPlay', 'out', 'exitX', 'exitY'];
    this.snapshot = {
      balls: this.balls.map(b => Object.fromEntries(keys.map(k => [k, b[k]]))),
      scores: { ...this.scores },
      winner: this.winner,
    };
  }

  /**
   * 「続きから」用：番の始まりの状態を、JSON にできる形で返す（番の途中の継続打撃・スパークは持たない）
   */
  serialize() {
    const keys = ['x', 'y', 'nextGate', 'gateEntry', 'reverseEntry', 'finished', 'inPlay', 'out', 'exitX', 'exitY'];
    return {
      v: 1,
      teamSize: this.teamSize,
      // スタートからの打ち入れの番は、球をスタートに置いた（inPlay = true）あとなので、まだ入っていない形で残す
      balls: this.balls.map(b => ({ ...Object.fromEntries(keys.map(k => [k, b[k]])), ...(b === this.currentBall && this.entering ? { inPlay: false } : {}) })),
      scores: { ...this.scores },
      current: this.balls.indexOf(this.currentBall),
      timeLimit: this.timeLimit,
      finalTurn: this.finalTurn,
      elapsedMs: this.startedAt === null ? null : performance.now() - this.startedAt,
    };
  }

  /** serialize で作った状態から、その球の番の始まりに戻す。形が合わなければ false */
  restore(d) {
    if (!d || d.v !== 1 || !Array.isArray(d.balls) || d.balls.length !== d.teamSize * 2) return false;
    this.reset(d.teamSize, true); // ここで知らせると、本当の番の前に「赤1の番！」が出てしまう
    if (this.balls.length !== d.balls.length || !this.balls[d.current]) return false;
    this.balls.forEach((b, i) => {
      Object.assign(b, d.balls[i]);
      b.prevX = b.x;
      b.prevY = b.y;
      b.stop();
    });
    this.scores = { ...d.scores };
    this.startedAt = d.elapsedMs === null ? null : performance.now() - d.elapsedMs;
    this.timeLimit = d.timeLimit || 0;
    this.practice = false;
    this.finalTurn = !!d.finalTurn;
    this.startTurn(this.balls[d.current]);
    return true;
  }

  /** saveSnapshot で保存した状態に戻す */
  restoreSnapshot() {
    const s = this.snapshot;
    this.balls.forEach((b, i) => {
      Object.assign(b, s.balls[i]);
      b.prevX = b.x;
      b.prevY = b.y;
      b.stop();
    });
    this.scores = { ...s.scores };
    this.winner = s.winner;
    this.snapshot = null;
  }

  update(dt) {
    const wasMoving = !this.isSettled;
    const hits = GB.Physics.step(this.balls, dt);
    // タッチは通常打撃（継続打撃を含む）で自球が当たったときだけ数える
    if (this.phase === 'shot') this.recordTouches(hits);
    // 球どうしがぶつかった（火花の演出用）。聞いている人がいるときだけ（CPU の読みの試合では作らない）
    if (hits.length && this.listeners.clack) {
      for (const { a, b } of hits) {
        const speed = Math.hypot(a.vx - b.vx, a.vy - b.vy);
        this.emit('clack', { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, speed });
      }
    }
    for (const b of this.balls) {
      if (!b.active) continue;
      // この刻みで動いていない球は、ライン・ゲート・柱の判定で何も変わらないので飛ばす（速さのため。
      // 止まった刻みの判定は済んでいて、柱にもめり込んでいない。当てられた球は位置か速さが変わるので判定する）
      if (!b.moving && b.x === b.prevX && b.y === b.prevY) continue;
      // コートの中からラインを完全に越えた瞬間に、その場で止める（アウトボール。ユーザー決定・公式と同じ）。
      // 外から入ってくる球（スタート・打ち入れ）は、入る前は対象外。アウトの印は止まったとき markOutBalls で付ける
      if (this.trackExit(b)) b.stop();
      // ゲート通過・上がりは、当てられた球・スパークされた球でも有効（公式ルール）。
      // ただしアウトボールの打ち入れの1打の自球は数えない
      const canScore = !(this.reentering && b === this.currentBall);
      if (canScore) this.checkGatePass(b);
      this.collideCourtObjects(b, canScore);
    }
    if (wasMoving && this.isSettled) {
      this.onSettled();
      this.emit('settled');
    }
  }

  /** 球がインサイドラインを完全に越えているか（白いラインに少しでも掛かっていればコートの中。ラインの幅は境目の外側） */
  isOutside(b, x = b.x, y = b.y) {
    const { width, height, lineWidth } = GB.Config.court;
    const m = b.radius + lineWidth;
    return x < -m || x > width + m || y < -m || y > height + m;
  }

  /** 球がコートの中だが、インサイドラインに掛かっている（セーフ）か */
  isOnLine(b) {
    if (this.isOutside(b)) return false;
    const { width, height } = GB.Config.court;
    const r = b.radius;
    return b.x < r || b.x > width - r || b.y < r || b.y > height - r;
  }

  /** コートの中から外へ出た瞬間に、出た地点（ライン上）を記録する。出た瞬間なら true */
  trackExit(b) {
    if (this.isOutside(b, b.prevX, b.prevY) || !this.isOutside(b)) return false;
    const { width, height } = GB.Config.court;
    b.exitX = Math.min(Math.max(b.x, 0), width);
    b.exitY = Math.min(Math.max(b.y, 0), height);
    return true;
  }

  /** (x, y) から一番近いライン上の点 */
  nearestLinePoint(x, y) {
    const { width, height } = GB.Config.court;
    const cx = Math.min(Math.max(x, 0), width), cy = Math.min(Math.max(y, 0), height);
    const c = [
      { d: cx, x: 0, y: cy },              // 第3ライン（左辺）
      { d: width - cx, x: width, y: cy },  // 第1ライン（右辺）
      { d: cy, x: cx, y: 0 },              // 第2ライン（上辺）
      { d: height - cy, x: cx, y: height },// 第4ライン（下辺）
    ];
    c.sort((a, b) => a.d - b.d);
    return { x: c[0].x, y: c[0].y };
  }

  /** 止まった時点でラインを完全に越えている球をアウトボールにする。アウトになった球を返す */
  markOutBalls() {
    const outs = this.balls.filter(b => b.active && this.isOutside(b));
    for (const b of outs) {
      b.out = true;
      b.stop();
      if (b.exitX === null) { // 念のため：出た地点が分からなければ一番近いライン上
        const { width, height } = GB.Config.court;
        b.exitX = Math.min(Math.max(b.x, 0), width);
        b.exitY = Math.min(Math.max(b.y, 0), height);
      }
    }
    const me = this.currentBall;
    for (const b of outs) {
      this.emit('out', { ball: b, willSpark: this.willSpark(b, outs.includes(me)) });
    }
    return outs;
  }

  /** アウトになった球 b を、このあと自球にくっつけてスパークするか（タッチ済み・スパーク待ちで、自球はアウトでない） */
  willSpark(b, meOut) {
    if (meOut || b === this.currentBall || this.reentering) return false;
    if (this.phase === 'shot') return this.touched.includes(b);
    if (this.phase === 'spark') return this.sparkQueue.includes(b);
    return false;
  }

  /** 全球が止まったときの段階の切り替え */
  onSettled() {
    const me = this.currentBall;
    const name = this.ballName(me);
    this.turnNote = '';
    if (this.reenterFoul) {
      // 打ち入れの1打で他の球に当たった：反則。全球を打つ前の状態に戻し、自球はアウトボールのまま番を終える
      this.restoreSnapshot();
      me.out = true;
      this.justFinished = [];
      this.touched = [];
      this.outNote = '';
      this.turnNote = `${name}は打ち入れで他の球に当たったので反則。アウトボールのままです。`;
      this.emit('foul', { ball: me, reason: 'reenter' });
      this.endTurn();
      return;
    }
    if (this.retouchFoul) {
      // スパーク済みの球に自球が当たった：反則。全球・得点を打つ前に戻し、自球はアウトボールで番終わり。
      // 次の番は、打つ前の位置から一番近いラインの外から打ち入れ（ユーザー決定）
      this.restoreSnapshot();
      const e = this.nearestLinePoint(me.x, me.y);
      me.exitX = e.x;
      me.exitY = e.y;
      this.placeAtExit(me); // 見て分かるようにラインの外へ出しておく
      me.out = true;
      this.justFinished = [];
      this.touched = [];
      this.sparkQueue = [];
      this.outNote = '';
      this.turnNote = `${name}はスパークした球にもう一度当たったので反則。アウトボールです。`;
      this.emit('foul', { ball: me, reason: 'retouch' });
      this.endTurn();
      return;
    }
    // スタートからの1打で第1ゲートを通れなかった球は、アウトボールではなくやり直し（下で処理）
    const entryFailed = this.phase === 'shot' && this.entering && me.nextGate === 0 && !me.finished;
    if (entryFailed) {
      // 第1ゲートを通れなかった球が動かした球は、打つ前の位置に戻す（得点も。公式ルール・ユーザー決定）
      if (this.snapshot) this.restoreSnapshot();
      this.justFinished = [];
      me.inPlay = false;
      me.stop();
    }
    const outs = this.markOutBalls();
    // 止まったときのお知らせ（上がった球・アウトボールになった球）
    const finishedNote = this.justFinished.map(b => `${this.ballName(b)}は上がり！`).join('');
    this.justFinished = [];
    const meOut = outs.includes(me);
    this.outNote = finishedNote + outs.map(b => this.willSpark(b, meOut)
      ? `${this.ballName(b)}はラインの外へ（タッチ済みなのでスパークできます）。`
      : `${this.ballName(b)}はアウトボール。`).join('');
    // 勝ち負けは全球が止まってから決める（打ち入れの反則で元に戻るときに、一瞬勝ちが出ないように）
    if (!this.winner && !this.practice) {
      for (const team of ['red', 'white']) {
        if (this.balls.filter(o => o.team === team).every(o => o.finished)) { this.winner = team; break; }
      }
    }
    // 上がった球（タッチ・スパークでの上がりも含む）は、この先スパークしない
    this.sparkQueue = this.sparkQueue.filter(b => !b.finished);
    if (this.winner) {
      // 試合終了：これ以上は打てない（相手の球を上がらせて決まる場合もある）
      this.endedAt = performance.now();
      this.emit('win', { team: this.winner });
      this.emit('change');
      return;
    }
    if (this.phase === 'spark' && (me.out || me.finished)) {
      // スパーク中に自球が押されてアウトボール・上がりになった：残りのスパークと継続打撃はなしで番終わり
      this.sparkQueue = [];
      this.touched = [];
      this.turnNote = me.out
        ? `${name}はスパーク中にアウトボールになったので番終わり。次の番で打ち入れます。`
        : `${name}はスパーク中に上がったので番終わり。`;
      this.endTurn();
      return;
    }
    if (this.phase === 'shot') {
      if (me.finished) {
        this.endTurn();
        return;
      }
      const wasEntering = this.entering;
      this.entering = false;
      if (wasEntering && me.nextGate === 0) {
        // 最初の1打で第1ゲートを通れなかった：コートの外に戻し、次の番でやり直し
        me.inPlay = false;
        me.stop();
        this.touched = [];
        this.turnNote = `${name}は第1ゲートを通れなかったので、次の番でやり直しです。`;
        this.emit('retry', { ball: me });
        this.endTurn();
        return;
      }
      this.reentering = false;
      if (me.out) {
        // 自球がアウトボール：タッチは無効、番は終わり（ゲート通過の点はそのまま）
        this.touched = [];
        this.turnNote = `${name}は次の番で、ラインを越えた所から打ち入れます。`;
        this.endTurn();
        return;
      }
      if (this.touched.length > 0) {
        // タッチした球があればスパーク打撃へ。ゲートも通過していたら、ゲートの分の継続打撃を1回取っておき、
        // スパーク後の継続打撃の後に打つ（合わせて2回。ユーザー決定）。
        // タッチした球が全部上がってしまった場合は、スパークなしで継続打撃
        if (this.gatePassed) this.bonus++;
        this.sparkQueue = this.touched.filter(b => !b.finished);
        this.phase = this.sparkQueue.length > 0 ? 'spark' : 'continue';
        this.continueReason = this.sparkQueue.length > 0 ? 'spark' : 'touch';
      } else if (this.gatePassed) {
        // ゲートを通過したら継続打撃1回
        this.phase = 'continue';
        this.continueReason = 'gate';
      } else if (this.bonus > 0) {
        // 取っておいた継続打撃（ゲート通過＋タッチのときのゲートの分）を打つ
        this.bonus--;
        this.phase = 'continue';
        this.continueReason = 'bonus';
      } else {
        this.endTurn();
        return;
      }
    } else if (this.phase === 'spark' && this.sparkQueue.length === 0) {
      // スパークが全部終わったら、自球の継続打撃1回
      this.phase = 'continue';
      this.touched = [];
    }
    this.emit('change');
  }

  /** 自球が直接当たったボールをタッチとして記録（同じボールは1打につき1回） */
  recordTouches(hits) {
    const me = this.currentBall;
    if (this.reentering) {
      // アウトボールの打ち入れの1打で自球が他の球に当たったら反則（タッチにもならない）
      if (hits.some(({ a, b }) => a === me || b === me)) this.reenterFoul = true;
      return;
    }
    for (const { a, b } of hits) {
      const other = a === me ? b : b === me ? a : null;
      if (!other || this.touched.includes(other)) continue;
      // この番ですでにスパークした球に自球が当たったら反則（ゲート通過の後でも同じ。ユーザー決定）
      if (this.sparked.includes(other)) { this.retouchFoul = true; continue; }
      // 第1ゲートを通る前の球が絡む当たり（当てた側・当てられた側のどちらか）はタッチにならない
      if (me.nextGate === 0 || other.nextGate === 0) continue;
      this.touched.push(other);
      this.emit('touch', { ball: me, target: other });
    }
  }

  /** 表示用のボール名（例：赤1、白2） */
  ballName(b) {
    return (b.team === 'white' ? '白' : '赤') + b.label;
  }

  /**
   * 次に通るべきゲートを正しい向きに「完全に」通過したか判定（公式ルール・ユーザー決定）。
   * 1) 球の中心が柱の間でゲートラインを正しい向きに越えたら「ゲートに入った」（b.gateEntry）
   * 2) 入った球の後ろの端（中心−半径）までラインを越えたら通過。ゲートの中で止まった球は未通過のまま、
   *    後の打撃（当てられた・スパークも含む）で抜ければ通過になる
   * 3) 前（入ってきた側）へ戻って中心がラインより手前になったら、入ったことは取り消し
   */
  checkGatePass(b) {
    const g = this.gates[b.nextGate];
    if (!g) return;
    const s0 = (b.prevX - g.x) * g.dir.x + (b.prevY - g.y) * g.dir.y;
    const s1 = (b.x - g.x) * g.dir.x + (b.y - g.y) * g.dir.y;

    if (b.gateEntry === b.nextGate && s1 < 0) b.gateEntry = null; // 前へ戻った
    // 逆から入った球（出口側から中心がラインを越えた）は、球全体が入口側へ出るまで、
    // 正しい向きに押し戻しても「入った」にしない（公式ルール・ユーザー決定）。出口側へ戻り切ったら取り消し
    if (b.reverseEntry === b.nextGate && Math.abs(s1) >= b.radius) b.reverseEntry = null;
    // ゲートラインを横切った地点が柱の間か
    const between = () => {
      const t = s0 / (s0 - s1);
      const cx = b.prevX + (b.x - b.prevX) * t;
      const cy = b.prevY + (b.y - b.prevY) * t;
      const off = (cx - g.x) * g.lat.x + (cy - g.y) * g.lat.y;
      return Math.abs(off) <= GB.Config.gate.width / 2;
    };
    if (s0 >= 0 && s1 < 0 && s1 > -b.radius && between()) {
      b.reverseEntry = b.nextGate;
      // 自分で打った自球が逆から入った：画面で知らせる（main.js が、ゲートを狙っていたときだけ出す）
      if (b === this.currentBall && this.phase === 'shot') this.emit('reverse', { ball: b, gateNumber: g.index + 1 });
    }
    if (s0 < 0 && s1 >= 0 && b.reverseEntry !== b.nextGate && between()) b.gateEntry = b.nextGate;
    if (b.gateEntry !== b.nextGate || s1 < b.radius) return;

    b.gateEntry = null;
    b.reverseEntry = null;
    b.nextGate++;
    // 継続打撃が付くのは、自分で打った自球が通過したときだけ（当てられた球・スパークされた球は点だけ）
    if (b === this.currentBall && this.phase === 'shot') this.gatePassed = true;
    this.scores[b.team] += GB.Config.score.gate;
    this.emit('gate', { ball: b, gateNumber: g.index + 1 });
    this.emit('change');
  }

  /** 柱・ゴールポールとの衝突、および上がり判定 */
  collideCourtObjects(b, canScore) {
    const { postRadius, restitution: gr, grip: gg } = GB.Config.gate;
    // ゲート・ポールから 1m 以上離れていれば当たりようがないので、計算を飛ばす（速さのため）
    const far = (x, y) => Math.abs(b.x - x) > 1 || Math.abs(b.y - y) > 1;
    for (const g of this.gates) {
      if (far(g.x, g.y)) continue;
      for (const p of g.posts) GB.Physics.collideStatic(b, p.x, p.y, postRadius, gr, gg);
    }

    const { radius, restitution: pr, grip: pg } = GB.Config.pole;
    if (far(this.pole.x, this.pole.y)) return;
    const hit = GB.Physics.collideStatic(b, this.pole.x, this.pole.y, radius, pr, pg);
    if (hit && canScore && b.nextGate >= this.gates.length) {
      b.finished = true;
      b.stop();
      this.justFinished.push(b);
      this.scores[b.team] += GB.Config.score.goal;
      // 同じチームの球が全部上がったら勝ち。決めるのは全球が止まってから（onSettled）
      this.emit('goal', { ball: b });
      this.emit('change');
    }
  }

  /** 経過時間（秒）。1打目の前は null */
  elapsedSec() {
    if (this.startedAt === null) return null;
    return ((this.endedAt ?? performance.now()) - this.startedAt) / 1000;
  }

  /** 表示用：ボールの次の目標 */
  nextTargetLabel(b) {
    if (b.finished) return '上がり';
    if (b.nextGate < this.gates.length) return `第${b.nextGate + 1}ゲート`;
    return 'ゴールポール';
  }

  // シンプルなイベント通知（UI層との疎結合用）
  on(name, fn) {
    (this.listeners[name] ||= []).push(fn);
  }

  emit(name, data) {
    (this.listeners[name] || []).forEach(fn => fn(data));
  }
};
