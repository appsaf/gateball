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

  vibrate(pattern) {
    if (this.opts.muted || !this.opts.vibe || !navigator.vibrate) return;
    try { navigator.vibrate(pattern); } catch (e) { /* 振動できない端末 */ }
  }

  /** スティックで打った「コン」：強いほど大きく、少し低く */
  hit(power = 0.5) {
    this.vibrate(Math.round(12 + power * 18));
    if (!this.seOn) return;
    const p = Math.max(0.15, Math.min(1, power));
    this.noise(0.05, 0.5 * p + 0.2, 1800);
    this.tone(520 - p * 120, 300, 0.12, 0.35 * p + 0.15, 'triangle');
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
    this.vibrate([30, 60, 30, 60, 80]);
    if (!this.seOn) return;
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, f, i === 3 ? 0.5 : 0.16, 0.25, 'triangle', i * 0.11));
  }

  /** 勝ったときの少し長いファンファーレ */
  win() {
    this.vibrate([40, 80, 40, 80, 120]);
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
    this.vibrate(60);
    if (!this.seOn) return;
    this.tone(220, 180, 0.28, 0.18, 'sawtooth');
  }

  /** ボタンの「ポッ」 */
  tap() {
    if (!this.seOn) return;
    this.tone(1000, 700, 0.05, 0.15, 'sine');
  }
};
