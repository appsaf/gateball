# iPhone アプリ版（Capacitor）

ゲーム本体（1つ上のフォルダ）を、そのままアプリの形に入れるためのもの。ゲームの直しは本体の方で行う。

- アプリの ID：`io.github.appsaf.gateball`（公開後は変えられない）
- iPhone 専用・縦持ち固定・iOS 16 以上
- 中身：`npm run web` が、`sw.js` の `PRECACHE` にあるファイルを `www/` へ写す

Mac がないので、組み立ては GitHub の Mac で行う（`.github/workflows/ios-check.yml`）。
`app/` かゲーム本体を変えた PR で動き、仮想の iPhone で起動した画面を「ios-screens」に残す。

Windows では `npx cap sync ios` がリンクを作れずに止まるが、組み立ては GitHub 側でやり直すので問題ない。

## 広告（AdMob）

アプリ ID は `ios/App/App/Info.plist` の `GADApplicationIdentifier`、広告ユニット ID は `js/config.js` の `ads` にある。
**今は `test: true` で、Google のテスト広告だけが出る。** 本物の広告を自分で見たり押したりすると、アカウントを止められることがあるため。

ストアに出す前にすること：

- `js/config.js` の `ads` を `test: false` にする（審査に出す版だけ。TestFlight で自分が試す版は `true` のまま）
- `Info.plist` の `SKAdNetworkItems` を、Google の案内（https://developers.google.com/admob/ios/quick-start ）の最新の一覧にそろえる（2026-12-29 に50個）
- 配信する国を日本だけにする。同意のメッセージ（GDPR）は作っていないので、同意の確認に失敗したら、好みに合わせない広告だけを出し、トラッキングの許可も聞かない（`js/ads.js`）
- 日本の外にも配信するなら、先に AdMob で同意のメッセージを作る。IDFA のメッセージは作らない（トラッキングの許可は `js/ads.js` が聞くため）
