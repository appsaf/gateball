# CLAUDE.md

このリポジトリで作業する AI エージェント向けのガイドです。

## プロジェクト概要

- 「ねらえ！ゲートボール大作戦」：スマホのブラウザで遊ぶゲートボールの作戦ゲーム。
- 技術構成：素の HTML / CSS / JavaScript。**ビルドなし**・npm の依存なし（`package.json` もない）。
- 公開：GitHub Pages（https://appsaf.github.io/gateball/ ）。`main` の中身がそのまま公開される。
- PWA 対応：`manifest.webmanifest` と `sw.js`（Service Worker）でホーム画面追加・オフライン動作。
- モジュールは ES modules ではなく、各ファイルがグローバルの `window.GB` に `GB.Game` などを生やす方式。

## ローカルでの動かし方

```
npx --yes serve . -l 5173
```

`http://localhost:5173/` を開く。Service Worker は https か localhost のときだけ動く。
ネット優先の方針なので通常はリロードで最新になるが、挙動がおかしいときは開発者ツールで Service Worker の登録解除・キャッシュ削除を試す。

## ファイル構成

- `index.html` 画面の部品（DOM）と script の読み込み、Service Worker の登録
- `css/style.css` 見た目と動き
- `js/config.js` 数値の設定（コートの大きさ・球の転がり・CPU の強さなど）。`GB.Config`
- `js/physics.js` 球（`GB.Ball`）の転がりとぶつかり。描画・入力に依存しない
- `js/game.js` ゲーム状態とルール（番・ゲート通過・タッチ・スパーク・アウト・得点）。`GB.Game`
- `js/renderer.js` 上から見たコートの Canvas 描画と、ワールド座標(m) ⇔ 画面座標(px) の変換。`GB.Renderer`
- `js/behind.js` 球の後ろからの視点（遠近法）の描画と、打つ操作。`GB.BehindView`
- `js/cpu.js` CPU の考え方（試し用のゲームで打ち方を試して一番よいものを選ぶ）
- `js/input.js` 上からの画面の Pointer Events 入力（ボール付近からドラッグで打つ／それ以外のドラッグで画面移動／2本指ピンチ・ホイールで拡大縮小）。`GB.Input`
- `js/effects.js` コートの上の演出（ゲート通過の光、火花、上がりの光の柱）。`GB.Effects`
- `js/sound.js` 効果音（WebAudio で作る）・BGM と、その設定。`GB.Sound`
- `js/ads.js` 広告（アプリ版だけ。終わった試合からメニューに戻ったとき）。`GB.Ads`
- `js/main.js` エントリポイント。各モジュールを組み立ててゲームループを回す（メニュー・HUD・お知らせ・スコアボード）
- `sw.js` オフライン用の Service Worker（ネット優先、だめなら保存分）
- `manifest.webmanifest` PWA の設定
- `img/` タイトル画面やキャラの画像、`icons/` アプリアイコン

## 変更時の確認方法

JS の構文チェック（Node.js があれば使える）：

```
for f in js/*.js sw.js; do node --check "$f" || exit 1; done
```

自動テストはないので、挙動は上の手順でローカルに立ち上げてブラウザ（できればスマホ幅・タッチ）で確認する。

## 注意点

- **script の読み込み順に依存がある。** `index.html` では `config → physics → game → renderer → behind → cpu → input → effects → sound → ads → main` の順に読み込み、後のファイルが前のファイルの `GB.*` を使う。`main.js` は最後。順番を入れ替えたり、新しいファイルを適当な位置に差し込んだりしないこと。
- **新しいファイル（js・css・画像など）を追加したら `sw.js` の `PRECACHE` に足す。** 足さないとオフラインで動かない。
- **作りを大きく変えたら `sw.js` の `CACHE` の番号を上げる**（例：`gateball-v1` → `gateball-v2`）。古いキャッシュが消える。
- **ゲームバランスの数値は `js/config.js` に集まっている。** 数値を変えるときはここを触り、他のファイルに数値を直書きしない。頼まれていないのに数値を変えない。
- ルールは公式のゲートボールに合わせている。ルールに関わる変更は `js/game.js` を中心に、CPU（`js/cpu.js`）への影響も確認する。

## 作業の進め方

- 変更は `main` に直接入れず、ブランチを切ってプルリクエストで出す。
- マージはオーナーの判断に任せる（エージェントはマージしない）。
- 頼まれた範囲の外のファイルは変更しない。
