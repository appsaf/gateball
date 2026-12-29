// 広告（アプリ版だけ。ブラウザ版では何もしない）。部品は app/ の @capacitor-community/admob。
// 出すのは、終わった試合からメニューに戻ったときの全画面広告だけ。最初の1試合は出さず、2試合に1回まで（ユーザー決定）。
window.GB = window.GB || {};

GB.Ads = class Ads {
  /** onShow：広告が出る直前（曲を止める）、onHide：閉じた後、onPrivacy：「広告の設定」を出す必要がある地域のとき */
  constructor({ onShow, onHide, onPrivacy }) {
    this.plugin = window.Capacitor?.Plugins?.AdMob || null;
    this.cb = { onShow, onHide, onPrivacy };
    this.games = Number(localStorage.getItem('gb.adGames')) || 0; // 前の広告から後に終わった試合の数
    this.ready = false;   // 次の広告が読み込めている
    this.started = null;  // 同意の確認と準備（1回だけ）
    this.npa = true;      // 好みに合わせない広告にするか
    this.back = false;    // 試合が終わって、まだメニューに戻っていない
    if (!this.plugin) return;
    this.plugin.addListener('interstitialAdDismissed', () => this.closed());
    this.plugin.addListener('interstitialAdFailedToShow', () => this.closed());
    // 最初の1試合が終わるまでは、許可を聞く画面も出さない
    if (localStorage.getItem('gb.adAsked') === 'on') this.start();
  }

  /** 試合が終わった（れんしゅうは数えない） */
  gameEnd() {
    if (!this.plugin) return;
    this.back = true;
    this.games++;
    localStorage.setItem('gb.adGames', String(this.games));
  }

  /** メニューが開いた：試合の後なら、広告を出すか、最初の1回は許可を聞く */
  menuOpened() {
    if (!this.plugin || !this.back) return;
    this.back = false;
    if (!this.started) { this.start(); return; }
    if (this.ready && this.games >= GB.Config.ads.everyGames) this.show();
    else this.prepare(); // 通信できずに読み込めていなければ、もう一度
  }

  /** 同意（地域による）と iPhone の「トラッキング」の許可を聞いてから、広告を準備する */
  start() {
    this.started = this.started || this.init().catch(e => {
      console.warn('広告を準備できませんでした:', e);
      this.started = null; // 次にメニューへ戻ったときにやり直す
    });
    return this.started;
  }

  async init() {
    const A = this.plugin;
    localStorage.setItem('gb.adAsked', 'on');
    let info = null;
    try {
      info = await A.requestConsentInfo();
      if (info.isConsentFormAvailable && info.status === 'REQUIRED') info = await A.showConsentForm();
      if (info.privacyOptionsRequirementStatus === 'REQUIRED') this.cb.onPrivacy();
    } catch (e) {
      // 配信は日本だけで、AdMob に同意のメッセージを作っていないと失敗する。好みに合わせない広告だけにして進む
      console.warn('同意の確認ができませんでした:', e);
      info = null;
    }
    if (info && !info.canRequestAds) throw new Error('同意がないので広告は出さない');
    // 好みに合わせない広告だけのときは、トラッキングの許可も聞かない
    this.npa = !info || !(await this.askTracking());
    await A.initialize({ maxAdContentRating: GB.Config.ads.maxRating });
    await this.prepare();
  }

  /** 許可されたら true。聞くのは初めてのときだけ（iPhone が覚えている） */
  async askTracking() {
    let { status } = await this.plugin.trackingAuthorizationStatus();
    if (status === 'notDetermined') {
      await this.plugin.requestTrackingAuthorization();
      ({ status } = await this.plugin.trackingAuthorizationStatus());
    }
    return status === 'authorized';
  }

  async prepare() {
    if (this.ready || this.loading) return;
    this.loading = true;
    try {
      await this.plugin.prepareInterstitial({ adId: GB.Config.ads.interstitial, isTesting: GB.Config.ads.test, npa: this.npa });
      this.ready = true;
    } catch (e) {
      console.warn('広告を読み込めませんでした:', e);
    }
    this.loading = false;
  }

  async show() {
    this.ready = false;
    this.showing = true;
    this.cb.onShow();
    try {
      await this.plugin.showInterstitial();
      this.games = 0;
      localStorage.setItem('gb.adGames', '0');
    } catch (e) { // 読み込んでから1時間たつと出せない
      console.warn('広告を出せませんでした:', e);
      this.closed();
    }
  }

  closed() {
    if (!this.showing) return;
    this.showing = false;
    this.cb.onHide();
    this.prepare();
  }

  /** 「広告の設定」：同意を選び直す（必要な地域だけ） */
  privacy() {
    return this.plugin.showPrivacyOptionsForm().catch(e => console.warn(e));
  }
};
