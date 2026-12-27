// 通信対戦：Firebase（Realtime Database と匿名ログイン）を、ライブラリなしで REST と Server-Sent Events で使う。
// 描画・入力には依存しない。データは /gateball/rooms/{部屋番号} に置く。
//
// 部屋のデータ
//   { v, host: 作った人の uid, guest: 入った人の uid, size: 1チームの球の数, createdAt: サーバーの時刻,
//     moves: { m0000: 打ち方, m0001: … }, hb: { host: 時刻, guest: 時刻 }, left: 抜けた側（'host'|'guest'）}
// 打ち方（打った側が送る。止まったら after に全部の球の状態を足す）
//   { k: 's'（自球を打つ）| 'k'（スパーク）, b: 打った球の番号, t: スパークで飛ばす球の番号,
//     x, y: 打った瞬間の飛ぶ球の位置, vx, vy: 飛ぶ球の速さ, after: GB.Net.pack の形 }
window.GB = window.GB || {};

GB.Net = class {
  constructor(cfg = GB.Net.CONFIG) {
    this.cfg = cfg;
    this.token = null;   // 匿名ログインの ID トークン（1時間で切れるので取り直す）
    this.refreshToken = null;
    this.exp = 0;
    this.uid = null;
    this.es = null;      // 受信（EventSource）
    this.room = null;    // 受け取った部屋のデータの写し
    this.code = null;
  }

  // ===== 匿名ログイン =====

  setAuth(idToken, refreshToken, uid, expiresIn) {
    this.token = idToken;
    this.refreshToken = refreshToken;
    this.uid = uid;
    this.exp = Date.now() + (Number(expiresIn) || 3600) * 1000;
    try { localStorage.setItem(GB.Net.AUTH_KEY, JSON.stringify({ refreshToken })); } catch { /* 保存できない端末 */ }
  }

  async signIn() {
    // 前に使った ID があれば続けて使う（部屋に戻れるように）
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(GB.Net.AUTH_KEY) || 'null'); } catch { /* 壊れていたら作り直す */ }
    if (saved && saved.refreshToken) {
      try { await this.refresh(saved.refreshToken); return; } catch { /* 取り直せなければ新しく */ }
    }
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${this.cfg.apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnSecureToken: true }),
    });
    const d = await r.json();
    if (!r.ok) throw GB.Net.error('signin', r.status, d);
    this.setAuth(d.idToken, d.refreshToken, d.localId, d.expiresIn);
  }

  async refresh(refreshToken) {
    const r = await fetch(`https://securetoken.googleapis.com/v1/token?key=${this.cfg.apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(refreshToken)}`,
    });
    const d = await r.json();
    if (!r.ok) throw GB.Net.error('refresh', r.status, d);
    this.setAuth(d.id_token, d.refresh_token, d.user_id, d.expires_in);
  }

  /** 使える ID トークン（切れそうなら取り直す） */
  async ensureToken() {
    if (!this.token) await this.signIn();
    else if (Date.now() > this.exp - 120000) await this.refresh(this.refreshToken);
    return this.token;
  }

  // ===== データベース =====

  url(path, token, query = '') {
    return `${this.cfg.databaseURL}/gateball/${path}.json?auth=${encodeURIComponent(token)}${query}`;
  }

  async req(method, path, body, query) {
    const t = await this.ensureToken();
    const r = await fetch(this.url(path, t, query), {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const d = await r.json().catch(() => null);
    if (!r.ok) throw GB.Net.error(method, r.status, d);
    return d;
  }

  static error(what, status, d) {
    const e = new Error(`${what} ${status}${d && d.error ? `: ${d.error.message || d.error}` : ''}`);
    e.status = status;
    return e;
  }

  // ===== 部屋 =====

  /** 6桁の部屋番号を作って部屋を作る。ついでに古い部屋を片付ける */
  async createRoom(size) {
    await this.ensureToken();
    this.cleanupOld(); // 待たない
    for (let i = 0; i < 8; i++) {
      const code = String(Math.floor(Math.random() * 1000000)).padStart(6, '0');
      try {
        // 他の人の部屋があれば、ルールで断られる（作れるのは無い部屋か自分の部屋だけ）
        await this.req('PUT', `rooms/${code}`, { v: 1, host: this.uid, size, createdAt: { '.sv': 'timestamp' } });
        this.code = code;
        return code;
      } catch (e) {
        if (e.status !== 401 && e.status !== 403) throw e;
      }
    }
    throw new Error('部屋番号が作れませんでした');
  }

  /** 部屋番号で入る。答え：部屋のデータ。無い・満員なら理由つきのエラー */
  async joinRoom(code) {
    await this.ensureToken();
    const room = await this.req('GET', `rooms/${code}`);
    if (!room || !room.host) throw Object.assign(new Error('その番号の部屋はありません'), { reason: 'none' });
    if (room.host === this.uid) throw Object.assign(new Error('自分で作った部屋です'), { reason: 'self' });
    if (room.guest && room.guest !== this.uid) throw Object.assign(new Error('その部屋はもう2人そろっています'), { reason: 'full' });
    await this.req('PUT', `rooms/${code}/guest`, this.uid);
    this.code = code;
    return { ...room, guest: this.uid };
  }

  /** 作ってから24時間以上たった部屋を消す（途中で放っておかれた部屋の片付け。ルールで、古い部屋は誰でも消せる） */
  async cleanupOld() {
    try {
      const old = await this.req('GET', 'rooms', undefined,
        `&orderBy=${encodeURIComponent('"createdAt"')}&endAt=${Date.now() - GB.Net.ROOM_TTL_MS}&limitToFirst=20`);
      await Promise.all(Object.keys(old || {}).map(code => this.req('DELETE', `rooms/${code}`).catch(() => {})));
    } catch { /* 片付けは失敗してもよい */ }
  }

  sendMove(seq, move) { return this.req('PUT', `rooms/${this.code}/moves/${GB.Net.moveKey(seq)}`, move); }
  sendAfter(seq, after) { return this.req('PUT', `rooms/${this.code}/moves/${GB.Net.moveKey(seq)}/after`, after); }
  heartbeat(role) { return this.req('PUT', `rooms/${this.code}/hb/${role}`, { '.sv': 'timestamp' }).catch(() => {}); }
  leave(role) { return this.code ? this.req('PUT', `rooms/${this.code}/left`, role).catch(() => {}) : Promise.resolve(); }
  removeRoom(code = this.code) { return code ? this.req('DELETE', `rooms/${code}`).catch(() => {}) : Promise.resolve(); }

  static moveKey(seq) { return `m${String(seq).padStart(4, '0')}`; }

  // ===== 受信 =====

  /**
   * 部屋のデータを受け取り続ける。変わるたびに onChange(部屋の写し) を呼ぶ（部屋が消えたら null）。
   * ID トークンが切れたら取り直してつなぎ直す
   */
  async listen(code, onChange) {
    this.stop();
    this.code = code;
    this.onChange = onChange;
    const open = async () => {
      const t = await this.ensureToken();
      if (this.code !== code || this.onChange !== onChange) return; // つなぐ前にやめた
      const es = new EventSource(this.url(`rooms/${code}`, t));
      this.es = es;
      const apply = (e, merge) => {
        let msg;
        try { msg = JSON.parse(e.data); } catch { return; }
        if (!msg) return;
        this.room = GB.Net.setAt(this.room, msg.path, msg.data, merge);
        onChange(this.room);
      };
      es.addEventListener('put', e => apply(e, false));
      es.addEventListener('patch', e => apply(e, true));
      // トークンが切れた・ルールで断られた：取り直してつなぎ直す
      const reopen = () => { es.close(); if (this.es === es) { this.es = null; setTimeout(open, 500); } };
      es.addEventListener('auth_revoked', reopen);
      es.addEventListener('cancel', reopen);
      // ふつうの切断は EventSource が自分でつなぎ直す（トークンが古ければ auth_revoked が来る）
    };
    await open();
  }

  stop() {
    if (this.es) this.es.close();
    this.es = null;
    this.onChange = null;
    this.room = null;
  }

  /** obj の path（'/a/b'）の所を data にする。merge なら data の子だけ書き換える。data が null なら消す */
  static setAt(obj, path, data, merge) {
    const keys = path.split('/').filter(Boolean);
    if (!keys.length) {
      if (merge) return { ...(obj || {}), ...data };
      return data;
    }
    const root = obj && typeof obj === 'object' ? { ...obj } : {};
    let node = root;
    for (let i = 0; i < keys.length - 1; i++) {
      const k = keys[i];
      node[k] = node[k] && typeof node[k] === 'object' ? { ...node[k] } : {};
      node = node[k];
    }
    const last = keys[keys.length - 1];
    if (merge) node[last] = { ...(node[last] && typeof node[last] === 'object' ? node[last] : {}), ...data };
    else if (data === null) delete node[last];
    else node[last] = data;
    return root;
  }

  // ===== 試合の状態 =====

  /** 止まった後の試合の状態（相手の画面を合わせるため）。GB.Cpu.pack に勝敗と得点の文を足す */
  static pack(game) {
    return { ...GB.Cpu.pack(game), winner: game.winner || null, byTime: !!game.byTime };
  }

  /**
   * 送られてきた状態に、こちらの試合を合わせる（転がした結果は端末でわずかに違うことがあるため）。
   * 答え：番や勝敗が変わったか
   */
  static applyState(game, d) {
    const keys = GB.Cpu.LOAD_KEYS;
    if (!d || !Array.isArray(d.balls) || d.balls.length !== game.balls.length) return false;
    const prevBall = game.currentBall;
    const prevWinner = game.winner;
    game.balls.forEach((b, i) => {
      const s = d.balls[i];
      for (const k of keys) b[k] = s[k] ?? null; // Firebase は null の項目を残さないので、無ければ null
      b.prevX = b.x;
      b.prevY = b.y;
      b.stop();
    });
    const at = arr => (arr || []).map(i => game.balls[i]).filter(Boolean);
    game.currentBall = game.balls[d.current] || game.currentBall;
    game.phase = d.phase;
    game.touched = at(d.touched);
    game.sparkQueue = at(d.sparkQueue);
    game.sparked = at(d.sparked);
    game.entering = !!d.entering;
    game.reentering = !!d.reentering;
    game.scores = { ...d.scores };
    game.continueReason = d.continueReason ?? null;
    game.bonus = d.bonus || 0;
    game.snapshot = null;
    let changed = false;
    if (d.winner && !prevWinner) {
      game.winner = d.winner;
      game.byTime = !!d.byTime;
      game.endedAt = performance.now();
      game.emit('win', { team: d.winner, byTime: !!d.byTime });
      changed = true;
    } else if (!d.winner && prevWinner) {
      game.winner = null;
      changed = true;
    }
    if (game.currentBall !== prevBall && !game.winner) {
      game.emit('turn', { ball: game.currentBall });
      changed = true;
    }
    game.emit('change');
    return changed;
  }

  /** こちらの状態が送られてきた状態とほぼ同じか（ずれを直す必要があるか） */
  static same(game, d) {
    const mine = GB.Net.pack(game);
    if (mine.current !== d.current || mine.phase !== d.phase || (mine.winner || null) !== (d.winner || null)) return false;
    if (mine.scores.red !== d.scores.red || mine.scores.white !== d.scores.white) return false;
    return mine.balls.every((b, i) => {
      const s = d.balls[i];
      return Math.abs(b.x - s.x) < 1e-6 && Math.abs(b.y - s.y) < 1e-6 && b.nextGate === s.nextGate
        && b.finished === s.finished && b.out === s.out && b.inPlay === s.inPlay;
    });
  }
};

// Firebase の設定（ページに入れて公開する値。守りはデータベースのルールで行う）
GB.Net.CONFIG = {
  apiKey: 'AIzaSyBAqCFb1BROCVR1ew-7Olfz4kyi_PXHa-s',
  authDomain: 'gateball.firebaseapp.com',
  databaseURL: 'https://gateball-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'gateball',
};
GB.Net.AUTH_KEY = 'gb.netAuth';
GB.Net.ROOM_TTL_MS = 24 * 60 * 60 * 1000; // この時間より古い部屋は片付ける
