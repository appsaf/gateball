// 効果音・振動・BGM。効果音はファイルを使わず WebAudio で作る。
// スマホは最初のタップまで音を出せないので、unlock() をタップの中で呼んでから鳴らす。
// 設定（BGM・効果音・振動のあり／なし）は localStorage に覚える。
window.GB = window.GB || {};

GB.Sound = class Sound {
  constructor() {
    this.ctx = null;
    this.master = null;
    const load = (k, d) => { const v = localStorage.getItem('gb.' + k); return v === null ? d : v === 'on'; };
    this.opts = { muted: load('muted', false), se: load('se', true), bgm: load('bgm', true), vibe: load('vibe', true) };
    this.lastClack = 0;
    this.scene = 'title'; // どちらの曲を流すか：'title' タイトルとメニュー / 'game' 試合とれんしゅう
    this.tracks = {};     // 曲ごとの { el, gain, primed }。読み込めたものだけ入る
    this.bgmK = 1;
  }

  set(key, on) {
    this.opts[key] = on;
    localStorage.setItem('gb.' + key, on ? 'on' : 'off');
    if (this.onChange) this.onChange(key, on);
  }

  /** タップの中で呼ぶ：音の準備（2回目以降は何もしない） */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.6;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  get seOn() { return this.ctx && !this.opts.muted && this.opts.se; }

  /** 1つの音：type の波形で、f0 から f1 へ高さを変えながら dur 秒、vol の大きさで鳴らす */
  tone(f0, f1, dur, vol, type = 'sine', at = 0) {
    const c = this.ctx, t = c.currentTime + at;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** 短い雑音（打った瞬間の「コッ」という手ざわり） */
  noise(dur, vol, freq, at = 0) {
    const c = this.ctx, t = c.currentTime + at;
    const len = Math.ceil(c.sampleRate * dur);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
    const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    src.buffer = buf;
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = 1.2;
    g.gain.value = vol;
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
  }

  /**
   * 振動。pattern はブラウザ（Android）用の長さ（ミリ秒）。
   * iPhone はブラウザの振動が使えないので、アプリ版では app/ の Haptics に頼む（haptic は [メソッド名, 設定]）
   */
  vibrate(pattern, haptic) {
    if (this.opts.muted || !this.opts.vibe) return;
    const native = window.Capacitor?.Plugins?.Haptics;
    if (native) {
      native[haptic[0]](haptic[1]).catch(() => { /* 振動できない端末 */ });
      return;
    }
    if (!navigator.vibrate) return;
    try { navigator.vibrate(pattern); } catch (e) { /* 振動できない端末 */ }
  }

  /** スティックで打った音：ビリヤードの球どうしが当たる「カチッ」（ユーザー要望）。強いほど大きく、少し鋭く */
  hit(power = 0.5) {
    this.vibrate(Math.round(12 + power * 18), ['impact', { style: power < 0.35 ? 'LIGHT' : power < 0.7 ? 'MEDIUM' : 'HEAVY' }]);
    if (!this.seOn) return;
    const p = Math.max(0.1, Math.min(1, power));
    const c = this.ctx, src = c.createBufferSource(), g = c.createGain();
    const wave = GB.Sound.click(c.sampleRate, p);
    const buf = c.createBuffer(1, wave.length, c.sampleRate);
    buf.getChannelData(0).set(wave);
    src.buffer = buf;
    g.gain.value = 0.35 + 0.5 * p;
    src.connect(g).connect(this.master);
    src.start();
  }

  /** 固い球が当たる音の波形：すぐ消える高い響きをいくつか重ね、当たった瞬間のごく短い雑音を足す */
  static click(rate, p) {
    const out = new Float32Array(Math.ceil(rate * 0.1));
    // [高さ Hz, 消える速さ（秒）, 大きさ]
    const modes = [[1250, 0.007, 0.2], [2680, 0.009, 0.5], [4150, 0.006, 0.4], [6900, 0.0035, 0.15 + 0.25 * p]];
    for (let i = 0; i < out.length; i++) {
      const t = i / rate;
      let v = (Math.random() * 2 - 1) * 0.35 * Math.exp(-t / 0.0007);
      for (const [f, d, a] of modes) v += a * Math.sin(2 * Math.PI * f * t) * Math.exp(-t / d);
      out[i] = v * Math.min(1, t / 0.0002) * 0.8; // 立ち上がりは 0.2ms（プツッという雑音を防ぐ）
    }
    return out;
  }

  /** 球どうしの「カチン」：速いほど大きく。続けざまのときは間引く */
  clack(speed) {
    if (!this.seOn) return;
    const now = performance.now();
    if (now - this.lastClack < 40) return;
    this.lastClack = now;
    const v = Math.max(0.1, Math.min(1, speed / 3));
    this.tone(2200, 1900, 0.06, 0.3 * v, 'square');
    this.tone(1300, 1200, 0.09, 0.4 * v, 'triangle');
  }

  /** ゲート通過の「ピロン」 */
  gate() {
    if (!this.seOn) return;
    this.tone(880, 880, 0.14, 0.25, 'triangle');
    this.tone(1320, 1320, 0.25, 0.25, 'triangle', 0.09);
  }

  /** 上がりの短いファンファーレ */
  goal() {
    this.vibrate([30, 60, 30, 60, 80], ['notification', { type: 'SUCCESS' }]);
    if (!this.seOn) return;
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, f, i === 3 ? 0.5 : 0.16, 0.25, 'triangle', i * 0.11));
  }

  /** 勝ったときの少し長いファンファーレ */
  win() {
    this.vibrate([40, 80, 40, 80, 120], ['notification', { type: 'SUCCESS' }]);
    if (!this.seOn) return;
    const notes = [[523, 0], [523, 0.12], [523, 0.24], [659, 0.36], [784, 0.6], [659, 0.78], [784, 0.9]];
    notes.forEach(([f, at], i) => this.tone(f, f, i === notes.length - 1 ? 0.7 : 0.14, 0.25, 'triangle', at));
  }

  /** タッチ・スパークの「ポン」 */
  touch() {
    if (!this.seOn) return;
    this.tone(660, 990, 0.12, 0.22, 'sine');
  }

  /** 反則・アウトの「ブー」 */
  bad() {
    this.vibrate(60, ['notification', { type: 'ERROR' }]);
    if (!this.seOn) return;
    this.tone(220, 180, 0.28, 0.18, 'sawtooth');
  }

  // ===== BGM =====
  // 曲は <audio> で流す（全体を波形に戻すとスマホの記憶を使いすぎるため）。
  // 音量は WebAudio の音量でそろえる（iPhone は <audio> の volume を変えられない）。
  // 曲のファイルは、そのままでは再生できない形で置いてある（GB.Sound.mix）。読み込んだら戻して使う。

  /** 曲のファイルを読み込んで、鳴らせる形に戻す。開いたときに1回だけ呼ぶ */
  loadBgm() {
    for (const [name, B] of Object.entries(GB.Sound.BGM)) {
      const el = new Audio();
      if (!el.canPlayType(B.type)) continue; // 鳴らせない端末（古い iPhone と ogg など）は、その曲だけなし
      fetch(B.src).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(b => {
        const bytes = GB.Sound.mix(new Uint8Array(b), B.key);
        el.src = URL.createObjectURL(new Blob([bytes], { type: B.type }));
        el.preload = 'auto';
        el.loop = !B.loopEnd; // ループ位置のない曲は、終わったら頭から
        this.tracks[name] = { el, gain: null, primed: false };
        if (B.loopEnd) {
          const tick = () => { // ループ位置の少し手前で、ループの頭へ戻す
            if (!el.paused && el.currentTime >= B.loopEnd - 0.03) el.currentTime -= B.loopEnd - B.loopStart;
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
          el.addEventListener('ended', () => { el.currentTime = B.loopStart; el.play().catch(() => {}); });
        }
        this.updateBgm();
      }).catch(e => console.warn('BGM を読み込めませんでした:', e));
    }
  }

  /** 曲のファイルの形を変える／戻す（同じ計算を2回すると元に戻る）。曲だけを素材として取り出しにくくするため */
  static mix(bytes, key) {
    let x = key;
    for (let i = 0; i < bytes.length; i++) {
      if ((i & 3) === 0) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; }
      bytes[i] ^= x >>> ((i & 3) * 8);
    }
    return bytes;
  }

  /** 場面に合う曲に切り替える（main が毎フレーム呼ぶ。変わったときだけ動く） */
  setScene(scene) {
    if (scene === this.scene) return;
    this.scene = scene;
    this.updateBgm();
  }

  /** 今の場面の曲を流し、もう1つは止める。設定で消しているときは全部止める（タップのたびにも呼ぶ） */
  updateBgm() {
    const want = this.ctx && !this.opts.muted && this.opts.bgm && !document.hidden;
    for (const [name, t] of Object.entries(this.tracks)) {
      if (!want) { t.el.pause(); continue; }
      if (!t.gain) {
        t.gain = this.ctx.createGain();
        t.gain.gain.value = 0;
        this.ctx.createMediaElementSource(t.el).connect(t.gain).connect(this.master);
      }
      const on = name === this.scene;
      if (on !== t.on) { t.on = on; this.fadeBgm(name, 0.4); }
      if (on) {
        if (t.el.paused) t.el.play().then(() => { t.primed = true; }).catch(() => {});
      } else if (!t.primed) {
        // iPhone はタップの中で一度鳴らした曲しか後から流せないので、音量0で鳴らしてすぐ止めておく
        t.el.play().then(() => {
          t.primed = true;
          if (name !== this.scene) { t.el.pause(); t.el.currentTime = 0; }
        }).catch(() => {});
      } else if (!t.el.paused) {
        setTimeout(() => { if (name !== this.scene) t.el.pause(); }, 450); // 小さくなってから止める
      }
    }
  }

  fadeBgm(name, sec) {
    const t = this.tracks[name];
    if (!t || !t.gain) return;
    const g = t.gain.gain, now = this.ctx.currentTime;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(name === this.scene ? GB.Sound.BGM[name].volume * this.bgmK : 0, now + sec);
  }

  /** BGM の大きさ（0〜1 を基本の音量にかける）：結果画面では小さくするなど */
  bgmLevel(k, sec = 0.6) {
    this.bgmK = k;
    this.fadeBgm(this.scene, sec);
  }

  /** ボタンの「ポッ」 */
  tap() {
    if (!this.seOn) return;
    this.tone(1000, 700, 0.05, 0.15, 'sine');
  }
};

// BGM。どちらも、曲のファイルを素材として配ることはできない。
//   そのままでは再生できない形にして置く：node tools/pack-bgm.mjs <元の曲> <audio/〇〇.dat> <key>
//   ゲームの中（「？」の中とメニュー）に曲名・作者を出す
GB.Sound.BGM = {
  // glitch「ClearCubes」（OpenTracks・旧 DOVA-SYNDROME）。https://opentracks.com/bgm/detail/2650
  title: { src: 'audio/bgm-title.dat', type: 'audio/mpeg', key: 0x2c1be5a7, volume: 0.35 },
  // MusMus「そしてぼくらは駆け出した」（BGM-154 ループ版）。https://musmus.main.jp/info.html
  // ループ位置は曲のファイルの中の LOOPSTART=2209410 / LOOPEND=6443009（44100Hz のサンプル数）を秒にしたもの
  game: { src: 'audio/bgm-game.dat', type: 'audio/ogg; codecs="vorbis"', key: 0x51f0a96d, volume: 0.35, loopStart: 2209410 / 44100, loopEnd: 6443009 / 44100 },
};
