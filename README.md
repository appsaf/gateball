# ねらえ！ゲートボール大作戦

スマホで遊ぶ、ゲートボールの作戦ゲームです。ブラウザだけで動きます（HTML / CSS / JavaScript、ビルドなし）。

**遊ぶ：https://afrawn3280.github.io/gateball/** （スマホのブラウザで開いてください）

## 遊び方

- 「1台で2人」：1台のスマホを渡しながら、赤と白で対戦
- 「CPU と対戦」：チーム（赤・白）と強さ（はじめて〜めいじんの5段階）を選ぶ
- 打ち方：自分の球のあたりを下へ引いて、上へシュッとはじく。打つ前に狙い（ゲート・ボール・コーナー）を選べる
- ルールは公式のゲートボールに合わせています（球6個・ゲート3つ＋ゴールポール、タッチ・スパーク打撃・継続打撃・アウトボールなど）
- ホーム画面に追加すると、アプリのように開けて、オフラインでも遊べます

## 手元で動かす

```
npx --yes serve . -l 5173
```

`http://localhost:5173/` を開きます。

## ファイル

- `index.html` 画面の部品
- `css/style.css` 見た目と動き
- `js/config.js` 数値の設定（コートの大きさ・球の転がり・CPU の強さなど）
- `js/physics.js` 球の転がりとぶつかり
- `js/game.js` ルール（番・ゲート通過・タッチ・スパーク・アウト・得点）
- `js/renderer.js` 上から見たコート
- `js/behind.js` 球の後ろからの視点と、打つ操作
- `js/cpu.js` CPU の考え方
- `js/effects.js` コートの上の演出
- `js/main.js` 全体のつなぎ（メニュー・HUD・お知らせ・スコアボード）
- `sw.js` オフライン用の Service Worker

## ライセンスについて

- 得点板の数字のフォントは [DSEG](https://github.com/keshikan/DSEG)（keshikan 作、SIL Open Font License 1.1。`fonts/DSEG-LICENSE.txt`）を使っています。
