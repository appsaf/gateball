# iPhone アプリ版（Capacitor）

ゲーム本体（1つ上のフォルダ）を、そのままアプリの形に入れるためのもの。ゲームの直しは本体の方で行う。

- アプリの ID：`io.github.appsaf.gateball`（公開後は変えられない）
- iPhone 専用・縦持ち固定・iOS 16 以上
- 中身：`npm run web` が、`sw.js` の `PRECACHE` にあるファイルを `www/` へ写す

Mac がないので、組み立ては GitHub の Mac で行う（`.github/workflows/ios-check.yml`）。
`app/` かゲーム本体を変えた PR で動き、仮想の iPhone で起動した画面を「ios-screens」に残す。

Windows では `npx cap sync ios` がリンクを作れずに止まるが、組み立ては GitHub 側でやり直すので問題ない。

## 広告（AdMob）

今は Google のテスト用の ID。ストアに出す前に、次を本物に変える。

- `js/config.js` の `ads`：`interstitial`（広告ユニット ID）と `test: false`
- `ios/App/App/Info.plist`：`GADApplicationIdentifier`（アプリ ID）と、Google の案内にある `SKAdNetworkItems` の一覧
- AdMob の画面で、同意のメッセージ（GDPR）を作る。IDFA のメッセージは作らない（トラッキングの許可は `js/ads.js` が聞くため）
