// エントリポイント。各モジュールを組み立ててゲームループを回す。
(() => {
  const canvas = document.getElementById('court');
  const shotsEl = document.getElementById('shots');
  const statusEl = document.getElementById('status');
  const scoreEl = document.getElementById('score');
  const targetEl = document.getElementById('target');

  const game = new GB.Game();
  // 遊び方：{ kind: 'pvp' } 1台で2人 / { kind: 'cpu', human: 'red'|'white', level: 0〜4 } CPU と対戦。
  // 決まるまで（開いた直後のメニュー）は null
  let match = null;
  /** その球は CPU が打つか（CPU と対戦で、人のチームでない球） */
  const isCpuBall = ball => !!match && match.kind === 'cpu' && ball.team !== match.human;
  // 通信対戦：{ kind: 'net', code: 部屋番号, role: 'host'|'guest', me: 'red'|'white', size }
  /** その球は通信相手が打つか（通信対戦で、自分のチームでない球） */
  const isRemoteBall = ball => !!match && match.kind === 'net' && ball.team !== match.me;
  const renderer = new GB.Renderer(canvas);
  renderer.allowRotate = true; // 縦長の画面では、上からの図を90°回して大きく描く（ミニマップは回さない。ユーザー決定）
  const behind = new GB.BehindView(renderer, game);
  const input = new GB.Input(canvas, renderer, game);

  // 画面の切り替え
  //   'play'：打つ画面（球の後ろから）。左上にミニマップ
  //   'map' ：上から見た大きな地図（見るだけ。拡大・移動できる）
  // 球が転がる間は rollPref で見せ方を選ぶ（'chase' 後ろから追いかける / 'top' 上から）
  const viewBtn = document.getElementById('viewBtn');
  const fitBtn = document.getElementById('fitBtn');
  const minimapEl = document.getElementById('minimap');
  const rollBtn = document.getElementById('rollBtn');
  const minimap = new GB.Renderer(minimapEl);
  minimap.compact = true; // 番号の札は次のゲートだけ・球の番号はなし
  let mode = 'play';
  let rollPref = 'chase';

  const setMode = m => {
    mode = m;
    viewBtn.textContent = mode === 'play' ? 'マップ' : '戻る';
    fitBtn.hidden = mode !== 'map';
    // 地図を開いている間は「メニュー」を隠す（スマホで HUD が2段にならない・押し間違いも防ぐ）
    document.getElementById('resetBtn').hidden = mode === 'map';
    // 「第1ゲート」も隠す（「全体表示」が増える分、点数が切れないように。点数を優先）
    document.getElementById('target').hidden = mode === 'map';
    if (mode === 'map') renderer.resetView();
    behind.cancel();
  };
  viewBtn.addEventListener('click', () => setMode(mode === 'play' ? 'map' : 'play'));
  minimapEl.addEventListener('click', () => setMode('map'));
  rollBtn.addEventListener('click', () => {
    rollPref = rollPref === 'chase' ? 'top' : 'chase';
    rollBtn.textContent = rollPref === 'chase' ? '上から見る' : '追いかける';
  });
  setMode('play');

  // スタートエリアからの1打の前：◀ ▶ で球を動かし、「ここに置く」で決める（押し続けると動き続ける）
  const placeBar = document.getElementById('placeBar');
  let placing = game.entering;
  game.on('turn', () => { placing = game.entering; });
  const holdToSlide = (btn, dx) => {
    let timer = null;
    const stop = () => { clearInterval(timer); timer = null; };
    btn.addEventListener('pointerdown', e => {
      e.preventDefault();
      game.slideStart(dx);
      stop();
      timer = setInterval(() => game.slideStart(dx), 60);
    });
    for (const t of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(t, stop);
  };
  const step = GB.Config.startArea.step;
  holdToSlide(document.getElementById('placeLeft'), -step);
  holdToSlide(document.getElementById('placeRight'), step);
  document.getElementById('placeOk').addEventListener('click', () => { placing = false; });

  // 狙いを選ぶカード：打てる状態になるたびに下から出る。ゲート／ボール／コーナーから選ぶ
  const aimPicker = document.getElementById('aimPicker');
  const aimTag = document.getElementById('aimTag');
  let pickerOpen = false;
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const distTo = p => Math.hypot(p.x - game.currentBall.x, p.y - game.currentBall.y);
  const meters = d => `${d.toFixed(1)}m`;
  const choose = aim => {
    behind.setAim(aim);
    closePicker();
  };

  // 狙いのアイコン：絵文字は端末ごとに絵が違うので、同じ絵柄の SVG にそろえる（太い縁・同じ色の組み合わせ）
  const svg = body => `<svg viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="#1d3a2a" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const ICONS = {
    gate: svg('<ellipse cx="16" cy="27" rx="11" ry="2.5" fill="#000" fill-opacity=".15" stroke="none"/><path d="M8 27V9h16v18" stroke="#fff" stroke-width="6"/><path d="M8 27V9h16v18" stroke="#ffd23f" stroke-width="3.2"/>'),
    pole: svg('<ellipse cx="12" cy="27.5" rx="7" ry="2" fill="#000" fill-opacity=".15" stroke="none"/><path d="M12 27V5"/><path d="M13 5l13 4.5L13 14z" fill="#e8484d"/>'),
    ball: svg('<circle cx="16" cy="16" r="10" fill="#e8484d"/><circle cx="12.5" cy="12.5" r="3" fill="#fff" fill-opacity=".7" stroke="none"/>'),
    corner: svg('<path d="M6 26V6h20" stroke="#fff" stroke-width="5"/><path d="M6 26V6h20" stroke="#2f9e5a" stroke-width="2.4"/><circle cx="11" cy="11" r="3.5" fill="#ffd23f"/>'),
    out: svg('<path d="M5 26h14" stroke="#fff" stroke-width="5"/><path d="M5 26h14" stroke="#2f9e5a"/><path d="M9 21L24 6M14 6h10v10" stroke="#e8484d" stroke-width="3"/>'),
    target: svg('<circle cx="16" cy="16" r="11" fill="#fff"/><circle cx="16" cy="16" r="6.5" fill="#e8484d"/><circle cx="16" cy="16" r="2" fill="#fff" stroke="none"/>'),
    lock: '<svg viewBox="0 0 16 16" aria-hidden="true" class="aim-lock"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
  };
  /** 大きな選択肢のカード（アイコン・名前・説明）。選べないときは説明の前に鍵の印 */
  const optionCard = (icon, title, sub, onClick, disabled = false) => {
    const btn = el('button', 'aim-option');
    btn.type = 'button';
    btn.disabled = disabled;
    const iconEl = el('span', 'aim-icon');
    iconEl.innerHTML = ICONS[icon];
    const subEl = el('span', 'aim-sub', sub.replace('・', '\n')); // 「第2ゲート・4.2m」→ 2行（CSS の pre-line）
    if (disabled) subEl.insertAdjacentHTML('afterbegin', ICONS.lock);
    btn.append(iconEl, el('span', 'aim-title', title), subEl);
    btn.addEventListener('click', onClick);
    return btn;
  };
  /** 小さい画面（ボール・コーナー）の見出しと戻るボタン */
  const subHeader = title => {
    const head = el('div', 'aim-head');
    const back = el('button', 'aim-back', '‹ 戻る');
    back.type = 'button';
    back.addEventListener('click', () => renderPicker('main'));
    head.append(back, el('span', 'aim-heading', title));
    return head;
  };

  const renderPicker = view => {
    const card = el('div', `aim-card view-${view}`);
    const b = game.currentBall;
    const balls = game.balls
      .filter(o => GB.BehindView.isAimableBall(game, o))
      .sort((p, q) => distTo(p) - distTo(q));
    if (view === 'order') {
      // 複数の球にタッチしたとき：どの球から飛ばすか（公式ルール：打者が選べる）
      card.append(el('div', 'aim-heading', 'どの球からスパークする？'));
      const list = el('div', 'aim-balls');
      for (const o of game.sparkQueue) {
        const btn = el('button', `aim-ball ${o.team}`);
        btn.type = 'button';
        const side = o.team === b.team ? '味方' : '相手';
        btn.append(el('span', 'num', o.label), el('span', 'aim-sub', `${game.ballName(o)}（${side}）`));
        btn.addEventListener('click', () => { game.chooseSpark(o); renderPicker('main'); });
        list.append(btn);
      }
      card.append(list);
    } else if (view === 'main') {
      const spark = game.sparkTarget;
      const many = spark && game.sparkQueue.length > 1;
      if (many) {
        // 飛ばす球を選び直せる
        const head = el('div', 'aim-head');
        const change = el('button', 'aim-back', '飛ばす球を変える');
        change.type = 'button';
        change.addEventListener('click', () => renderPicker('order'));
        head.append(el('span', 'aim-heading', `${game.ballName(spark)}をどこへ飛ばす？`), change);
        card.append(head);
      } else {
        card.append(el('div', 'aim-heading', spark ? `${game.ballName(spark)}をどこへ飛ばす？` : 'どこを狙う？'));
      }
      const gate = behind.targetOf(game, b);
      const gateLabel = game.nextTargetLabel(b);
      // ゲートの札の小さい字：ふつうは「第2ゲート・4.2m」、裏側・斜め・ゲートの中なら理由と寄せ方
      const gateSub = (tg, label) => tg.note
        ? `${tg.note}→${tg.around ? '正面へ' : '抜ける'}・${meters(distTo(tg))}`
        : `${label}・${meters(distTo(tg))}`;
      const row = el('div', 'aim-options');
      if (spark && spark.team === b.team) {
        // 味方の球のスパーク：その球の次のゲート（ポール）へ送るのを先頭に。自分のゲートの札は出さない
        const sendLabel = game.nextTargetLabel(spark);
        const pole = sendLabel.includes('ポール');
        row.classList.add('four');
        row.append(
          optionCard(pole ? 'pole' : 'gate', '送る', gateSub(behind.targetOf(game, spark, b), sendLabel),
            () => choose({ kind: 'send' })),
          optionCard('out', 'ラインの外へ', (o => `第${o.n}ライン・${meters(Math.max(o.dist, 0))}`)(GB.BehindView.nearestOut(b)),
            () => choose({ kind: 'out' })),
          optionCard('ball', 'ボール', balls.length ? '球に当てる' : '球がない', () => renderPicker('ball'), balls.length === 0),
          optionCard('corner', 'コーナー', '角へ寄せる', () => renderPicker('corner')),
        );
        card.append(row);
        aimPicker.replaceChildren(card);
        return;
      }
      if (spark) {
        // スパークのときだけ：いちばん近いラインの外へ出す
        const o = GB.BehindView.nearestOut(b);
        row.classList.add('four');
        row.append(optionCard('out', 'ラインの外へ', `第${o.n}ライン・${meters(Math.max(o.dist, 0))}`,
          () => choose({ kind: 'out' })));
      }
      row.append(
        optionCard(gateLabel.includes('ポール') ? 'pole' : 'gate', gateLabel.includes('ポール') ? 'ポール' : 'ゲート',
          gateSub(gate, gateLabel), () => choose(null)),
        // スタートからの1打は第1ゲートを通らないとやり直しなので、ボール・コーナーは選べない（理由は短く、1行に収める）
        optionCard('ball', 'ボール',
          game.entering ? '第1ゲート後' : balls.length ? '球に当てる' : '球がない',
          () => renderPicker('ball'), game.entering || balls.length === 0),
        optionCard('corner', 'コーナー', game.entering ? '第1ゲート後' : '角へ寄せる',
          () => renderPicker('corner'), game.entering),
      );
      card.append(row);
    } else if (view === 'ball') {
      card.append(subHeader('どの球を狙う？'));
      const list = el('div', 'aim-balls');
      for (const o of balls) {
        const btn = el('button', `aim-ball ${o.team}`);
        btn.type = 'button';
        btn.append(el('span', 'num', o.label), el('span', 'aim-sub', `${game.ballName(o)}・${meters(distTo(o))}`));
        btn.addEventListener('click', () => choose({ kind: 'ball', ball: o }));
        list.append(btn);
      }
      card.append(list);
    } else {
      card.append(subHeader('どのコーナー？'));
      // 小さなコート図：四隅にコーナーのボタン、今の球の位置に点
      const { width, height } = GB.Config.court;
      const court = el('div', 'aim-court');
      const dot = el('span', `aim-me ${b.team}`);
      dot.style.left = `${(Math.min(Math.max(b.x, 0), width) / width) * 100}%`;
      dot.style.top = `${(Math.min(Math.max(b.y, 0), height) / height) * 100}%`;
      court.append(dot);
      GB.BehindView.corners().forEach((c, i) => {
        const btn = el('button', `aim-corner c${i + 1}`);
        btn.type = 'button';
        btn.append(el('strong', '', `第${i + 1}`), el('span', '', meters(distTo(c))));
        btn.addEventListener('click', () => choose({ kind: 'corner', n: i + 1 }));
        court.append(btn);
      });
      card.append(court);
    }
    aimPicker.replaceChildren(card);
  };

  const openPicker = () => {
    pickerOpen = true;
    // 複数の球にタッチしていたら、まずどの球からスパークするかを選ぶ
    renderPicker(game.sparkTarget && game.sparkQueue.length > 1 ? 'order' : 'main');
    aimPicker.hidden = false;
    aimPicker.classList.remove('show');
    requestAnimationFrame(() => aimPicker.classList.add('show')); // 下からはずんで出る
  };
  function closePicker() {
    pickerOpen = false;
    aimPicker.hidden = true;
    aimPicker.classList.remove('show');
  }
  aimTag.addEventListener('click', () => { behind.needPick = true; });

  // 強さの段階（ちょっと／ふつう／つよい）。押すと一番強く引いたときの距離と視点が変わる
  const levelBar = document.getElementById('levelBar');
  const levelBtns = GB.Config.shot.levels.map((lv, i) => {
    const btn = el('button', 'level-btn');
    btn.type = 'button';
    const reach = lv.maxDist < 1 ? `${Math.round(lv.maxDist * 100)}cm` : `${lv.maxDist}m`;
    btn.append(el('span', 'level-name', lv.name), el('span', 'level-reach', `〜${reach}`));
    btn.addEventListener('click', () => { behind.level = i; });
    levelBar.append(btn);
    return btn;
  });

  /** 毎フレーム：カードを出すか・狙いの札を出すか */
  const updateAimUi = showBehind => {
    const want = showBehind && behind.wantsPicker(game);
    if (want && !pickerOpen) openPicker();
    if (!want && pickerOpen) closePicker();
    behind.picking = pickerOpen;
    const showTag = showBehind && !behind.cpu && !pickerOpen && !behind.placing && game.canShoot() && !behind.swing;
    aimTag.hidden = !showTag;
    levelBar.hidden = !showTag;
    levelBtns.forEach((btn, i) => btn.classList.toggle('on', i === behind.level));
    if (showTag) {
      const text = `${behind.aimPoint(game).label} ▾`;
      if (aimTag.dataset.text !== text) {
        aimTag.dataset.text = text;
        aimTag.innerHTML = `<span class="tag-icon">${ICONS.target}</span>`;
        aimTag.append(text);
      }
    }
  };

  /** ミニマップ：コート全体と、後ろからの視点で狙っている向き */
  const drawMinimap = () => {
    minimap.draw(game);
    if (!game.isSettled || !behind.cam) return;
    const b = game.currentBall, a = behind.cam.ang, L = 4;
    const ctx = minimap.ctx;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(minimap.wx(b.x), minimap.wy(b.y));
    ctx.lineTo(minimap.wx(b.x + Math.cos(a) * L), minimap.wy(b.y + Math.sin(a) * L));
    ctx.stroke();
    ctx.setLineDash([]);
  };

  // 打順の一覧：小さい得点計（球の番号と得点だけ）。押すと大きいスコアボードが開く
  const orderEl = document.getElementById('order');
  // 動きを付けるため、前に出したときの得点と番を覚えておく（点が増えた球の数字が跳ね、番になった球の丸がポンと出る）
  // 一覧は変わるたびに作り直すので、動いている途中なら、始まった時刻から続きを動かす（負の delay）
  const prevBallScore = new Map();
  const hopAt = new Map(); // 球 → 点が増えた時刻
  let prevCurrent = null;
  let arriveAt = 0;
  const HOP_MS = 500;
  const keepAnim = (node, cls, since, now) => {
    if (now - since >= HOP_MS) return;
    node.classList.add(cls);
    node.style.animationDelay = `${since - now}ms`;
  };
  const refreshOrder = () => {
    orderEl.innerHTML = '';
    orderEl.classList.toggle('many', game.balls.length > 6); // 球が多いときは得点を球に重ねて1段に収める
    const now = performance.now();
    const current = game.winner ? null : game.currentBall;
    if (current && prevCurrent !== current) arriveAt = now;
    // 赤チーム（1・3・5…）と白チーム（2・4・6…）でまとめ、間に区切りの線
    const reds = game.balls.filter(b => b.team === 'red');
    const whites = game.balls.filter(b => b.team !== 'red');
    for (const b of [...reds, ...whites]) {
      if (b === whites[0] && reds.length) orderEl.append(el('span', 'order-sep'));
      const chip = el('span', `chip ${b.team}`);
      if (b === current) {
        chip.classList.add('current');
        if (now - arriveAt < HOP_MS) { chip.classList.add('arrive'); chip.style.animationDelay = `${arriveAt - now}ms, ${HOP_MS - (now - arriveAt)}ms`; }
      }
      if (b.finished) chip.classList.add('finished');
      if (b.out) chip.classList.add('out');
      const score = ballScore(b);
      const lcd = el('span', 'sb-num', String(score));
      if (score > (prevBallScore.get(b) ?? score)) hopAt.set(b, now);
      if (hopAt.has(b)) keepAnim(lcd, 'hop', hopAt.get(b), now);
      prevBallScore.set(b, score);
      chip.append(el('span', 'num', b.label), lcd);
      orderEl.append(chip);
    }
    prevCurrent = current;
  };
  // 付け直すと最初から動く（同じクラスを続けて付けても動くように）
  const replay = (node, cls) => {
    node.classList.remove(cls);
    void node.offsetWidth;
    node.classList.add(cls);
  };
  // 勝ったときの紙吹雪（上から降って、4秒ほどで消える）
  const confetti = () => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const box = el('div', 'confetti');
    const colors = ['#ffd23f', '#e8484d', '#ffffff', '#2f9e5a', '#4fb4ff', '#ff9f1c'];
    for (let i = 0; i < 70; i++) {
      const p = el('i');
      p.style.left = `${Math.random() * 100}%`;
      p.style.background = colors[i % colors.length];
      p.style.setProperty('--dx', `${(Math.random() - 0.5) * 160}px`);
      p.style.setProperty('--r', `${(Math.random() < 0.5 ? -1 : 1) * (360 + Math.random() * 720)}deg`);
      p.style.animationDuration = `${2.2 + Math.random() * 1.6}s`;
      p.style.animationDelay = `${Math.random() * 0.6}s`;
      if (i % 3 === 0) p.style.borderRadius = '50%';
      box.append(p);
    }
    document.body.append(box);
    setTimeout(() => box.remove(), 4600);
  };

  // 案内文の吹き出し：「？」で開け閉め。コートを触ると閉じる
  const hudEl = document.getElementById('hud');
  const helpBtn = document.getElementById('helpBtn');
  const setHelp = open => {
    hudEl.classList.toggle('help-open', open);
    helpBtn.setAttribute('aria-expanded', String(open));
  };
  helpBtn.addEventListener('click', () => setHelp(!hudEl.classList.contains('help-open')));
  document.getElementById('stage').addEventListener('pointerdown', () => setHelp(false));

  // スコアボード：上段 赤（1・3・5…）、下段 白（2・4・6…）、中帯に今の番と経過時間
  const scoreboard = document.getElementById('scoreboard');
  // 打順の位置ごとのマス（リセットで球は作り直されるので、球ではなく位置で持つ）
  // 結果画面にも同じ丸いマスを並べる
  // 球の数が変わったら（メニューで選び直したら）作り直す
  const makeCells = (redId, whiteId) => game.balls.map(b => {
    const cell = el('div', 'sb-cell');
    const lcd = el('span', 'sb-num', '0');
    cell.append(el('small', '', game.ballName(b)), lcd);
    document.getElementById(b.team === 'red' ? redId : whiteId).append(cell);
    return { cell, lcd };
  });
  let sbCells = [];
  const buildCells = () => {
    for (const id of ['sbRed', 'sbWhite', 'rsRedCells', 'rsWhiteCells']) document.getElementById(id).replaceChildren();
    sbCells = [...makeCells('sbRed', 'sbWhite'), ...makeCells('rsRedCells', 'rsWhiteCells')];
    scoreboard.classList.toggle('many', game.teamSize >= 4);
    document.getElementById('result').classList.toggle('many', game.teamSize >= 4);
  };
  buildCells();
  /** 球ごとの得点（通ったゲートの数と上がりから出す。巻き戻しでもずれない） */
  const ballScore = b => b.nextGate * GB.Config.score.gate + (b.finished ? GB.Config.score.goal : 0);
  const sbRows = {
    red: scoreboard.querySelector('.sb-row.red'),
    white: scoreboard.querySelector('.sb-row.white'),
  };
  const refreshScoreboard = () => {
    if (sbCells.length !== game.balls.length * 2) buildCells();
    sbCells.forEach(({ cell, lcd }, i) => {
      const b = game.balls[i % game.balls.length];
      lcd.textContent = String(ballScore(b));
      cell.classList.toggle('finished', b.finished);
      cell.classList.toggle('current', b === game.currentBall && !game.winner);
    });
    document.getElementById('sbRedTotal').textContent = String(game.scores.red);
    document.getElementById('sbWhiteTotal').textContent = String(game.scores.white);
    document.getElementById('sbTurn').textContent = game.winner ? '-' : game.ballName(game.currentBall);
    // 勝ったチームの段は合計の札を光らせる
    for (const team of ['red', 'white']) sbRows[team].classList.toggle('win', team === game.winner);
  };
  /** 経過時間「分:秒」（1時間を超えたら「時:分」に切り替える）。1打目の前は --:-- */
  const sbTime = document.getElementById('sbTime');
  const refreshTime = () => {
    const sec = game.elapsedSec();
    let text = '--:--';
    if (sec !== null) {
      const s = Math.floor(sec);
      const two = n => String(n).padStart(2, '0');
      text = s < 3600 ? `${two(Math.floor(s / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 3600))}h${two(Math.floor(s / 60) % 60)}`;
    }
    if (sbTime.textContent !== text) sbTime.textContent = text;
    return text;
  };
  const openScoreboard = () => {
    refreshTime();
    refreshScoreboard();
    scoreboard.hidden = false;
  };
  const closeScoreboard = () => { scoreboard.hidden = true; };
  scoreEl.addEventListener('click', openScoreboard);
  orderEl.addEventListener('click', openScoreboard);
  scoreEl.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openScoreboard(); }
  });
  document.getElementById('sbClose').addEventListener('click', closeScoreboard);
  scoreboard.addEventListener('click', e => { if (e.target === scoreboard) closeScoreboard(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeScoreboard(); });

  // ===== 勝ち★ =====
  // CPU と対戦で人が勝ったら、点差で★1〜3（config.stars）。強さ×球の数ごとに一番よかった★を覚える
  const STARS_KEY = 'gb.stars';
  const loadStars = () => { try { return JSON.parse(localStorage.getItem(STARS_KEY) || '{}') || {}; } catch { return {}; } };
  const starKey = m => `${m.level}-${m.size || game.balls.length / 2}`;
  /** この試合の★（0 = ★なし：負け・引き分け） */
  const starsOf = (mine, theirs, byTime) => {
    const { two, three } = GB.Config.stars;
    if (byTime) return 1;
    if (theirs === 0 || mine >= three * theirs) return 3;
    return mine >= two * theirs ? 2 : 1;
  };
  let starResult = null; // 試合ごと：{ got, best, isNew, label }（CPU と対戦のときだけ）
  game.on('win', ({ team }) => {
    starResult = null;
    if (!match || match.kind !== 'cpu') return;
    const all = loadStars();
    const key = starKey(match);
    const before = all[key] || 0;
    const won = team === match.human;
    const other = match.human === 'red' ? 'white' : 'red';
    const got = won ? starsOf(game.scores[match.human], game.scores[other], game.byTime) : 0;
    if (got > before) {
      all[key] = got;
      try { localStorage.setItem(STARS_KEY, JSON.stringify(all)); } catch { /* 保存できない端末 */ }
    }
    const lv = GB.Config.cpu.levels[match.level] || GB.Config.cpu.levels[0];
    starResult = { got, best: Math.max(before, got), isNew: got > before, byTime: !!game.byTime, label: `${lv.name}・${match.size || game.balls.length / 2}個` };
  });
  const showStars = () => {
    const box = document.getElementById('rsStars');
    box.hidden = !starResult;
    if (!starResult) return;
    const { got, best, isNew, byTime, label } = starResult;
    const { two, three } = GB.Config.stars;
    const n = got || best; // 勝ったらこの試合の★、負けたら今までの最高
    document.getElementById('rsStarsHead').textContent = got
      ? `CPU（${label}）${isNew ? '　新記録！' : ''}`
      : `CPU（${label}）の最高記録`;
    box.classList.toggle('won', !!got);
    box.classList.toggle('new', isNew);
    const row = document.getElementById('rsStarsRow');
    row.replaceChildren(...[0, 1, 2].map(i => {
      const s = document.createElement('span');
      s.className = `rs-star${i < n ? ' on' : ''}`;
      s.textContent = '★';
      s.style.animationDelay = `${0.5 + i * 0.25}s`;
      return s;
    }));
    box.setAttribute('aria-label', `★${n}つ`);
    // 次の★の条件
    let note = '';
    if (got && byTime && best < 3) note = '★2・★3 は全球上がりで勝ったときだけ';
    else if (n < 2) note = `★2 は相手の点の${two}倍以上で勝つ`;
    else if (n < 3) note = `★3 は相手の点の${three}倍以上（または相手0点）で勝つ`;
    else note = got ? 'パーフェクト！' : '';
    if (!got && !best) note = '勝つと★がもらえるよ';
    document.getElementById('rsStarsNote').textContent = note;
  };

  // 試合終了の結果画面：勝ったチーム・大きな得点・球ごとの得点・試合時間
  const resultEl = document.getElementById('result');
  const openResult = () => {
    if (!game.winner) return;
    closeScoreboard();
    refreshScoreboard();
    const win = game.winner;
    const title = document.getElementById('rsTitle');
    title.className = `rs-title ${win}`;
    title.textContent = `${game.resultText()}！`;
    const sub = document.getElementById('rsSub');
    const timeNote = game.byTime ? '時間切れ・点数で勝負　' : '';
    sub.textContent = timeNote + (win === 'draw' ? 'いい勝負！'
      : match && (match.kind === 'cpu' || match.kind === 'net')
        ? (win === (match.human || match.me) ? 'あなたの勝ち！ おめでとう！' : 'ざんねん… もう一度ちょうせんしよう！')
        : 'おめでとう！');
    sub.hidden = false;
    // 通信対戦の「もう一度」は2人そろえないとできないので出さない（メニューから部屋を作り直す）
    document.getElementById('rsAgain').hidden = !!match && match.kind === 'net';
    showStars();
    for (const team of ['red', 'white']) {
      const big = document.getElementById(team === 'red' ? 'rsRed' : 'rsWhite');
      big.textContent = String(game.scores[team]);
      big.classList.toggle('win', team === win);
    }
    document.getElementById('rsTime').textContent = refreshTime();
    resultEl.hidden = false;
    sound.bgmLevel(0.4); // 結果画面では BGM を小さく
    document.getElementById('rsAgain').focus({ preventScroll: true });
  };
  const closeResult = () => { resultEl.hidden = true; sound.bgmLevel(1); };
  document.getElementById('rsCourt').addEventListener('click', closeResult); // 最後の盤面を見る（下の札の「結果」で戻れる）
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeResult(); });

  const winBar = document.getElementById('winBar');
  const winText = document.getElementById('winText');
  document.getElementById('winScoreBtn').addEventListener('click', openResult);

  // ※ HUD の要素 id は以前のまま（shots 欄に「〇〇の番」を表示する）
  let prevTotal = null;
  const refreshHud = () => {
    refreshOrder();
    refreshScoreboard();
    shotsEl.textContent = game.winner ? '試合終了' : `${game.ballName(game.currentBall)}の番`;
    scoreEl.textContent = `赤${game.scores.red}−${game.scores.white}白`; // 空白なしで短く：2桁でも狭い画面の1段に大きい文字で収める
    const total = game.scores.red + game.scores.white;
    if (prevTotal !== null && total > prevTotal) replay(scoreEl, 'hop'); // 点が入ったら跳ねる
    prevTotal = total;
    targetEl.textContent = game.winner ? '試合終了' : `${game.nextTargetLabel(game.currentBall).replace('ゴールポール', 'ポール')}`;
    // 試合終了：勝敗の札を残す
    winBar.hidden = !game.winner;
    document.getElementById('againBtn').hidden = !!match && match.kind === 'net';
    if (game.winner) {
      winText.className = game.winner;
      winText.textContent = `${game.resultText()}（赤 ${game.scores.red} − ${game.scores.white} 白）`;
    }
  };
  game.on('change', refreshHud);
  refreshHud();

  /** 番の始まりの案内 */
  const turnMessage = () => {
    const name = game.ballName(game.currentBall);
    if (isCpuBall(game.currentBall)) return `${game.turnNote}${name}（CPU）の番です`;
    if (isRemoteBall(game.currentBall)) return `${game.turnNote}${name}（相手）の番です`;
    const how = game.entering ? 'スタートエリアから第1ゲートを狙って打ってください'
      : game.reentering ? 'アウトボールをコートに打ち入れてください（この1打ではタッチ・ゲート通過になりません）'
      : '自球を打ってください';
    return `${game.turnNote}${name}の番です。${how}`;
  };

  // 大きな知らせ：続けて起きたときは順番に出す（後ろが詰まっていたら短めに）
  const announceEl = document.getElementById('announce');
  const annQueue = [];
  let annTimer = null;
  const showNextAnn = () => {
    annTimer = null;
    announceEl.replaceChildren();
    const next = annQueue.shift();
    if (!next) { openHandoffIfPending(); return; } // 知らせが出終わったら「渡してね」

    // 理由を読ませたい知らせ（long）は、後ろが詰まっていても長めに出す
    // ゲート通過・上がり（good）は読み切れるよう少し長めに
    // long に数（ms）を渡したときはその長さ（中くらいの帯で使う）
    const ms = typeof next.long === 'number' ? next.long
      : next.long ? 2200 : annQueue.length ? 750 : next.kind === 'good' ? 1500 : 1100;
    const node = el('div', `ann ${next.kind}`, next.text);
    if (next.sub) node.append(el('small', '', next.sub));
    node.style.setProperty('--ann-ms', `${ms}ms`);
    node.style.setProperty('--ann-len', [...next.text].length); // 長い題は字を小さくして画面に収める（CSS）
    // うれしい知らせ（ゲート通過・上がり・タッチ・勝ち）は、星が周りへはじける
    if (/^(good|touch|win)$/.test(next.kind)) {
      const n = next.kind === 'win' ? 12 : 8;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + Math.random() * 0.4;
        const d = 70 + Math.random() * 60;
        const s = el('i', 'ann-star');
        s.style.setProperty('--tx', `${Math.cos(a) * d * 1.8}px`);
        s.style.setProperty('--ty', `${Math.sin(a) * d}px`);
        s.style.setProperty('--sz', `${12 + Math.random() * 12}px`);
        node.append(s);
      }
    }
    announceEl.append(node);
    annTimer = setTimeout(showNextAnn, ms);
  };
  const announce = (text, kind, sub, long = false) => {
    annQueue.push({ text, kind, sub, long });
    if (!annTimer) showNextAnn();
  };
  const clearAnnounce = () => {
    annQueue.length = 0;
    clearTimeout(annTimer);
    annTimer = null;
    announceEl.replaceChildren();
    toastEl.replaceChildren();
  };

  // 小さな知らせ：左上に札を足し、ms たったら消す（3枚までで古いものから消す）
  const toastEl = document.getElementById('toast');
  const toast = (text, kind, sub, ms = 2400) => {
    const node = el('div', `toast ${kind}`, text);
    if (sub) node.append(el('small', '', sub));
    node.style.setProperty('--toast-out', `${ms - 300}ms`);
    placeToast();
    toastEl.append(node);
    while (toastEl.children.length > 3) toastEl.firstChild.remove();
    setTimeout(() => node.remove(), ms);
  };
  // 置き場所はミニマップの右（ユーザー要望）。その一番上の段は狙いの札・CPU の札・「上から見る」が使うので、その下の段に出す。
  // 練習中はすぐ下にお題の列があるので、上の段が空いていれば上の段に、入りきらなければ列の下に出す
  const placeToast = () => {
    const bottom = e => e.offsetTop + e.offsetHeight;
    const card = document.getElementById('practiceCard');
    const map = !minimapEl.hidden;
    let left = map ? minimapEl.offsetLeft + minimapEl.offsetWidth + 8 : 10;
    const tags = ['aimTag', 'cpuThink', 'rollBtn'].map(id => document.getElementById(id)).filter(e => !e.hidden);
    let top = map && (card.hidden || tags.length) ? Math.max(56, ...tags.map(e => bottom(e) + 6)) : 10;
    toastEl.style.maxWidth = `calc(100% - ${left + 10}px)`;
    if (!card.hidden && top + toastEl.offsetHeight > card.offsetTop) {
      top = bottom(card) + 8;
      left = 10;
    }
    toastEl.style.left = `${left}px`;
    toastEl.style.top = `${top}px`;
  };

  // コートの上の演出（ゲートの光・火花・光の柱）。弱く触れただけのときは火花を出さない
  const effects = new GB.Effects();
  game.on('gate', ({ gateNumber }) => effects.gate(game.gates[gateNumber - 1]));
  game.on('goal', () => effects.goal(game.pole));
  game.on('clack', ({ x, y, speed }) => { if (speed > 0.25) effects.clack(x, y, speed); });

  // 効果音（sound.js）。スマホは最初のタップまで音を出せないので、タップのたびに準備する
  const sound = new GB.Sound();
  // 指で触るスマホは、離したとき（pointerup・click）に音の許可が出るので、そこでも呼ぶ
  for (const type of ['pointerdown', 'pointerup', 'click']) {
    document.addEventListener(type, () => { sound.unlock(); sound.updateBgm(); }, true);
  }
  sound.loadBgm();
  sound.onChange = () => sound.updateBgm(); // 🔊・BGM の切り替えですぐ止める／流す
  document.addEventListener('visibilitychange', () => sound.updateBgm()); // アプリを裏に回したら止める
  document.addEventListener('click', e => { if (e.target.closest('button')) sound.tap(); }, true);
  // 🔊 ボタン（全部の音をまとめて消す）と、「？」の中の BGM・効果音の切り替え
  const soundBtn = document.getElementById('soundBtn');
  const soundBox = document.querySelector('.help-sound');
  const toggles = { bgm: 'bgmToggle', se: 'seToggle' };
  const refreshSound = () => {
    const m = sound.opts.muted;
    soundBtn.textContent = m ? '🔇' : '🔊';
    soundBtn.setAttribute('aria-pressed', String(m));
    soundBtn.setAttribute('aria-label', m ? '音を出す' : '音を消す');
    soundBox.classList.toggle('muted', m);
  };
  for (const [key, id] of Object.entries(toggles)) {
    const el = document.getElementById(id);
    el.checked = sound.opts[key];
    el.addEventListener('change', () => sound.set(key, el.checked));
  }
  soundBtn.addEventListener('click', () => { sound.set('muted', !sound.opts.muted); refreshSound(); });
  refreshSound();
  // 広告（アプリ版だけ）。数えるのは試合だけで、れんしゅうは入れない
  const adPrivacy = document.getElementById('adPrivacy');
  const holdBgm = on => { sound.hold = on; sound.updateBgm(); };
  const ads = new GB.Ads({ onShow: () => holdBgm(true), onHide: () => holdBgm(false), onPrivacy: () => { adPrivacy.hidden = false; } });
  adPrivacy.addEventListener('click', () => ads.privacy());
  game.on('win', () => { if (match && match.kind !== 'practice') ads.gameEnd(); });
  game.on('shot', ({ power }) => sound.hit(power));
  game.on('spark', ({ power }) => sound.hit(power));
  game.on('clack', ({ speed }) => sound.clack(speed));
  game.on('touch', () => sound.touch());
  game.on('gate', () => sound.gate());
  game.on('goal', () => sound.goal());
  game.on('win', () => sound.win());
  game.on('out', ({ willSpark }) => { if (!willSpark) sound.bad(); });
  game.on('foul', () => sound.bad());
  game.on('retry', () => sound.bad());
  // タッチ・反則・アウトボールは中くらいの帯（mid）。ゲート通過・上がり・勝ちは大きな帯
  game.on('touch', ({ target }) => announce(`${game.ballName(target)}にタッチ！`, 'touch mid', undefined, 1100));
  game.on('gate', ({ ball, gateNumber }) => announce(`第${gateNumber}ゲート通過！`, 'good', game.ballName(ball)));
  game.on('goal', ({ ball }) => announce('上がり！', 'good', game.ballName(ball)));
  game.on('reverse', ({ gateNumber }) => {
    if (behind.firedAtGate) toast('逆向きは通過にならない', 'bad', `第${gateNumber}ゲートは足元の矢印の向きに通そう`, 3500);
  });
  // 引いたのに、はじかずに離したとき（behind.js から）
  window.addEventListener('gb-hint', () => toast('上へはじいて打とう', 'info', '下へ引いてから、上へシュッとはじく', 3500));
  // アウトは中くらいの帯（球の上にも「アウト」の札が出る）。タッチした球が出たときは左上に小さく
  game.on('out', ({ ball, willSpark }) => willSpark
    ? toast(`${game.ballName(ball)} ラインの外へ`, 'info', 'タッチ済みなのでスパークできる', 3000)
    : announce('アウトボール！', 'bad mid', `${game.ballName(ball)}・次の番でラインの外から打ち入れ`, 1800));
  game.on('foul', ({ ball, reason }) => announce('反則！', 'bad mid', reason === 'retouch'
    ? `${game.ballName(ball)}・スパークした球にまた当たった。元に戻してアウトボール`
    : `${game.ballName(ball)}・打ち入れで他の球に当たったので元に戻す`, 2200));
  game.on('retry', ({ ball }) => match && match.kind === 'practice' ? null : toast(`${game.ballName(ball)} やり直し`, 'bad', '第1ゲートは1打で通す決まり。次の番でもう一度', 3500));
  // 「渡してね」画面：1台を2人で回すとき、番が相手チームに移ったら画面全体で出す。
  // 直前の知らせ（上がり！・アウトボール！など）が出終わってから出し、「受け取った！」で「◯◯の番！」を出す。
  // 出す・出さないは「？」の中の切り替えで決め、覚えておく（あとで CPU 対戦・通信対戦では出さない形にする）
  const HANDOFF_KEY = 'gb.handoff';
  const handoffEl = document.getElementById('handoff');
  const handoffToggle = document.getElementById('handoffToggle');
  handoffToggle.checked = localStorage.getItem(HANDOFF_KEY) !== 'off';
  handoffToggle.addEventListener('change', () => {
    localStorage.setItem(HANDOFF_KEY, handoffToggle.checked ? 'on' : 'off');
  });
  let pendingTurn = null; // 「渡してね」を出す番の球（知らせが出終わるのを待っている）
  const turnHow = ball => game.entering ? 'スタートから第1ゲートへ'
    : game.reentering ? 'アウトボールを打ち入れ'
    : `次は${game.nextTargetLabel(ball)}`;
  const announceTurn = ball => toast(
    isCpuBall(ball) ? `CPU の番（${game.ballName(ball)}）`
      : isRemoteBall(ball) ? `相手の番（${game.ballName(ball)}）`
        : match && match.kind === 'net' ? `あなたの番！（${game.ballName(ball)}）` : `${game.ballName(ball)}の番！`,
    `turn-${ball.team}`, turnHow(ball));
  function openHandoffIfPending() {
    const ball = pendingTurn;
    if (!ball || annTimer) return;
    pendingTurn = null;
    if (game.winner || ball !== game.currentBall) return; // 待っている間に状況が変わった
    handoffEl.classList.remove('red', 'white');
    handoffEl.classList.add(ball.team);
    document.getElementById('hoBall').textContent = ball.label;
    document.getElementById('hoTitle').textContent = `${game.teamName(ball.team)}チームの人に渡してね`;
    document.getElementById('hoSub').textContent = `${game.ballName(ball)}の番・${turnHow(ball)}`;
    setHelp(false);
    handoffEl.hidden = false;
    document.getElementById('hoOk').focus();
  }
  const closeHandoff = () => {
    pendingTurn = null;
    handoffEl.hidden = true;
  };
  document.getElementById('hoOk').addEventListener('click', () => {
    closeHandoff();
    announceTurn(game.currentBall);
  });

  // 番が変わったら、誰の番かを大きく出す（「渡してね」を出すときは、受け取ってから出す）
  game.on('turn', ({ ball }) => {
    // リセット直後の最初の番（まだ1打も打っていない）は、渡す必要がない
    // 「渡してね」は 1台で2人のときだけ（CPU と対戦では出さない）
    const wantHandoff = match && match.kind === 'pvp' && handoffToggle.checked && game.startedAt !== null && !game.winner;
    if (match && match.kind === 'practice') { // 練習は同じ球が打ち続けるので、「自由に打つ」で球が変わったときだけ知らせる
      if (practice && practice.kind === 'free') {
        if (!practice.quiet && practice.ball && practice.ball !== ball) announceTurn(ball);
        practice.ball = ball;
        refreshPracticeCard();
      }
      return;
    }
    if (!wantHandoff) { announceTurn(ball); return; }
    pendingTurn = ball;
    // 止まった瞬間に積まれる知らせもあるので少し待ってから。知らせが出ていれば、出終わってから
    setTimeout(openHandoffIfPending, GB.Config.handoffDelayMs);
  });
  // 勝ったら知らせを出してから、少し待って結果画面を開く
  let winTimer = null;
  game.on('win', ({ team }) => {
    announce(`${game.resultText()}！`, 'win', game.byTime ? '時間切れ・点数で勝負' : undefined);
    // CPU や通信相手に負けたときは降らせない
    if (!(match && ((match.kind === 'cpu' && team !== match.human) || (match.kind === 'net' && team !== match.me)))) confetti();
    renderer.resetView(); // コート全体を見せる
    winTimer = setTimeout(openResult, 1600);
  });
  game.on('settled', () => {
    if (game.winner) return;
    if (game.sparkTarget) toast('スパーク打撃', 'info', `${game.ballName(game.sparkTarget)}を飛ばそう`);
    else if (game.phase === 'continue') toast('継続打撃', 'info', game.bonus > 0 ? `あと${game.bonus + 1}回打てます` : 'もう1回打てます');
  });

  game.on('settled', () => {
    const target = game.sparkTarget;
    const note = game.outNote; // アウトボールになった球があれば先頭に出す
    let text;
    if (game.winner) {
      text = `${game.turnNote}${game.resultText()}！（「もう一度」で同じ遊び方、「メニュー」で遊び方を選び直し）`;
    } else if (target) {
      const rest = game.sparkQueue.length - 1;
      const more = rest > 0 ? `（このあと残り${rest}球）` : '';
      text = `${game.ballName(target)}をスパーク打撃：球から下へ引いて上へはじくと、その向きに飛びます${more}`;
    } else if (game.phase === 'continue') {
      // 取っておいた継続打撃（ゲート通過＋タッチのゲートの分）があれば、残りの回数を出す
      const times = game.bonus > 0 ? `あと${game.bonus + 1}回打てます` : 'もう1回打てます';
      text = game.continueReason === 'gate'
        ? `ゲート通過！ 継続打撃：自球を${times}`
        : game.continueReason === 'touch'
          ? `タッチした球が上がったのでスパークなし。継続打撃：自球を${times}`
          : game.continueReason === 'bonus'
            ? `ゲート通過の分の継続打撃：自球を${times}`
            : `スパーク終了。継続打撃：自球を${times}`;
    } else {
      text = turnMessage();
    }
    statusEl.textContent = note + text;
  });
  game.on('spark', ({ target }) => {
    statusEl.textContent = `${game.ballName(target)}をスパーク！`;
  });
  game.on('touch', ({ target }) => {
    statusEl.textContent = `${game.ballName(target)}にタッチ！`;
  });
  game.on('gate', ({ gateNumber }) => {
    statusEl.textContent = `第${gateNumber}ゲート通過！ +${GB.Config.score.gate}点`;
  });
  game.on('goal', () => {
    statusEl.textContent = `上がり！ +${GB.Config.score.goal}点`;
  });

  const restart = () => {
    clearAnnounce();
    closeHandoff();
    behind.abort(); // 振っている途中の打撃が、新しい試合で打たれないように
    cpuJob = null;  // CPU が考えていた打ち方も捨てる
    endPractice();
    game.timeLimit = ((match && match.time) || 0) * 60; // 試合時間の上限（秒）
    game.reset(match && match.size); // 「赤1の番！」が出る。球の数は選んだ遊び方のもの
    clearTimeout(winTimer);
    closeScoreboard();
    closeResult();
    setMode('play');
    statusEl.textContent = turnMessage();
  };
  document.getElementById('againBtn').addEventListener('click', restart); // 同じ遊び方・同じ強さでもう一度
  document.getElementById('rsAgain').addEventListener('click', () => wipe(restart));
  statusEl.textContent = turnMessage();

  // ===== 遊び方を選ぶ画面 =====
  // 開いたときと、HUD の「メニュー」で出す。CPU と対戦のチームと強さは覚えておく
  const MENU_KEY = 'gb.menu';
  const menuEl = document.getElementById('menu');
  const mnBack = document.getElementById('mnBack');
  // 確かめるカード（window.confirm の代わりに、ゲームの見た目で聞く）。「はい」のボタンで yes() を呼ぶ
  const askDlg = document.getElementById('askDlg');
  let askYesFn = null;
  const askConfirm = (html, yesLabel, yes) => {
    document.getElementById('askText').innerHTML = html;
    document.getElementById('askYesLabel').textContent = yesLabel;
    askYesFn = yes;
    askDlg.hidden = false;
  };
  document.getElementById('askYes').addEventListener('click', () => {
    askDlg.hidden = true;
    const f = askYesFn;
    askYesFn = null;
    if (f) f();
  });
  document.getElementById('askNo').addEventListener('click', () => { askDlg.hidden = true; askYesFn = null; });
  const cpuLevels = GB.Config.cpu.levels;
  const menuPref = (() => {
    const T = GB.Config.team;
    const times = GB.Config.match.timeChoices;
    const def = { human: 'red', level: GB.Config.cpu.defaultLevel, size: T.size, time: 0 };
    try {
      const saved = JSON.parse(localStorage.getItem(MENU_KEY) || '{}');
      return {
        human: saved.human === 'white' ? 'white' : 'red',
        level: Number.isInteger(saved.level) && saved.level >= 0 && saved.level < cpuLevels.length ? saved.level : def.level,
        size: Number.isInteger(saved.size) && saved.size >= T.min && saved.size <= T.max ? saved.size : def.size,
        time: times.includes(saved.time) ? saved.time : def.time,
      };
    } catch { return def; }
  })();
  const saveMenuPref = () => localStorage.setItem(MENU_KEY, JSON.stringify(menuPref));
  const teamBtns = [...document.querySelectorAll('#mnTeam button')];
  const levelBox = document.getElementById('mnLevel');
  // 選んだボタンを一瞬光らせる（続けて押しても毎回動くように、一度外してから付け直す）
  const sparkle = btn => {
    btn.classList.remove('pick');
    void btn.offsetWidth;
    btn.classList.add('pick');
  };
  const lvBtns = cpuLevels.map((lv, i) => {
    const btn = el('button', '', lv.name);
    btn.type = 'button';
    btn.addEventListener('click', () => { menuPref.level = i; saveMenuPref(); refreshMenu(); sparkle(btn); });
    btn.addEventListener('animationend', e => { if (e.animationName === 'mn-shine') btn.classList.remove('pick'); });
    levelBox.append(btn);
    return btn;
  });
  // 球の数（1チーム 1〜5）
  const sizeBox = document.getElementById('mnSize');
  const sizeBtns = [];
  for (let n = GB.Config.team.min; n <= GB.Config.team.max; n++) {
    const btn = el('button', '', `${n}個`);
    btn.type = 'button';
    btn.setAttribute('aria-label', `1チーム${n}個`);
    btn.addEventListener('click', () => { menuPref.size = n; saveMenuPref(); refreshMenu(); sparkle(btn); });
    btn.addEventListener('animationend', e => { if (e.animationName === 'mn-shine') btn.classList.remove('pick'); });
    sizeBox.append(btn);
    sizeBtns.push(btn);
  }
  // 試合時間の上限（なし・5〜30分）
  const timeBox = document.getElementById('mnTime');
  const timeBtns = GB.Config.match.timeChoices.map(min => {
    const btn = el('button', '', min ? `${min}分` : 'なし');
    btn.type = 'button';
    btn.dataset.min = String(min);
    btn.addEventListener('click', () => { menuPref.time = min; saveMenuPref(); refreshMenu(); sparkle(btn); });
    btn.addEventListener('animationend', e => { if (e.animationName === 'mn-shine') btn.classList.remove('pick'); });
    timeBox.append(btn);
    return btn;
  });
  teamBtns.forEach(btn => {
    btn.addEventListener('click', () => { menuPref.human = btn.dataset.team; saveMenuPref(); refreshMenu(); sparkle(btn); });
    btn.addEventListener('animationend', e => { if (e.animationName === 'mn-shine') btn.classList.remove('pick'); });
  });
  // 画面の切り替え：帯が画面を覆っている間（0.3 秒後）に裏で画面を替える。動きを減らす設定ならすぐ替える
  const wipeEl = document.getElementById('wipe');
  let wipeTimer = 0;
  const wipe = change => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { change(); return; }
    clearTimeout(wipeTimer);
    wipeEl.hidden = true;
    void wipeEl.offsetWidth; // 続けて呼んでも最初から動かす
    wipeEl.hidden = false;
    wipeTimer = setTimeout(() => {
      change();
      wipeTimer = setTimeout(() => { wipeEl.hidden = true; }, 400);
    }, 300);
  };
  // 「続きから」：番が始まるたびに（1打目より後）試合を端末に保存し、勝敗がついたら消す。
  // 保存は番の始まりの状態なので、続きはその球の番の頭から
  const SAVE_KEY = 'gb.save';
  const loadSave = () => {
    try { const d = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); return d && d.match && d.game ? d : null; } catch { return null; }
  };
  game.on('turn', () => {
    // 通信対戦は端末に残さない（続きは部屋のデータにある）
    if (!match || match.kind === 'practice' || match.kind === 'net' || game.winner || game.startedAt === null) return;
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ match, game: game.serialize() })); } catch { /* 保存できない端末 */ }
  });
  game.on('win', () => { localStorage.removeItem(SAVE_KEY); localStorage.removeItem(NET_SAVE_KEY); });
  const mnResume = document.getElementById('mnResume');
  const mnResumeInfo = document.getElementById('mnResumeInfo');
  // 通信対戦の途中で読み込み直した・閉じたときに戻れるよう、部屋番号と自分の側だけ端末に覚える（試合の中身は部屋にある）
  const NET_SAVE_KEY = 'gb.netMatch';
  const loadNetSave = () => {
    try { const d = JSON.parse(localStorage.getItem(NET_SAVE_KEY) || 'null'); return d && /^\d{6}$/.test(d.code) && d.role ? d : null; } catch { return null; }
  };
  mnResume.addEventListener('click', () => {
    const d = loadSave();
    if (!d) { refreshMenu(); return; }
    wipe(() => {
      clearAnnounce();
      closeHandoff();
      behind.abort();
      cpuJob = null;
      endPractice();
      if (match && match.kind === 'net') netEnd(match);
      match = d.match;
      if (!game.restore(d.game)) { localStorage.removeItem(SAVE_KEY); match = null; game.reset(); refreshMenu(); return; }
      clearTimeout(winTimer);
      closeScoreboard();
      closeResult();
      setMode('play');
      menuEl.hidden = true;
      statusEl.textContent = turnMessage();
    });
  });
  // ===== れんしゅう =====
  // お題：6問を順に。できたら「次のお題へ」、だめなら同じ場面からもう一度。どこまでできたかは端末に覚える。
  // 自由に打つ：同じ球を何度でも打てる。「次の球」で打順の次の球へ、「やり直し」で打つ前へ、「最初へ」で全部の球を最初から
  const PRACTICE_KEY = 'gb.practice';
  const practiceCard = document.getElementById('practiceCard');
  const pcTitle = document.getElementById('pcTitle');
  const pcRetry = document.getElementById('pcRetry');
  const pcStart = document.getElementById('pcStart');
  const pcBall = document.getElementById('pcBall');
  const pcNext = document.getElementById('pcNext');
  const [G1, G2, G3] = GB.Config.layout.gates;
  const P = GB.Config.layout.pole;
  const before = (g, d) => ({ x: g.x - g.dir.x * d, y: g.y - g.dir.y * d }); // ゲートの手前 d m
  const MISSIONS = [
    { short: '第1ゲート', title: '第1ゲートを通そう', hint: 'スタートの置き場所を決めて、ゲートへまっすぐ', spec: {}, ok: e => e.type === 'gate' && e.gateNumber === 1 },
    { short: '第2ゲート', title: '第2ゲートを通そう', hint: 'ゲートの正面から。足元の矢印の向きに通す', spec: { red: { ...before(G2, 1.6), nextGate: 1 } }, ok: e => e.type === 'gate' && e.gateNumber === 2 },
    { short: '白にタッチ', title: '白の球に当てよう（タッチ）', hint: '狙いの札で「白2」を選ぶと狙いやすい', spec: { red: { x: 14, y: 8, nextGate: 1 }, white: { x: 12, y: 8, nextGate: 1 } }, ok: e => e.type === 'touch' },
    { short: 'スパーク', title: 'スパークで白を飛ばそう', hint: '白に当てたら、白を好きな方へ飛ばす（球から下へ引いて上へはじく）', spec: { red: { x: 14, y: 8, nextGate: 1 }, white: { x: 12, y: 8, nextGate: 1 } }, ok: e => e.type === 'spark' },
    { short: '第3ゲート', title: '第3ゲートを通そう', hint: '最後のゲート。「ふつう」で軽くはじく（強すぎると外へ出る）', spec: { red: { ...before(G3, 1.5), nextGate: 2 } }, ok: e => e.type === 'gate' && e.gateNumber === 3 },
    { short: '上がり', title: 'ポールに当てて上がろう', hint: '3つのゲートを通った球は、ポールに当てると上がり', spec: { red: { x: P.x, y: P.y + 1.8, nextGate: 3 } }, ok: e => e.type === 'goal' },
  ];
  const practiceDone = () => Math.min(MISSIONS.length, Number(localStorage.getItem(PRACTICE_KEY)) || 0);
  let practice = null; // { kind: 'mission' | 'free', index, cleared, failTimer, undo, ball（今の球）, quiet（球が変わっても知らせない間） }
  const refreshPracticeCard = () => {
    const p = practice;
    practiceCard.hidden = !p;
    document.body.classList.toggle('practice', !!p);
    if (!p) return;
    practiceCard.classList.toggle('done', p.kind === 'mission' && p.cleared);
    // 1段の細い帯：名前だけ（ヒントは始めたときの知らせと、帯を押したときに出す）
    if (p.kind === 'free') {
      pcTitle.textContent = game.currentBall.finished ? '上がり' : game.ballName(game.currentBall);
    } else {
      const m = MISSIONS[p.index];
      const last = p.index + 1 >= MISSIONS.length;
      pcTitle.textContent = p.cleared ? (last ? '全部できた！' : 'できた！') : `お題${p.index + 1}：${m.short}`;
    }
    pcStart.hidden = pcBall.hidden = p.kind !== 'free';
    pcNext.hidden = !(p.kind === 'mission' && p.cleared && p.index + 1 < MISSIONS.length);
    pcRetry.hidden = p.kind === 'mission' && p.cleared && p.index + 1 >= MISSIONS.length;
  };
  const showPracticeHint = () => {
    const p = practice;
    if (!p) return;
    if (p.kind === 'free') toast('自由に打つ', 'info', '同じ球を何度でも打てる。「次の球」でほかの球も', 3500);
    else toast(`お題${p.index + 1}/${MISSIONS.length}：${MISSIONS[p.index].title}`, 'info', MISSIONS[p.index].hint, 5000);
  };
  pcTitle.addEventListener('click', () => { clearAnnounce(); showPracticeHint(); });
  /** 練習の場面を作る（お題 index の場面、または「自由に打つ」のスタート） */
  const setupPractice = () => {
    const p = practice;
    clearTimeout(p.failTimer);
    clearAnnounce();
    behind.abort();
    p.cleared = false;
    p.undo = null;
    closePicker(); // 狙いのカードは新しい場面で作り直す
    behind.cancel();
    p.quiet = true;
    if (p.kind === 'mission') game.setupPractice(MISSIONS[p.index].spec);
    else game.setupPractice({}, GB.Config.team.practice);
    p.quiet = false;
    placing = game.entering;
    showPracticeHint();
    statusEl.textContent = turnMessage();
    refreshPracticeCard();
  };
  const startPractice = (kind, index = 0) => {
    const go = () => {
      closeHandoff();
      cpuJob = null;
      clearTimeout(winTimer);
      closeScoreboard();
      closeResult();
      if (match && match.kind === 'net') netEnd(match); // 通信対戦の部屋から抜ける
      match = { kind: 'practice' };
      practice = { kind, index, cleared: false, failTimer: 0, undo: null };
      setMode('play');
      menuEl.hidden = true;
      setupPractice();
    };
    if (playing()) { askConfirm('れんしゅうを始めますか？<br>今の試合は消えます', 'れんしゅうを始める', () => wipe(go)); return; }
    wipe(go);
  };
  // 次にやるお題から。全部できていたらお題1から
  document.getElementById('mnMission').addEventListener('click', () => startPractice('mission', practiceDone() >= MISSIONS.length ? 0 : practiceDone()));
  document.getElementById('mnFree').addEventListener('click', () => startPractice('free'));
  pcRetry.addEventListener('click', () => {
    const p = practice;
    if (!p) return;
    if (p.kind === 'free') { // 打つ前の位置へ（全部を最初からにするのは「最初へ」）
      if (!p.undo) { toast('まだ打っていません', 'info', '「最初へ」で全部の球が最初に戻る', 2500); return; }
      clearAnnounce();
      behind.abort();
      closePicker();
      behind.cancel();
      p.quiet = true;
      game.restore(p.undo); // 打った球の番の頭に戻る
      p.quiet = false;
      game.practice = true;
      p.undo = null;
      placing = game.entering;
      return;
    }
    setupPractice();
  });
  pcStart.addEventListener('click', () => { if (practice) setupPractice(); });
  pcBall.addEventListener('click', () => {
    if (!practice || !game.isSettled) return;
    clearAnnounce();
    behind.abort();
    closePicker();
    behind.cancel();
    if (!game.nextPracticeBall()) toast('ほかの球は全部上がっています', 'info', '「最初へ」で最初から', 2500);
    statusEl.textContent = turnMessage();
  });
  pcNext.addEventListener('click', () => {
    const p = practice;
    if (!p || !p.cleared || p.index + 1 >= MISSIONS.length) return;
    p.index++;
    setupPractice();
  });
  // おわる：練習を閉じてメニューへ（「試合にもどる」は出さない）
  document.getElementById('pcEnd').addEventListener('click', () => { stopSwing(); wipe(() => { endPractice(); match = null; openMenu(); }); });
  // 打つ直前の状態を覚える（「自由に打つ」のやり直し用）
  game.on('shot', () => { if (practice && practice.kind === 'free') practice.undo = game.serialize(); }); // 打った瞬間（まだ動く前）の位置
  // お題ができたか：出来事を見て、止まったところで判定する
  const missionEvent = type => payload => {
    const p = practice;
    if (!p || p.kind !== 'mission' || p.cleared) return;
    if (MISSIONS[p.index].ok({ type, ...payload })) p.hit = true;
  };
  for (const type of ['gate', 'touch', 'spark', 'goal']) game.on(type, missionEvent(type));
  game.on('settled', () => {
    const p = practice;
    if (!p || p.kind !== 'mission' || p.cleared) return;
    if (p.hit) {
      p.hit = false;
      p.cleared = true;
      localStorage.setItem(PRACTICE_KEY, String(Math.max(practiceDone(), p.index + 1)));
      sound.goal();
      announce('できた！', 'good', p.index + 1 < MISSIONS.length ? '「次のお題へ」で進もう' : '全部のお題ができた！');
      if (p.index + 1 >= MISSIONS.length) confetti();
      refreshPracticeCard();
      return;
    }
    // スパーク打撃の途中（タッチしたあと）はまだ続く。番が赤1の頭に戻ったら、できなかった
    if (game.phase === 'spark' || game.phase === 'continue') return;
    announce('おしい！', 'info', 'もう一度やってみよう');
    p.failTimer = setTimeout(() => { if (practice === p && !p.cleared) setupPractice(); }, 1800);
  });
  const endPractice = () => {
    if (!practice) return;
    clearTimeout(practice.failTimer);
    practice = null;
    game.practice = false;
    refreshPracticeCard();
  };

  function refreshMenu() {
    // 「続きから」は、いま途中の試合がなく（「試合にもどる」が出ないとき）、保存があるときだけ。
    // 1打目の前でも「試合にもどる」は出るので、そのときも出さない（2つ並ぶと迷う）
    const save = !(match && match.kind !== 'practice' && !game.winner) && loadSave();
    const done = practiceDone();
    document.getElementById('mnMissionInfo').textContent = done >= MISSIONS.length ? '全部できた！' : `お題 ${done}/${MISSIONS.length}`;
    mnResume.hidden = !save;
    if (save) {
      const g = save.game, m = save.match;
      const who = m.kind === 'cpu' ? `CPU（${(cpuLevels[m.level] || cpuLevels[0]).name}）と` : '1台で2人・';
      mnResumeInfo.textContent = `${who}1チーム${g.teamSize}個${m.time ? `・${m.time}分` : ''}・赤${g.scores.red}−${g.scores.white}白`;
    }
    teamBtns.forEach(b => b.classList.toggle('on', b.dataset.team === menuPref.human));
    lvBtns.forEach((b, i) => b.classList.toggle('on', i === menuPref.level));
    sizeBtns.forEach((b, i) => b.classList.toggle('on', i + GB.Config.team.min === menuPref.size));
    timeBtns.forEach(b => b.classList.toggle('on', Number(b.dataset.min) === menuPref.time));
    document.getElementById('ntCreateInfo').textContent = `作った人が赤（先攻）・1チーム${menuPref.size}個`;
  }
  const playing = () => match && match.kind !== 'practice' && game.startedAt !== null && !game.winner;
  // 振っている途中（まだ球を打っていない）なら取り消す。メニューの裏で打たれないように。
  // 画面の切り替え（wipe）を待つ間にも振りは進むので、ボタンを押した瞬間に呼ぶ。CPU の番なら、戻ってから考え直す
  const stopSwing = () => {
    if (behind.swing && !behind.swing.fired) { behind.abort(); cpuJob = null; }
  };
  const openMenu = () => {
    refreshMenu();
    [...teamBtns, ...lvBtns, ...sizeBtns, ...timeBtns].forEach(b => b.classList.remove('pick')); // 光る途中で閉じたときの残り
    // 試合の途中なら「試合にもどる」（1打目の前でも、置き場所や狙いを決めた所へ戻れるように）
    mnBack.hidden = !(match && !game.winner);
    mnBack.textContent = match && match.kind === 'practice' ? 'れんしゅうにもどる' : '試合にもどる';
    setHelp(false);
    closeScoreboard();
    closeResult();
    stopSwing();
    behind.cancel();
    showSetup(null); // いつも1ページ目から
    menuEl.hidden = false;
    window.dispatchEvent(new Event('gb-menu-open')); // 初めてなら遊び方を出す（下の「遊び方」が聞く）
    ads.menuOpened(); // 試合が終わった後なら、広告（2試合に1回まで）
  };
  /** ready：試合を始め直した直後に呼ぶ（通信対戦に戻るとき、部屋の状態に合わせるため） */
  const startMatch = (m, ready, sure = false) => {
    // 試合の途中で新しい試合を始めるときだけ確かめる（押し間違えで試合が消えないように）
    if (!sure && playing()) {
      askConfirm('新しい試合を始めますか？<br>今の試合は消えます', '新しい試合を始める', () => startMatch(m, ready, true));
      return;
    }
    wipe(() => {
      // 通信対戦の部屋から抜ける（同じ部屋で始め直すときを除く）
      if (match && match.kind === 'net' && match.code !== m.code) netEnd(match);
      match = m;
      menuEl.hidden = true;
      restart(); // 「赤1の番！」が出る
      if (ready) ready();
    });
  };
  // メニューは2ページ：1ページ目で遊び方を選び、2ページ目でその設定だけを決める
  const mnHome = document.getElementById('mnHome');
  const mnSetup = document.getElementById('mnSetup');
  const SETUP = {
    cpu: { title: 'CPU と対戦', start: 'CPU と対戦をはじめる' },
    pvp: { title: '1台で2人', start: '1台で2人ではじめる' },
    net: { title: '通信対戦', start: '' },
  };
  let setupKind = null;
  /** kind：'cpu' | 'pvp' | 'net' なら2ページ目、null なら1ページ目 */
  const showSetup = kind => {
    setupKind = kind;
    mnHome.hidden = !!kind;
    mnSetup.hidden = !kind;
    if (kind) {
      mnSetup.dataset.kind = kind;
      document.getElementById('mnSetupTitle').textContent = SETUP[kind].title;
      document.querySelector('#mnStart strong').textContent = SETUP[kind].start;
      ntMsg('');
    }
    menuEl.scrollTop = 0;
  };
  for (const [id, kind] of [['mnGoCpu', 'cpu'], ['mnGoPvp', 'pvp'], ['mnGoNet', 'net']]) {
    document.getElementById(id).addEventListener('click', () => { sound.tap(); showSetup(kind); });
  }
  document.getElementById('mnSetupBack').addEventListener('click', () => { sound.tap(); showSetup(null); });
  document.getElementById('mnStart').addEventListener('click', () => startMatch(setupKind === 'cpu'
    ? { kind: 'cpu', human: menuPref.human, level: menuPref.level, size: menuPref.size, time: menuPref.time }
    : { kind: 'pvp', size: menuPref.size, time: menuPref.time }));
  mnBack.addEventListener('click', () => wipe(() => { menuEl.hidden = true; }));
  document.getElementById('resetBtn').addEventListener('click', () => { stopSwing(); wipe(openMenu); });
  document.getElementById('rsMenu').addEventListener('click', () => wipe(openMenu));
  openMenu(); // タイトルを閉じると、遊び方を選ぶ画面が出ている

  // ===== タイトル画面 =====
  // 開いたときと、メニューの「タイトルへ」で出す。押すと少し大きくなりながら消えて、下のメニューが見える
  const titleEl = document.getElementById('title');
  const closeTitle = () => {
    if (titleEl.hidden || titleEl.classList.contains('leaving')) return;
    titleEl.classList.add('leaving');
    setTimeout(() => {
      titleEl.hidden = true;
      titleEl.classList.remove('leaving');
      if (!menuEl.hidden) window.dispatchEvent(new Event('gb-menu-open')); // メニューが見えたので、初めてなら遊び方を出す
    }, 350);
  };
  titleEl.addEventListener('click', closeTitle);
  titleEl.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') closeTitle(); });
  // 出し直すと、ロゴが跳ねて出る動きもまた最初から始まる
  document.getElementById('mnTitleBtn').addEventListener('click', () => { titleEl.hidden = false; });
  // 打順の一覧が折り返して高さが変わることもあるので、画面の大きさではなくキャンバスの大きさの変化を見る
  new ResizeObserver(() => renderer.resize()).observe(canvas);
  renderer.resize();
  new ResizeObserver(() => minimap.resize()).observe(minimapEl);
  minimap.resize();

  // ===== CPU の番 =====
  // 打つ機会ごとに：考える（「考え中…」）→ スタートなら置き場所へ球を動かす → カメラとキャラが狙う向きへ回る → 振って打つ。
  // 人と同じ打ち方（behind の振り → hit）で打つので、打った後の見え方・知らせは人のときと同じ
  const cpu = new GB.Cpu();
  const cpuThinkEl = document.getElementById('cpuThink');
  const cpuThinkText = document.getElementById('cpuThinkText');
  const cpuMsEl = document.getElementById('cpuMs');
  // 今の打つ機会の進み具合：null（まだ）/ { stage: 'think'|'wait'|'place'|'aim'|'fired', since, frames, plan, firedAt }
  let cpuJob = null;
  // 考えるのは別の流れ（js/cpu-worker.js）で。考えている間も画面が止まらない。
  // 作れない・失敗したときは、今までどおりこの場で考える（その間は画面が止まる）
  let cpuWorker = null;
  let cpuJobId = 0;
  try {
    cpuWorker = new Worker('js/cpu-worker.js');
    cpuWorker.onmessage = e => {
      const { id, plan, ms, error } = e.data;
      const job = cpuJob;
      if (!job || job.id !== id) return; // 試合をやり直した・番が変わったなどで、もう要らない答え
      if (error) { console.warn('CPU worker:', error); job.failed = true; return; }
      job.result = { plan: plan && { ...plan, target: plan.target == null ? null : game.balls[plan.target] }, ms };
    };
    cpuWorker.onerror = e => {
      console.warn('CPU worker を使わずに考えます:', e.message);
      cpuWorker = null;
      if (cpuJob && cpuJob.stage === 'wait') cpuJob.failed = true;
    };
  } catch { cpuWorker = null; }
  // ⏩ 早送り：押すたびにオン・オフ（覚えておく）。オンなら CPU の番の待ちを縮め、転がり・カメラ・振りを速くする
  const CPU_FAST_KEY = 'gb.cpuFast';
  const cpuFastBtn = document.getElementById('cpuFastBtn');
  let cpuFast = localStorage.getItem(CPU_FAST_KEY) === 'on';
  const showCpuFast = () => cpuFastBtn.setAttribute('aria-pressed', String(cpuFast));
  showCpuFast();
  cpuFastBtn.addEventListener('click', () => {
    cpuFast = !cpuFast;
    try { localStorage.setItem(CPU_FAST_KEY, cpuFast ? 'on' : 'off'); } catch { /* 保存できない端末 */ }
    showCpuFast();
    sound.tap();
  });
  /** 今のフレームを何倍速で進めるか（CPU の番で早送りオンのときだけ速い） */
  const speedNow = () => cpuFast && mode === 'play' && !game.winner && isCpuBall(game.currentBall)
    && menuEl.hidden && scoreboard.hidden ? GB.Config.cpu.fast.physics : 1;
  const updateCpu = frameDt => {
    const mine = !game.winner && isCpuBall(game.currentBall);
    behind.cpu = mine;
    if (!mine) { cpuJob = null; cpuThinkEl.hidden = true; return; }
    if (!game.canShoot()) { cpuJob = null; return; } // 転がっている間。止まったら考え直す
    const now = performance.now();
    if (!cpuJob) {
      cpuJob = { stage: 'think', since: now, frames: 0, plan: null, firedAt: 0 };
      cpuThinkText.textContent = '🤖 CPU 考え中…';
      cpuThinkEl.classList.add('thinking');
      cpuMsEl.textContent = '';
    }
    cpuThinkEl.hidden = mode !== 'play';
    // 地図・メニュー・スコアボードを開いている間は待つ（戻ると続きから）
    if (mode !== 'play' || !menuEl.hidden || !scoreboard.hidden || !howtoEl.hidden) return;
    const job = cpuJob;
    const cfg = GB.Config.cpu;

    if (job.stage === 'think' && cpuWorker && !job.sync) {
      // 別の流れに考えてもらい、答えが来るまで待つ（画面は動いたまま）
      job.id = ++cpuJobId;
      job.stage = 'wait';
      cpuWorker.postMessage({ id: job.id, state: GB.Cpu.pack(game), level: match.level });
      return;
    }
    if (job.stage === 'wait') {
      if (job.failed) { job.stage = 'think'; job.sync = true; job.frames = 3; return; } // 次のフレームでこの場で考える
      if (!job.result) return;
    } else if (job.stage === 'think') {
      // 「考え中…」が画面に出てから考える（この場で考えている間は画面が止まるため）
      if (++job.frames < 3) return;
      job.result = { plan: cpu.plan(game, match.level), ms: cpu.lastMs || 0 };
    }
    if (job.stage === 'think' || job.stage === 'wait') {
      job.plan = job.result.plan
        || { type: 'shoot', ang: behind.cam ? behind.cam.ang : 0, power: 0.3, placeX: null, target: null }; // 念のため
      cpuThinkEl.classList.remove('thinking');
      cpuThinkText.textContent = `🤖 CPU（${cfg.levels[match.level].name}）`;
      if (cfg.showThinkMs) cpuMsEl.textContent = `考えた時間 ${(job.result.ms / 1000).toFixed(2)}秒`;
      if (job.plan.type === 'spark' && job.plan.target) game.chooseSpark(job.plan.target);
      job.stage = game.entering && job.plan.placeX != null ? 'place' : 'aim';
      if (job.stage === 'aim') placing = false;
      return;
    }
    if (job.stage === 'place') {
      // 置き場所まで球を少しずつ動かす（人が ◀ ▶ を押したときと同じ見え方）
      const b = game.currentBall;
      const dx = job.plan.placeX - b.x;
      const x0 = b.x;
      const step = 1.5 * frameDt * (cpuFast ? cfg.fast.place : 1);
      if (Math.abs(dx) > 0.005) game.slideStart(Math.sign(dx) * Math.min(Math.abs(dx), step));
      if (Math.abs(dx) <= 0.005 || b.x === x0) { placing = false; job.stage = 'aim'; }
      return;
    }
    if (job.stage === 'aim') {
      behind.userAng = job.plan.ang;
      const da = behind.cam ? Math.atan2(Math.sin(job.plan.ang - behind.cam.ang), Math.cos(job.plan.ang - behind.cam.ang)) : 0;
      const turned = behind.arrived(game) && Math.abs(da) < 0.01;
      // 最低 turnMinMs は待つ。カメラが回りきらなくても turnMaxMs で打つ（向きは決めた向きのまま）。早送りなら短く
      const minMs = cpuFast ? cfg.fast.turnMinMs : cfg.turnMinMs;
      const maxMs = cpuFast ? cfg.fast.turnMaxMs : cfg.turnMaxMs;
      if (now - job.since < minMs || (!turned && now - job.since < maxMs)) return;
      behind.cpuFire(job.plan.power, job.plan.ang);
      job.stage = 'fired';
      job.firedAt = now;
      return;
    }
    // 打ったのに球が動かなかったとき（念のため）：考え直す
    if (job.stage === 'fired' && !behind.swing && now - job.firedAt > 1500) cpuJob = null;
  };

  // ===== 通信対戦 =====
  // 1人が部屋を作り（赤・先攻）、もう1人が6桁の番号で入る（白・後攻）。通信は js/net.js（Firebase）。
  // 自分の番：打った瞬間に「どの球をどこからどの速さで」を送り、止まったら全部の球の状態を送る。
  // 相手の番：CPU の番と同じ見せ方（カメラが回る → 振って打つ）で再生し、打った瞬間に速さを送られた値にそろえ、
  //   止まったら送られた状態と比べて、違えば合わせる（端末ごとの計算のわずかな差で、ずれることがあるため）
  const net = new GB.Net();
  const netDlg = document.getElementById('netDlg');
  const ntMsgEl = document.getElementById('ntMsg');
  const ntCode = document.getElementById('ntCode');
  let netSeq = 0;          // 次の打ち方の番号（両方の端末で同じに数える）
  let netSent = null;      // 自分が打って、止まった後の状態をまだ送っていない打ち方の番号
  let netJob = null;       // 相手の打ち方を再生している途中 { seq, stage, since, move }
  let netOverride = null;  // 再生で打った瞬間に、送られてきた位置・速さにそろえる打ち方
  let netRoom = null;      // 受け取った部屋のデータ
  let netWaiting = null;   // 部屋を作って相手を待っている間の部屋番号
  let netBusy = false;     // 作る・入るの通信中（ボタンの二度押しを防ぐ）
  let netHbTimer = null;   // 自分が「つながっている」を書き込む間隔
  let netHbVal = null, netHbSeen = 0; // 相手の「つながっている」の値と、それが変わった時刻
  let netGone = false;     // 相手が抜けた
  let netChain = Promise.resolve(); // 送る順番を守るためのつなぎ
  let netRedo = null;      // 戻ったとき：自分が打ったが止まった後の状態を送れていなかった打ち方 { seq, move }
  const NET_HB_MS = 5000, NET_QUIET_MS = 20000;

  const ntMsg = (t, ok = false) => { ntMsgEl.textContent = t; ntMsgEl.classList.toggle('ok', ok); };
  const netErrText = e => e && e.reason ? e.message
    : !navigator.onLine ? 'インターネットにつながっていません'
      : e && (e.status === 401 || e.status === 403) ? '通信対戦の準備ができていません（設定を確かめてください）'
        : 'うまくつながりませんでした。少ししてからもう一度';
  /** 送る（失敗したら少し待って何回かやり直す。順番は守る） */
  const netSend = fn => {
    netChain = netChain.then(async () => {
      for (let i = 0; i < 6; i++) {
        try { await fn(); return; } catch (e) {
          if (e && (e.status === 401 || e.status === 403)) { console.warn('net:', e.message); return; }
          await new Promise(r => setTimeout(r, 500 * (i + 1)));
        }
      }
      console.warn('net: 送れませんでした');
    });
  };

  /** 待っている部屋をやめる（相手がまだ入っていなければ部屋を消す） */
  const cancelWaiting = () => {
    if (!netWaiting) return;
    const code = netWaiting;
    netWaiting = null;
    net.stop();
    net.removeRoom(code);
  };
  // 待ち画面の「やめる」「×」・外側：部屋をやめてメニューの2ページ目に戻る
  const closeNet = () => { cancelWaiting(); netDlg.hidden = true; ntMsg(''); };
  document.getElementById('ntClose').addEventListener('click', () => { sound.tap(); closeNet(); });
  document.getElementById('ntCancel').addEventListener('click', () => { sound.tap(); closeNet(); });
  netDlg.addEventListener('click', e => { if (e.target === netDlg) closeNet(); });

  document.getElementById('ntCreate').addEventListener('click', async () => {
    if (netBusy) return;
    netBusy = true;
    sound.tap();
    ntMsg('部屋を作っています…', true);
    try {
      const code = await net.createRoom(menuPref.size);
      netWaiting = code;
      document.getElementById('ntShowCode').textContent = code;
      showNetStep(false);
      netDlg.hidden = false; // 番号を見せて相手を待つ
      ntMsg('');
      await net.listen(code, onNetRoom);
    } catch (e) {
      console.warn('net:', e);
      ntMsg(netErrText(e));
    } finally { netBusy = false; }
  });
  const joinNet = async () => {
    if (netBusy) return;
    const code = ntCode.value.replace(/\D/g, '');
    if (code.length !== 6) { ntMsg('部屋番号は6けたの数字です'); return; }
    netBusy = true;
    sound.tap();
    ntMsg('つないでいます…', true);
    try {
      const room = await net.joinRoom(code);
      await net.listen(code, onNetRoom);
      beginNet({ kind: 'net', code, role: 'guest', me: 'white', size: room.size, time: 0 });
    } catch (e) {
      console.warn('net:', e);
      ntMsg(netErrText(e));
    } finally { netBusy = false; }
  };
  document.getElementById('ntJoin').addEventListener('click', joinNet);
  ntCode.addEventListener('keydown', e => { if (e.key === 'Enter') joinNet(); });

  /** 2人そろったので試合を始める。ready は通信対戦に戻るとき（startMatch と同じ） */
  const beginNet = (m, ready) => {
    netDlg.hidden = true;
    netSeq = 0;
    netSent = null;
    netJob = null;
    netOverride = null;
    netRedo = null;
    netGone = false;
    netHbVal = null;
    netHbSeen = performance.now();
    clearInterval(netHbTimer);
    net.heartbeat(m.role);
    netHbTimer = setInterval(() => net.heartbeat(m.role), NET_HB_MS);
    try { localStorage.setItem(NET_SAVE_KEY, JSON.stringify({ code: m.code, role: m.role, me: m.me, size: m.size })); } catch { /* 保存できない端末 */ }
    startMatch(m, ready);
  };

  // 通信対戦の途中で閉じたあと、開き直してメニューが出たら「もどりますか？」と聞く（1回だけ）
  const ntWait = document.getElementById('ntWait');
  const ntRejoin = document.getElementById('ntRejoin');
  const ntRejoinInfo = document.getElementById('ntRejoinInfo');
  const ntRejoinGo = document.getElementById('ntRejoinGo');
  const ntRejoinQuit = document.getElementById('ntRejoinQuit');
  /** 待ち画面と「もどりますか？」の、どちらを出すか */
  const showNetStep = rejoin => {
    ntWait.hidden = rejoin;
    ntRejoin.hidden = !rejoin;
    document.getElementById('ntHead').textContent = rejoin ? '試合のつづき' : '通信対戦';
  };
  let rejoinAsked = false;
  window.addEventListener('gb-menu-open', () => {
    const s = loadNetSave();
    if (rejoinAsked || !s || playing() || netWaiting) return;
    rejoinAsked = true;
    showNetStep(true);
    ntRejoinInfo.textContent = `部屋 ${s.code}・あなたは${s.me === 'red' ? '赤' : '白'}`;
    ntRejoinGo.hidden = false;
    document.getElementById('ntRejoinAsk').hidden = false;
    ntRejoinQuit.textContent = 'やめる（試合を終わる）';
    ntMsg('');
    netDlg.hidden = false;
  });
  // やめる：相手に「抜けた」と伝えて終わる（戻れないと分かったあとは、閉じるだけ）
  ntRejoinQuit.addEventListener('click', () => {
    if (netBusy) return;
    sound.tap();
    const s = loadNetSave();
    localStorage.removeItem(NET_SAVE_KEY);
    if (s && !ntRejoinGo.hidden) net.ensureToken().then(() => net.req('PUT', `rooms/${s.code}/left`, s.role)).catch(() => {});
    netDlg.hidden = true;
    ntMsg('');
  });
  // もどる：部屋がまだあり相手も抜けていなければ、最後に止まった後の状態から続ける
  ntRejoinGo.addEventListener('click', async () => {
    const s = loadNetSave();
    if (!s || netBusy || playing()) { netDlg.hidden = true; return; }
    netBusy = true;
    sound.tap();
    ntRejoinInfo.textContent = 'つないでいます…';
    // 戻れない：理由を出して、「とじる」だけにする
    const fail = text => {
      localStorage.removeItem(NET_SAVE_KEY);
      ntRejoinInfo.textContent = text;
      ntRejoinGo.hidden = true;
      document.getElementById('ntRejoinAsk').hidden = true;
      ntRejoinQuit.textContent = 'とじる';
    };
    try {
      await net.ensureToken();
      const room = await net.req('GET', `rooms/${s.code}`);
      const other = s.role === 'host' ? 'guest' : 'host';
      if (!room || room[s.role] !== net.uid) { fail('その試合はもう終わっています'); return; }
      if (room.left) { net.removeRoom(s.code); fail('相手が抜けたので、試合は終わりました'); return; }
      if (!room[other]) { net.removeRoom(s.code); fail('その試合はもう終わっています'); return; }
      // 最後に「止まった後の状態」がある打ち方と、その次（まだ止まっていない打ち方）
      const moves = room.moves || {};
      let last = -1;
      while (moves[GB.Net.moveKey(last + 1)] && moves[GB.Net.moveKey(last + 1)].after) last++;
      const state = last >= 0 ? moves[GB.Net.moveKey(last)].after : null;
      if (state && state.winner) { net.removeRoom(s.code); fail('その試合はもう終わっています'); return; }
      const pending = moves[GB.Net.moveKey(last + 1)] || null;
      await net.listen(s.code, onNetRoom);
      const m = { kind: 'net', code: s.code, role: s.role, me: s.me, size: room.size, time: 0 };
      beginNet(m, () => {
        if (state) {
          GB.Net.applyState(game, state);
          if (game.startedAt === null) game.startedAt = performance.now();
        }
        netSeq = last + 1;
        // 自分が打って、止まる前に閉じていた：こちらでもう一度転がして、止まった後の状態を送る
        if (pending && game.balls[pending.b] && game.balls[pending.b].team === s.me) netRedo = { seq: last + 1, move: pending };
        statusEl.textContent = turnMessage();
      });
    } catch (e) {
      console.warn('net:', e);
      ntRejoinInfo.textContent = netErrText(e);
    } finally { netBusy = false; }
  });
  /** 通信対戦をやめる：試合が終わっていたか相手が抜けていたら部屋を消し、そうでなければ「抜けた」と書く */
  const netEnd = m => {
    clearInterval(netHbTimer);
    netHbTimer = null;
    netJob = null;
    netOverride = null;
    netSent = null;
    netRedo = null;
    localStorage.removeItem(NET_SAVE_KEY);
    const done = !!game.winner || netGone;
    net.stop();
    if (done) net.removeRoom(m.code);
    else net.leave(m.role);
    netRoom = null;
  };

  /** 部屋のデータが変わった（受信） */
  function onNetRoom(room) {
    netRoom = room;
    // 部屋を作って待っている：相手が入ったら始める
    if (netWaiting && room && room.guest) {
      const code = netWaiting;
      netWaiting = null;
      beginNet({ kind: 'net', code, role: 'host', me: 'red', size: room.size, time: 0 });
      return;
    }
    if (!match || match.kind !== 'net' || net.code !== match.code) return;
    const other = match.role === 'host' ? 'guest' : 'host';
    const hb = room && room.hb && room.hb[other];
    if (hb !== netHbVal) { netHbVal = hb; netHbSeen = performance.now(); }
    // 相手が抜けた・部屋が消えた（試合が終わった後は知らせない）
    if (!netGone && !game.winner && (!room || room.left === other)) {
      netGone = true;
      announce('相手が抜けました', 'bad', '試合を終わります', true);
      setTimeout(() => {
        if (!(match && match.kind === 'net' && netGone)) return;
        netEnd(match); // 部屋を片付ける
        match = null;  // 「試合にもどる」は出さない
        wipe(openMenu);
      }, 2600);
    }
  }
  const netMoveAt = seq => netRoom && netRoom.moves && netRoom.moves[GB.Net.moveKey(seq)];

  // 自分が打った：送る。相手の打ち方の再生で打った：送られてきた位置・速さにそろえる
  const isNetMine = ball => !!match && match.kind === 'net' && ball.team === match.me && !netJob && !netRedo;
  game.on('shot', ({ ball }) => {
    if (netOverride && netOverride.move.k === 's') {
      const m = netOverride.move;
      ball.x = ball.prevX = m.x;
      ball.y = ball.prevY = m.y;
      ball.vx = m.vx;
      ball.vy = m.vy;
      netOverride = null;
      return;
    }
    if (!isNetMine(ball)) return;
    const seq = netSeq++;
    netSent = seq;
    const move = { k: 's', b: game.balls.indexOf(ball), x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy };
    netSend(() => net.sendMove(seq, move));
  });
  game.on('spark', ({ ball, target }) => {
    if (netOverride && netOverride.move.k === 'k') {
      const m = netOverride.move;
      target.x = target.prevX = m.x;
      target.y = target.prevY = m.y;
      target.vx = m.vx;
      target.vy = m.vy;
      netOverride = null;
      return;
    }
    if (!isNetMine(ball)) return;
    const seq = netSeq++;
    netSent = seq;
    const move = { k: 'k', b: game.balls.indexOf(ball), t: game.balls.indexOf(target), x: target.x, y: target.y, vx: target.vx, vy: target.vy };
    netSend(() => net.sendMove(seq, move));
  });
  // 自分の打った球が止まった：止まった後の状態を送る（番の切り替え・勝敗もすんだ後）
  game.on('settled', () => {
    if (netSent === null || !match || match.kind !== 'net') return;
    const seq = netSent;
    netSent = null;
    const after = GB.Net.pack(game);
    netSend(() => net.sendAfter(seq, after));
  });

  /** 毎フレーム：相手の番の札、相手の打ち方の再生 */
  const updateNet = frameDt => {
    if (!match || match.kind !== 'net') { cpuThinkEl.classList.remove('remote'); return; }
    const remote = !game.winner && isRemoteBall(game.currentBall);
    const busy = remote || !!netJob || !!netRedo; // 再生が終わって状態を合わせるまでは、自分の番でも打てない
    behind.cpu = busy;
    cpuThinkEl.classList.add('remote');
    cpuThinkEl.hidden = mode !== 'play' || !busy || netGone;
    if (busy) {
      const quiet = performance.now() - netHbSeen > NET_QUIET_MS;
      const waiting = !netJob || netJob.stage === 'after';
      cpuThinkText.textContent = netJob && netJob.mine ? '📡 さっきの1打を送り直しています'
        : quiet ? '📡 相手の通信が切れています…'
        : waiting ? '📡 相手の番…' : '📡 相手が打っています';
      cpuThinkEl.classList.toggle('thinking', waiting || quiet);
      cpuMsEl.textContent = '';
    }
    // 地図・メニュー・スコアボードなどを開いている間は再生を待つ（戻ると続きから）
    if (mode !== 'play' || !menuEl.hidden || !scoreboard.hidden || !howtoEl.hidden || netGone) return;
    const now = performance.now();
    if (!netJob && netRedo) {
      // 戻ったとき：止まる前に閉じた自分の1打を、同じ速さでもう一度転がす
      if (!game.canShoot()) return;
      netJob = { seq: netRedo.seq, stage: 'start', since: now, move: netRedo.move, mine: true };
      netRedo = null;
    }
    if (!netJob) {
      if (!remote || !game.canShoot()) return;
      const move = netMoveAt(netSeq);
      if (!move) return; // まだ打っていない
      netJob = { seq: netSeq, stage: 'start', since: now, move };
    }
    const job = netJob;
    const m = job.move;
    const ang = Math.atan2(m.vy, m.vx);
    const power = Math.min(Math.hypot(m.vx, m.vy) / GB.Config.shot.maxSpeed, 1);
    if (job.stage === 'start') {
      if (m.k === 'k' && game.balls[m.t]) game.chooseSpark(game.balls[m.t]);
      job.stage = m.k === 's' && game.entering && Math.abs(m.x - game.currentBall.x) > 0.005 ? 'place' : 'aim';
      if (job.stage === 'aim') placing = false;
      return;
    }
    if (job.stage === 'place') {
      // 置き場所まで球を少しずつ動かす（CPU の番と同じ見え方）
      const b = game.currentBall;
      const dx = m.x - b.x;
      const x0 = b.x;
      if (Math.abs(dx) > 0.005) game.slideStart(Math.sign(dx) * Math.min(Math.abs(dx), 1.5 * frameDt));
      if (Math.abs(dx) <= 0.005 || b.x === x0) { placing = false; job.stage = 'aim'; job.since = now; }
      return;
    }
    if (job.stage === 'aim') {
      behind.userAng = ang;
      const da = behind.cam ? Math.atan2(Math.sin(ang - behind.cam.ang), Math.cos(ang - behind.cam.ang)) : 0;
      const turned = behind.arrived(game) && Math.abs(da) < 0.01;
      const cfg = GB.Config.cpu;
      if (now - job.since < cfg.turnMinMs || (!turned && now - job.since < cfg.turnMaxMs)) return;
      netOverride = job;
      behind.cpuFire(power, ang);
      job.stage = 'fired';
      job.firedAt = now;
      return;
    }
    if (job.stage === 'fired') {
      // 振りが終わって打ち、球が止まるのを待つ。振っても打てなかったとき（念のため）は、直接打つ
      if (netOverride && !behind.swing && now - job.firedAt > 1500) {
        const L = power * GB.Config.shot.maxDrag;
        const dx = -Math.cos(ang) * L, dy = -Math.sin(ang) * L;
        if (game.phase === 'spark') game.spark(dx, dy); else game.shoot(dx, dy);
        netOverride = null;
      }
      if (netOverride || behind.swing || !game.isSettled) return;
      job.stage = 'after';
      return;
    }
    if (job.stage === 'after' && job.mine) {
      const seq = job.seq, after = GB.Net.pack(game);
      netSend(() => net.sendAfter(seq, after));
      netSeq = seq + 1;
      netJob = null;
      return;
    }
    if (job.stage === 'after') {
      const done = netMoveAt(job.seq);
      const after = done && done.after;
      if (!after) return; // 相手の画面で、まだ止まっていない
      if (!GB.Net.same(game, after)) GB.Net.applyState(game, after);
      netSeq = job.seq + 1;
      netJob = null;
    }
  };

  // ===== 遊び方（5枚を横にめくる） =====
  // メニューの「遊び方」と「？」の「遊び方を見る」から開く。指で横にめくるか、つぎへ／もどる。
  // 一度開いたら覚えておき、メニューのボタンを目立たせるのをやめる
  const HOWTO_KEY = 'gb.howto';
  const howtoEl = document.getElementById('howto');
  const htPages = document.getElementById('htPages');
  const htPrev = document.getElementById('htPrev');
  const htNext = document.getElementById('htNext');
  const htCount = document.getElementById('htCount');
  const htDots = [...document.querySelectorAll('#htDots i')];
  const htTotal = htPages.children.length;
  const mnHowto = document.getElementById('mnHowto');
  const showHowtoNew = () => mnHowto.classList.toggle('new', localStorage.getItem(HOWTO_KEY) !== 'seen');
  showHowtoNew();
  let htIndex = 0;
  const htShow = i => {
    htIndex = Math.min(Math.max(i, 0), htTotal - 1);
    htCount.textContent = `${htIndex + 1} / ${htTotal}`;
    htDots.forEach((d, k) => d.classList.toggle('on', k === htIndex));
    htPrev.disabled = htIndex === 0;
    htNext.textContent = htIndex === htTotal - 1 ? 'とじる' : 'つぎへ';
  };
  const htGo = i => htPages.scrollTo({ left: htPages.clientWidth * i, behavior: 'smooth' });
  htPages.addEventListener('scroll', () => {
    const i = Math.round(htPages.scrollLeft / Math.max(htPages.clientWidth, 1));
    if (i !== htIndex) htShow(i);
  }, { passive: true });
  const openHowto = () => {
    howtoEl.hidden = false;
    htPages.scrollLeft = 0;
    htShow(0);
    try { localStorage.setItem(HOWTO_KEY, 'seen'); } catch { /* 保存できない端末 */ }
    showHowtoNew();
    sound.tap();
    htNext.focus();
  };
  const closeHowto = () => { howtoEl.hidden = true; };
  // 初めてメニューを開いたときは、遊び方の1枚目を自動で出す（ボタンが下の方で見つけにくいため）
  window.addEventListener('gb-menu-open', () => { if (localStorage.getItem(HOWTO_KEY) !== 'seen') openHowto(); });
  mnHowto.addEventListener('click', openHowto);
  document.getElementById('howtoHelpBtn').addEventListener('click', () => { setHelp(false); openHowto(); });
  document.getElementById('htClose').addEventListener('click', () => { sound.tap(); closeHowto(); });
  htPrev.addEventListener('click', () => { sound.tap(); htGo(htIndex - 1); });
  htNext.addEventListener('click', () => {
    sound.tap();
    if (htIndex === htTotal - 1) closeHowto();
    else htGo(htIndex + 1);
  });
  howtoEl.addEventListener('click', e => { if (e.target === howtoEl) closeHowto(); }); // 外側を押すと閉じる
  document.addEventListener('keydown', e => {
    if (howtoEl.hidden) return;
    if (e.key === 'Escape') closeHowto();
    else if (e.key === 'ArrowRight') htGo(htIndex + 1);
    else if (e.key === 'ArrowLeft') htGo(htIndex - 1);
  });

  // ===== 初めて打つときの指の案内 =====
  // 人が打てるときに、球の上で「下へ引く → 上へはじく」を指の絵で繰り返して見せる。
  // 人が1回打てたら出さない（覚えておく）。「？」の「指の案内をもう一度」で戻せる
  const COACH_KEY = 'gb.coach';
  const coachEl = document.getElementById('coach');
  let coachDone = localStorage.getItem(COACH_KEY) === 'done';
  game.on('shot', ({ ball }) => {
    if (coachDone || isCpuBall(ball) || isRemoteBall(ball)) return;
    coachDone = true;
    try { localStorage.setItem(COACH_KEY, 'done'); } catch { /* 保存できない端末 */ }
  });
  document.getElementById('coachAgainBtn').addEventListener('click', () => {
    coachDone = false;
    try { localStorage.removeItem(COACH_KEY); } catch { /* 保存できない端末 */ }
    setHelp(false);
    sound.tap();
  });
  const updateCoach = showBehind => {
    const bs = behind.ballScreen;
    // 触っている間・振っている間・知らせやカードが出ている間は消す（指の操作のじゃまをしない）
    const show = !coachDone && showBehind && !!bs && !behind.cpu && !behind.placing && !behind.picking
      && !behind.drag && !behind.swing && game.canShoot() && behind.arrived(game)
      && menuEl.hidden && scoreboard.hidden && handoffEl.hidden && howtoEl.hidden && !annTimer;
    coachEl.hidden = !show;
    if (show) {
      coachEl.style.left = `${bs.x}px`;
      coachEl.style.top = `${bs.y}px`;
    }
  };

  // 固定タイムステップのゲームループ
  const dt = GB.Config.physics.fixedDt;
  let last = performance.now();
  let acc = 0;

  let wasMoving = false;

  // ===== 時間の上限 =====
  // 残り時間（試合の時計）と、打つまでの持ち時間（shotClock 秒）。どちらもミニマップの下に出す。
  // 試合の時計は、メニューを開いている間とアプリを裏に回している間は止める（startedAt をずらす）。
  // 持ち時間は、打てるようになったら shotClock 秒から数え、知らせ・こうたい・スコアボード・振っている間は止める
  const clockEl = document.getElementById('clock');
  const clockMatch = document.getElementById('clockMatch');
  const clockShot = document.getElementById('clockShot');
  let shotLeft = 0, wasCan = false, lastTick = 0, hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = performance.now(); return; }
    if (hiddenAt && game.startedAt !== null && !game.winner) game.startedAt += performance.now() - hiddenAt;
    hiddenAt = 0;
  });
  game.on('timeup', () => toast('時間切れ', 'bad', '後攻の番まで打って、点数で勝負', 3500));
  game.on('timeout', ({ ball }) => { sound.bad(); toast(`${game.ballName(ball)} 打撃終了`, 'bad', `${GB.Config.match.shotClock}秒たった`, 3500); });
  const updateClock = frameDt => {
    const limited = game.timeLimit > 0 && match && mode === 'play' && !game.winner;
    clockEl.hidden = !limited;
    if (!limited) { wasCan = false; return; }
    if (game.startedAt !== null && !menuEl.hidden) game.startedAt += frameDt * 1000; // メニューの間は止める
    const can = game.canShoot() && menuEl.hidden;
    if (can && !wasCan) { shotLeft = GB.Config.match.shotClock; lastTick = 0; }
    wasCan = can;
    const paused = !scoreboard.hidden || !handoffEl.hidden || !howtoEl.hidden || annTimer || (behind.swing && !behind.swing.fired);
    if (can && !paused) {
      shotLeft -= frameDt;
      const sec = Math.ceil(shotLeft);
      if (sec <= 5 && sec > 0 && sec !== lastTick) { lastTick = sec; sound.tap(); } // 残り5秒から音で知らせる
      if (shotLeft <= 0) { behind.abort(); cpuJob = null; placing = false; game.forfeitShot(); wasCan = false; }
    }
    const left = game.timeLeft();
    const m = Math.floor(left / 60), s = Math.floor(left % 60);
    clockMatch.textContent = game.finalTurn || left <= 0 ? '時間切れ・この番まで' : `残り ${m}:${String(s).padStart(2, '0')}`;
    clockShot.textContent = can ? `⏱${Math.max(0, Math.ceil(shotLeft))}` : '';
    clockShot.hidden = !can;
    clockEl.classList.toggle('hurry', can && shotLeft <= 5);
    clockEl.style.top = minimapEl.hidden ? '10px' : `${minimapEl.offsetTop + minimapEl.offsetHeight + 6}px`;
  };

  function loop(now) {
    const frameDt = Math.min((now - last) / 1000, 0.25);
    // 早送りなら、同じ刻み（dt）で回数だけ増やす（転がった先は等速と同じ）
    const speed = speedNow();
    const simDt = frameDt * speed;
    acc += simDt;
    last = now;
    while (acc >= dt) {
      game.update(dt);
      acc -= dt;
    }

    // カメラ追従：打った瞬間に追従を再開し、動いている間も止まった後も
    // 「現在のボール」（止まった後は次に打つボール）を追いかける
    const moving = !game.isSettled;
    if (moving && !wasMoving) renderer.resumeFollow();
    wasMoving = moving;
    const b = game.currentBall;
    renderer.follow(b.x, b.y);
    renderer.updateCamera(simDt);

    const rolling = !game.isSettled && !behind.isHolding();
    // 試合が終わったら、全部の球が見える上からの図にする
    const showBehind = mode === 'play' && !game.winner && (!rolling || rollPref === 'chase');
    behind.active = showBehind;
    behind.chase = rollPref === 'chase';
    updateCpu(frameDt);
    updateNet(frameDt);
    behind.placing = placing && game.entering && game.canShoot();
    placeBar.hidden = !(showBehind && behind.placing && !behind.cpu); // CPU の番は人が置き場所を動かせない
    input.enabled = !showBehind; // 上からの画面では拡大・移動だけできる
    rollBtn.hidden = !(mode === 'play' && !game.isSettled);
    behind.update(game, simDt); // カメラが回る・振る速さも早送りに合わせる
    updateAimUi(showBehind);
    if (showBehind) behind.draw(game);
    else renderer.draw(game);
    updateCoach(showBehind);
    // 演出は今の視点の上に重ねる（後ろからは遠近をつけ、上からは高さを少し上へずらして見せる）
    effects.draw(renderer.ctx, showBehind
      ? (x, y, z) => { const p = behind.project(x, y, z); return p && { x: p.x, y: p.y, k: behind.focal / p.d }; }
      : (x, y, z) => renderer.project(x, y, z), // 回して描いているときも本当の画面の点を返す
    showBehind ? 1 : Math.max(1, 40 / renderer.scale));
    minimapEl.hidden = !showBehind; // 上からの画面のときは、ミニマップは要らない
    if (showBehind) drawMinimap();
    if (!scoreboard.hidden) refreshTime();
    updateClock(frameDt);
    if (practice) pcBall.disabled = !game.isSettled; // 転がっている間は移れない
    if (practice) practiceCard.style.top = minimapEl.hidden ? '10px' : `${minimapEl.offsetTop + minimapEl.offsetHeight + 6}px`;
    // 曲：タイトルとメニューは title、試合とれんしゅう（途中でメニューを開いたときも）は game
    sound.setScene(!titleEl.hidden || (!menuEl.hidden && !playing()) ? 'title' : 'game');
    if (toastEl.firstChild) placeToast(); // 上の列の位置が決まった後に、小さな札をその下へ
    // 練習のカードの下に、狙う先（ゲートと番号）が見えるようにする
    behind.topSafe = practice && !practiceCard.hidden ? practiceCard.offsetTop + practiceCard.offsetHeight + 64 : 0;
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
