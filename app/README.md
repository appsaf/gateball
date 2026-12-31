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
- 配信する国を日本だけにする

同意のメッセージ（欧州の規制＝GDPR）は、AdMob で公開済み（2026-12-31）。日本では表示されず、同意の確認だけが通る。
IDFA のメッセージは作らない（トラッキングの許可は `js/ads.js` が聞くため）。
同意の確認に失敗したとき（通信できないなど）は、好みに合わせない広告だけを出し、トラッキングの許可も聞かない。

## TestFlight へ送る

`.github/workflows/testflight.yml`。GitHub の Actions ＞ TestFlight ＞「Run workflow」を押したときだけ、main の中身を送る。
版の番号（1.0）は Xcode の設定の `MARKETING_VERSION`、組み立ての番号は自動で増える。

最初に1回だけ、オーナーがすること：

1. Apple Developer Program に登録する
2. App Store Connect ＞ ユーザとアクセス ＞ 統合 ＞ App Store Connect API で、チームキーを「Admin」で作る（署名の証明書を Apple 側で作るのに要る）
3. GitHub の Settings ＞ Environments ＞ `testflight` に、次の4つを Secret として入れる
   - `ASC_KEY_P8`：ダウンロードした .p8 ファイルの中身を全部
   - `ASC_KEY_ID`：キー ID
   - `ASC_ISSUER_ID`：Issuer ID
   - `APPLE_TEAM_ID`：チーム ID（developer.apple.com の「メンバーシップの詳細」）
4. Identifiers で `io.github.appsaf.gateball` を登録し、App Store Connect で新しいアプリを作る

.p8 は1回しかダウンロードできない。人に見せたり、リポジトリやチャットに貼ったりしない。
