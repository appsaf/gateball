// 入力処理。Pointer Events でマウス・タッチ・ペンを共通に扱う。
//   ボール付近からドラッグ → 打つ / それ以外のドラッグ → 画面移動
//   2本指 → ピンチで拡大縮小＋移動 / マウスホイール → 拡大縮小
window.GB = window.GB || {};

GB.Input = class {
  constructor(canvas, renderer, game) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.game = game;
    this.pointers = new Map(); // pointerId → { x, y }（キャンバス内の画面座標）
    this.mode = null;          // 'shoot' | 'pan' | 'pinch' | null
    this.pinch = null;         // { dist, midX, midY }
    this.enabled = true;       // 後ろからの視点の間は false（画面移動をしない）
    this.allowShoot = false;   // 上からの画面で打てるか

    canvas.addEventListener('pointerdown', e => this.onDown(e));
    canvas.addEventListener('pointermove', e => this.onMove(e));
    canvas.addEventListener('pointerup', e => this.onUp(e));
    canvas.addEventListener('pointercancel', e => this.onCancel(e));
    canvas.addEventListener('wheel', e => this.onWheel(e), { passive: false });

    const fitBtn = document.getElementById('fitBtn');
    if (fitBtn) fitBtn.addEventListener('click', () => renderer.resetView());
  }

  toScreen(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  onDown(e) {
    if (!this.enabled) return;
    const p = this.toScreen(e);
    this.pointers.set(e.pointerId, p);
    try { this.canvas.setPointerCapture(e.pointerId); } catch (_) { /* キャプチャ不可でも操作は続行 */ }

    if (this.pointers.size >= 2) {
      // 2本目の指が来たら打つ・移動を中止してピンチへ
      this.game.aim = null;
      this.mode = 'pinch';
      this.pinch = this.pinchState();
      return;
    }

    // 打つのは後ろからの視点だけ（上からの画面は見るだけ）。allowShoot を true にすると上からも打てる
    if (this.allowShoot && this.game.canShoot()) {
      const b = this.game.currentBall;
      const bs = this.renderer.worldToScreen(b.x, b.y);
      if (Math.hypot(p.x - bs.x, p.y - bs.y) <= GB.Config.shot.grabRadiusPx) {
        this.mode = 'shoot';
        this.game.aim = this.renderer.screenToWorld(p.x, p.y);
        return;
      }
    }
    this.mode = 'pan';
  }

  onMove(e) {
    if (!this.pointers.has(e.pointerId)) return;
    const prev = this.pointers.get(e.pointerId);
    const p = this.toScreen(e);
    this.pointers.set(e.pointerId, p);

    if (this.mode === 'shoot') {
      this.game.aim = this.renderer.screenToWorld(p.x, p.y);
    } else if (this.mode === 'pan') {
      if (p.x !== prev.x || p.y !== prev.y) this.renderer.cancelFollow(); // 手動操作中は追従しない
      this.renderer.panBy(p.x - prev.x, p.y - prev.y);
    } else if (this.mode === 'pinch' && this.pointers.size >= 2) {
      this.renderer.cancelFollow();
      const now = this.pinchState();
      this.renderer.panBy(now.midX - this.pinch.midX, now.midY - this.pinch.midY);
      if (this.pinch.dist > 0) this.renderer.zoomAt(now.midX, now.midY, now.dist / this.pinch.dist);
      this.pinch = now;
    }
  }

  onUp(e) {
    if (!this.pointers.has(e.pointerId)) return;
    const p = this.toScreen(e);
    if (this.mode === 'shoot') this.shootFrom(p);
    this.release(e.pointerId);
  }

  onCancel(e) {
    if (this.mode === 'shoot') this.game.aim = null;
    this.release(e.pointerId);
  }

  release(pointerId) {
    this.pointers.delete(pointerId);
    if (this.pointers.size === 0) {
      this.mode = null;
      this.pinch = null;
    } else if (this.mode === 'pinch' && this.pointers.size === 1) {
      this.mode = 'pan'; // 指が1本残ったら移動を続ける
    }
  }

  /** 画面上の引っ張り(px)を game.shoot 用のワールドベクトルに変換して打つ */
  shootFrom(p) {
    const b = this.game.currentBall;
    const bs = this.renderer.worldToScreen(b.x, b.y);
    const dx = p.x - bs.x, dy = p.y - bs.y;
    const len = Math.hypot(dx, dy);
    this.game.aim = null;
    if (len < GB.Config.shot.topMinDragPx) return;
    const { maxDrag, maxDragPx } = GB.Config.shot;
    const worldLen = (Math.min(len, maxDragPx) / maxDragPx) * maxDrag;
    const wdx = (dx / len) * worldLen, wdy = (dy / len) * worldLen;
    // スパーク打撃中は相手球を飛ばし、それ以外は自球を打つ
    if (this.game.phase === 'spark') this.game.spark(wdx, wdy);
    else this.game.shoot(wdx, wdy);
  }

  pinchState() {
    const [a, b] = [...this.pointers.values()];
    return {
      dist: Math.hypot(a.x - b.x, a.y - b.y),
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
    };
  }

  onWheel(e) {
    e.preventDefault();
    if (!this.enabled) return;
    const p = this.toScreen(e);
    const factor = Math.exp(-e.deltaY * GB.Config.view.wheelSensitivity);
    this.renderer.cancelFollow();
    this.renderer.zoomAt(p.x, p.y, factor);
  }
};
