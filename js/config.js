// ゲーム全体の設定値。単位はメートル・秒（実寸ベース）。
// 座標系：左上が原点、x は右向き、y は下向き。コート内側（インサイドライン）が (0,0)〜(20,15)。
//   第1ライン = 右辺 / 第2ライン = 上辺 / 第3ライン = 左辺 / 第4ライン = 下辺
//   第1コーナー = 右下 / 第2コーナー = 右上
window.GB = window.GB || {};

GB.Config = {
  court: {
    width: 20,         // インサイドライン 横20m
    height: 15,        //                 縦15m
    outfield: 1.0,     // 外野の幅（アウトサイドラインまで）
    lineWidth: 0.05,   // ライン幅 5cm
    reentryBack: 0.1,  // アウトボールの打ち入れ：出た地点からラインの外側へ何m下がった所に置くか（球の中心）
  },
  ball: {
    radius: 0.0375,    // 直径7.5cm
    restitution: 0.85, // ボール同士の反発係数
    // 当てた後の前への転がり：転がっていた球は前向きに回っているので、当たって止まりかけても前へ転がり出す。
    // 当たる前の速さへ、失った分のこの割合だけ戻す（2/7 ≒ 0.29 が本物の球の計算。ユーザー決定）。0 = 前へ出ない
    follow: 2 / 7,
  },
  physics: {
    friction: 1.5,     // 減速度 (m/s^2)
    restitution: 0,    // 外周（アウトサイドライン）での反発係数。0 = 跳ね返らずそこで止まる（コートに戻ってこない）
    stopSpeed: 0.02,   // この速度未満で停止扱い
    fixedDt: 1 / 1000, // 物理更新の固定ステップ（小さな柱をすり抜けないよう細かく）
  },
  shot: {
    maxDrag: 4,        // game.shoot に渡す引っ張りベクトルの最大長 (m)
    maxSpeed: 12,      // 最大初速 (m/s)
    minDrag: 0.02,     // game.shoot / spark はこれより短い引っ張りベクトルでは打たない (m)。約1mm 転がる強さ。後ろからの一番弱い打撃（約2cm）より小さく
    topMinDragPx: 4,   // 上からの画面で、これより短く引いただけなら打たない (px)。指が少し触れただけで打たないように
    // 操作感はズーム倍率に関係なく一定にするため画面px基準
    grabRadiusPx: 40,  // ボールをつかめる範囲 (px)
    maxDragPx: 160,    // この長さ引っ張ると最大の強さ (px)
    turnRadPerPx: 0.0025, // 後ろからの視点で、左右に 1px ドラッグしたときに向きが変わる量（ラジアン）
    turnDeadPx: 8,        // 後ろからの視点で、左右にこれだけ動くまでは向きを変えない (px)。触っただけで狙いがずれないように
    // 後ろからの視点の打ち方：下へ引いて強さを決め、上へはじいて打つ
    pullMaxPx: 200,       // この長さ下へ引くと一番強い (px)。ただし画面が低いときは下の割合まで縮める
    pullMaxFrac: 0.2,     // 一番強く引く長さは、画面の高さのこの割合まで（球の下に引ける余白が狭いため）
    pullMaxDist: 25,      // 一番強く引いたときに転がる距離の目安 (m)。引いた長さと距離が比例する（段階がないときの値）
    // 強さの段階（ユーザー決定）：一番強く引いたときの距離 maxDist が段階ごとに違う。
    // view は視点（0 = 普段の後ろから、1 = 一番高く見下ろす）。狙いを選ぶと、距離に合う段階を自動で選ぶ
    levels: [
      { name: 'ちょっと', maxDist: 1, view: 1 },
      { name: 'ふつう', maxDist: 6, view: 0.25 },
      { name: 'つよい', maxDist: 25, view: 0 },
    ],
    levelMargin: 1.3,     // 自動で選ぶとき、狙いまでの距離のこの倍まで届く段階のうち一番弱いものにする
    pullMin: 0.02,        // これより短く引いただけなら打たない（引いた長さ / pullMaxPx）
    flickWindowMs: 90,    // 離す直前の何msの指の動きで速さを測るか
    flickMinSpeed: 0.25,  // これより遅い上向きの動きは、はじいたことにしない (px/ms)。ゆっくりでも打てるよう低め
    flickLockSpeed: 0.35, // これより速く上へ動いたら、はじき始めとして強さを固定する (px/ms)。早めに固定して、戻す間に弱くならないように
    pullLookbackMs: 200,  // はじき始めと分かったとき、この時間までさかのぼって、加速が始まった所の長さを強さにする (ms)
    flickAccelTol: 0.03,  // さかのぼるとき、上向きの速さがこれ以上下がっていれば「まだ加速の途中」とみなす (px/ms)
    flickIdealSpeed: 1.6, // ちょうどいいはじく速さ (px/ms)。引いた長さどおりの距離になる。ふつうのはじき（1.3〜2.2px/ms）の間にする（実機で要確認：打った後の「はじき:◯%」が0に近いか）
    flickRange: 1.5,      // ちょうどいい速さからこれだけ離れると、上乗せ・差し引きが最大 (px/ms)
    flickBonus: 0.05,     // はじく速さで変わる距離の最大の割合（0.05 = ±5%）。表示の距離と大きくずれないよう小さめ
    flickErrorScale: 0.12, // はじく向きの傾きの何割が、打つ向きのずれになるか
    // 遠くへ転がすほど足される、毎回違う向きのずれ（ユーザー要望「遠くの球に簡単に当たりすぎる」→「強め」→ 外れすぎたので2割ほど小さく）。
    // 標準偏差（度）＝ base × min(距離/near, 1) ＋ perM ×（距離 − near）。
    // まっすぐはじいたときに球に当たる見込み：6m 先 85%・10m 先 43%・15m 先 21%（計算）
    farSpread: { near: 3, base: 0.28, perM: 0.055 },
  },
  view: {
    minZoom: 1,        // 1 = コート全体が収まる表示
    maxZoom: 40,
    wheelSensitivity: 0.0015,
    followSpeed: 6,    // カメラ追従の速さ（大きいほど素早く追いつく, 1/s）
    // 球の後ろからの視点
    behind: {
      back: 1.4,       // カメラを球の何m後ろに置くか
      height: 0.8,     // カメラの高さ (m)
      lookAhead: 1.8,  // 球の何m先の地面を画面の中央に映すか
      fov: 50,         // 画面の短い辺に映る範囲（度）
      near: 0.05,      // これより手前は描かない (m)
      charFadeFar: 0.9,  // 球が転がる間、キャラがカメラからこれより近いと薄くし始める (m)
      charFadeNear: 0.5, // これより近いとキャラを描かない (m)
      pickShift: 0.2,   // 狙いを選ぶカードが開いている間、画面を上へずらす量（画面の高さに対する割合）
      safeDownMax: 0.12, // 上の札をよけて画面を下げるのは、画面の高さのこの割合まで
      pickTop: 80,      // ずらしても、狙う先はコートの画面の上からこれ (px) より下に残す（上の札・番号に隠れない）
      gaugeAlpha: { idle: 0.5, pull: 0.8 }, // 右端の強さのゲージの濃さ（ふだん／引いている間）。コートが透けて見えるように
      arrowInset: { left: 44, right: 62, top: 72, bottom: 132 }, // 狙っている先が画面の外のとき、端の矢印を画面の端からどれだけ内側に出すか (px)。右は強さのゲージ、上はミニマップ・🎯札、下は強さの段階・案内をよける
      placeFollow: 0.5,  // スタートの置き場所を決めている間、カメラが球の左右の動きの何倍だけついていくか
      portraitZoom: 0.3, // 縦画面：縦の余り（高さ−幅）のこの割合だけ広い画面として扱い、大きく映す
      portraitLift: 0.15, // 縦画面：縦の余りのこの割合だけ画面全体を上へずらす
      followSpeed: 4,  // 次の球の後ろへ回り込む速さ (1/s)
      chaseSpeed: 5,   // 転がる球を追いかける速さ (1/s)
      chaseTurn: 1.5,  // 転がる球の進む向きへ回り込む速さ (1/s)
      // 一番見下ろしたときの形（強さの段階の view = 1）。view = 0 は上の普段の形で、その間はなめらかにつなぐ
      close: { back: 1.0, height: 2.0, ballBelowDeg: 13 }, // ballBelowDeg：見下ろしたとき、球が画面の中央から何度下に見えるか
    },
  },

  // スタートエリア：第4ライン（下辺）の外側、第1コーナー（右下）から1〜3mの区間
  startArea: { x1: 17, x2: 19, y1: 15, y2: 16, step: 0.05 }, // step：置き場所を ◀ ▶ で動かす幅 (m)
  // 試合時間の上限（メニューで選ぶ。分。0 = なし。最長30分＝公式の試合時間）と、上限がある試合の打撃の持ち時間（秒。30 はユーザー決定）
  match: { timeChoices: [0, 5, 10, 20, 30], shotClock: 30 },
  // 広告（アプリ版だけ。js/ads.js）。test: true の間は Google のテスト広告だけが出る。ストアに出す直前に false にする（app/README.md）
  ads: { test: true, interstitial: 'ca-app-pub-6031574919993526/7060843030', everyGames: 2, maxRating: 'ParentalGuidance' },
  // 勝ち★（CPU に勝ったとき。ユーザー決定）：★1 勝つ / ★2 相手の点の two 倍以上 / ★3 three 倍以上（相手0点も★3）。時間切れの勝ちは★1まで
  stars: { two: 2, three: 3 },

  // 1チームの球の数（メニューで選ぶ。公式ルールは5）。practice は「自由に打つ」の数
  team: { size: 3, min: 1, max: 5, practice: 3 },

  start: { x: 18, y: 15.15 }, // 初期位置：スタートエリアの左右の中央、第4ラインから外へ15cm（ユーザー決定）

  gate: {
    width: 0.22,       // 内幅22cm
    postRadius: 0.005, // 直径1cmの丸棒
    restitution: 0.1,  // 柱に当たったときの跳ね返り（ユーザー要望で 0.5 → 0.2 → 0.1。跳ね返りすぎていた）
    grip: 0.5,         // 斜めに当たったとき、こすれて落ちる勢い（当たりの強さに対する割合）。0 = 落ちずに横へ大きくそれる
    height: 0.19,      // 高さ19cm（見た目だけ）
    aimMaxAngleDeg: 55, // 「ゲート」を狙うとき、ゲートの正面からこれより斜め（または裏側）なら、中心ではなく手前の正面へ寄せる (度)
  },
  pole: {
    radius: 0.01,      // 直径2cm
    restitution: 0.2,  // 跳ね返り（ユーザー要望で 0.5 → 0.2）
    grip: 0.5,         // こすれて落ちる勢い（gate.grip と同じ）
    height: 0.2,       // 高さ20cm（見た目だけ）
  },
  score: { gate: 1, goal: 2 },
  // CPU の強さ（弱い順。ユーザー決定で5段階・作戦の差を大きく）。打ち方の中身は cpu.js
  //   angErr / powErr：打つときのずれ（向き°・転がる距離の割合。正規分布の標準偏差）
  //   aimBalls：当てられる球も狙う / approach：ゲートの手前のよい位置を考える / opponents：相手の球の位置も考える
  //   spark：'random' だいたい適当 / 'simple' 決まった手 / 'search' 全方向を試す
  //   pickOrder：スパークする順番を選ぶ / place：スタートの置き場所を選ぶ
  //   spread：試す向きの数（片側）/ refine：よかった打ち方の周りを細かく試す
  //   samples：自分のずれを入れて何回か試し、平均の点で選ぶ（0 = ずれを考えず、うまくいったときの点で選ぶ）
  //   cluster：味方の球どうしが近い（3球でまとまる）ほど点を上げる重み（0 = 考えない）
  //   sendIn：送り込み。先に打つ味方の球が相手の球のそば（当てやすい）にあるほど、
  //           相手の球が相手の次のゲートから遠いほど点を上げる重み（0 = 考えない）
  //   comboTop / comboWeight：2打の組み立て。よい手の上位 comboTop 個は、もう1回打てるなら2打目まで試し、
  //           2打目でよくなる分 × comboWeight を足して選ぶ（0 = 1打先だけ見る）
  //   （2026-12-25 CPU どうしの試合で調整：めいじんの sendIn は 1 と 2 で差がなく（300試合で 159-141）、3 だと弱くなった。強さ5段階は順番どおり）
  //   guard：すき。先に打つ相手の球のそば（ねらわれる）を避け、ライン際（0.5〜1.5m）に置くと点を上げる重み（0 = 考えない）
  cpu: {
    levels: [
      { name: 'はじめて', angErr: 2.2, powErr: 0.22, aimBalls: false, approach: false, opponents: false, spark: 'random', pickOrder: false, place: false, spread: 1, refine: false, samples: 0, cluster: 0, sendIn: 0, guard: 0, comboTop: 0, comboWeight: 0 },
      { name: 'やさしい', angErr: 1.6, powErr: 0.14, aimBalls: false, approach: true,  opponents: false, spark: 'simple', pickOrder: false, place: false, spread: 2, refine: false, samples: 0, cluster: 0, sendIn: 0, guard: 0, comboTop: 0, comboWeight: 0 },
      { name: 'ふつう',   angErr: 1.0, powErr: 0.08, aimBalls: true,  approach: true,  opponents: true,  spark: 'search', pickOrder: false, place: false, spread: 3, refine: true,  samples: 4, cluster: 0.5, sendIn: 0, guard: 0, comboTop: 0, comboWeight: 0 },
      { name: 'つよい',   angErr: 0.6, powErr: 0.05, aimBalls: true,  approach: true,  opponents: true,  spark: 'search', pickOrder: true,  place: true,  spread: 4, refine: true,  samples: 6, cluster: 1, sendIn: 1, guard: 1, comboTop: 3, comboWeight: 0.6 },
      { name: 'めいじん', angErr: 0.3, powErr: 0.02, aimBalls: true,  approach: true,  opponents: true,  spark: 'search', pickOrder: true,  place: true,  spread: 4, refine: true,  samples: 10, cluster: 1, sendIn: 1, guard: 1, comboTop: 5, comboWeight: 0.8 },
    ],
    clusterNear: 4,    // 味方がこの距離 (m) 以内なら「まとまっている」とみなす
    // 遠くへ打つほど向きがずれる（ユーザー要望：遠い球は外れやすく）。farFrom m より先は、5m ごとに farErr 倍ずつ増える
    farErr: 2,
    farFrom: 3,
    // 守り（つよい・めいじん）：ねらわれにくい所に置く。CPU 同士の対戦で数値を決めた
    guard: {
      reach: 10,       // これより遠い相手の球には、ねらわれないとみなす (m)
      threatErr: 1.2,  // 相手のねらいのずれ（度）の見積もり（遠いほど farErr で増える）
      loss: 8,         // 当てられたときの損（アウトにされる・相手が続けて打てる）。これによい位置の値を足す
      others: 0.3,     // 2番目以降にねらってくる相手の球の重み（1チーム4個以上は 0：多すぎて守りすぎるため）
      backDist: 1,     // 自分の球のこれだけ後ろがライン外なら、相手は外すとアウト（狙いにくい）(m)
      lineBack: 0.5,   // そのとき当てられる確率をこの割合だけ下げる
      lineBonus: 1.5,  // ライン際（内側 0.4〜1.5m）にいる得
      inset: 0.8,      // ライン際の安全な場所を、ラインの内側何 m に取るか
      lead: 0.3,       // 勝っているとき守りを重く（負けているとき軽く）する割合（点差 3 点で最大）
      // 1チームの球の数ごとの守りの重み（球が多いと先に打つ相手が多く、守りすぎて進めなくなるため軽く）
      bySize: { 1: 1, 2: 1, 3: 1, 4: 0.75, 5: 0.5 },
    },
    defaultLevel: 2,
    simDt: 1 / 250,   // 試し打ちの物理の刻み（本物は 1/1000。速さのため粗く、最後の候補だけ本物の刻みで確かめる）
    startNear: 3,     // 置き場所を選ぶ CPU（つよい・めいじん）のスタートの1打：第1ゲートを通った後、第2ゲートの手前に 1m 近いごとに足す点（右寄りから打って第2ゲートへ向かう）
    refineTop: 4,     // 本物の刻みで細かく試す、打ち方の種類の数（多いほど正確・遅い）
    approachBack: 0.6, // ゲートの何m手前の正面を「よい位置」とするか
    turnMinMs: 800,    // CPU が打つ機会ごとに、打ち始めるまで最低これだけ待つ（すぐ打つと何が起きたかわかりにくい）
    showThinkMs: false, // 「考えた時間 0.12秒」を出す（スマホでの速さの確かめ用。ふだんは消す：開発用に見えるため）
    turnMaxMs: 4000,    // カメラが回りきらなくても、これだけたったら打つ
    // ⏩ 早送り（CPU の番だけ）。physics：球の転がり・カメラ・振りを何倍速にするか / place：置き場所へ動かす速さの倍率
    fast: { physics: 3, place: 4, turnMinMs: 100, turnMaxMs: 1000 },
  },
  handoffDelayMs: 500, // 番が変わってから「渡してね」画面を出すまで待つ時間（直前の知らせがあれば、さらに出終わるまで待つ）

  // 後ろからの視点のキャラ（見た目だけ）
  character: {
    size: 0.85,        // 大きさ（1 で背の高さ約56cm）
    side: 0.16,        // 球の左、何mの所に立つか
    back: 0.03,        // 球より何m後ろに立つか
    downTime: 0.12,    // 振り下ろしの時間（秒）。終わった瞬間に球が飛ぶ
    followTime: 0.2,   // 振り抜きの時間（秒）
    holdMs: 700,       // 打った後、上からの画面に切り替えるまで (ms)
    // キャラの絵（Canva で作成・背景を透明にしたもの）。打順 1〜6 の順。白2・白6 は赤1・赤5 の絵の色を変えたもの
    images: ['img/char1.png', 'img/char2.png', 'img/char3.png', 'img/char4.png', 'img/char5.png', 'img/char6.png'],
    // 絵の中の位置（133×200px の絵の px）：足元の中心・握った手・頭のてっぺん
    imageFoot: { x: 58, y: 191 },
    imageHand: { x: 87, y: 115 },
    imageTop: 9,
    imageHeight: 0.6,  // 絵の背の高さ（手描きのキャラの座標で。足元からてっぺんまで）
  },

  // ゲート位置は中心座標、dir = 通過すべき向き（単位ベクトル）
  layout: {
    gates: [
      { x: 18, y: 11, dir: { x: 0,  y: -1 } }, // 第1：第1ラインから2m・第4ラインから4m。第4ライン側→第2ライン側
      { x: 8,  y: 2,  dir: { x: -1, y: 0 } },  // 第2：第3ラインから8m・第2ラインから2m。第1ライン側→第3ライン側
      { x: 10, y: 13, dir: { x: 1,  y: 0 } },  // 第3：第4ライン中央から2m。第3ライン側→第1ライン側
    ],
    pole: { x: 10, y: 7.5 },                   // コート中心
  },
};
