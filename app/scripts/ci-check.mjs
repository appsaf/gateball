// 確認用（.github/workflows/ios-check.yml だけで使う。ストアに出すアプリでは使わない）：
// app/www の画面に、「タイトルが出た」「広告が出た」をアプリの記録に書く仕掛けを足す。
import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

appendFileSync(join(dirname(fileURLToPath(import.meta.url)), '../www/index.html'), `
<script>
window.addEventListener('error', e => console.log('CI-ERROR ' + e.message));
window.addEventListener('load', () => setTimeout(() => {
  const logo = document.querySelector('#title img');
  console.log('CI-TITLE ' + (logo && logo.naturalWidth > 0 ? 'ok' : 'ng'));
  setTimeout(() => {
    const none = () => {};
    const ads = new GB.Ads({ onShow: none, onHide: none, onPrivacy: none });
    ads.askTracking = async () => false; // 許可の画面は押せる人がいないので、とばす
    ads.plugin.addListener('interstitialAdShowed', () => console.log('CI-AD ok'));
    ads.plugin.addListener('interstitialAdFailedToShow', e => console.log('CI-AD ng ' + JSON.stringify(e)));
    ads.plugin.addListener('interstitialAdFailedToLoad', e => console.log('CI-AD ng ' + JSON.stringify(e)));
    ads.start().then(() => { if (ads.ready) ads.show(); else console.log('CI-AD ng 準備できない'); });
  }, 40000); // タイトルの画面を撮る時間をあける
}, 1500));
</script>
`);
