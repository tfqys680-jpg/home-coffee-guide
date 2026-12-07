(function () {
  // 同じページで二重に読み込まれても、リスナーと計測を重ねない
  if (window.__coffeeMainInit) { return; }
  window.__coffeeMainInit = true;

  var toggle = document.querySelector('.nav-toggle');
  var nav = document.getElementById('nav');
  if (toggle && nav) {
    toggle.addEventListener('click', function () {
      var open = nav.classList.toggle('open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }
  document.querySelectorAll('.js-year').forEach(function (el) {
    el.textContent = String(new Date().getFullYear());
  });

  // ---------------------------------------------------------------- GA4 計測（coffee_v2）
  // イベントの定義は README「GA4 の計測（coffee_v2）」。site.json の ga_id が空なら gtag がないので何も送らない。
  // 計測の失敗でリンク移動や動画の操作を止めないよう、送信と各ハンドラーは例外を外に出さない。
  var MV = 'coffee_v2';
  var IMPRESSION_RATIO = 0.5;   // リンクの50%以上が見えている
  var IMPRESSION_MS = 1000;     // 前面タブで連続1秒
  var VIDEO_VISIBLE_RATIO = 0.6; // 実視聴時間を数える条件（動画の60%以上が見えている）
  var AUTOPLAY_RATIO = 0.6;

  function now() {
    return (window.performance && typeof window.performance.now === 'function') ? window.performance.now() : Date.now();
  }
  function track(name, params) {
    try {
      if (typeof window.gtag === 'function') { window.gtag('event', name, params); }
    } catch (err) { /* 計測の失敗は無視する */ }
  }
  function safe(fn) {
    return function () {
      try { return fn.apply(this, arguments); } catch (err) { /* 計測の失敗でページの動作を止めない */ }
    };
  }
  function attr(el, name) { return (el && el.getAttribute(name)) || ''; }
  function pageVisible() { return document.visibilityState !== 'hidden'; }

  var articleEl = document.querySelector('[data-article-id]');
  var articleId = attr(articleEl, 'data-article-id');

  function params(extra) {
    var p = { measurement_version: MV };
    if (articleId) { p.article_id = articleId; }
    for (var k in extra) { if (Object.prototype.hasOwnProperty.call(extra, k)) { p[k] = extra[k]; } }
    return p;
  }

  // ページ閲覧ごとの状態（BFCache から戻ったら新しい閲覧として作り直す）
  var view;
  function newView() {
    view = { articleViewSent: false, articleClickSent: false, links: {} };
  }
  newView();

  function sendArticleView() {
    if (!articleId || view.articleViewSent) { return; }
    view.articleViewSent = true;
    track('article_view', params({}));
  }

  // ------------------------------------------------ 動画
  var videos = [];
  var STATE_RANK = { none: 0, unknown: 1, auto_started: 2, auto_engaged: 3, manual_started: 4, manual_engaged: 5 };

  function newVideoRecord(rec) {
    rec.origin = null;          // auto / manual / unknown（最初の実再生の契機。後から書き換えない）
    rec.started = false;
    rec.manualStarted = false;  // 明示的な再生ボタンからの再生を確かめた
    rec.manualActive = false;   // 補助ボタンで始まった今回の再生区間だけ
    rec.manualWatched = 0;       // 実視聴のうち、明示的な手動再生で進んだ秒数
    rec.manualEngaged = false;
    rec.buffering = false;
    rec.engaged = false;
    rec.completed = false;
    rec.watched = 0;            // 前面・60%以上表示・再生中に進んだ秒数（シーク・停止・バッファ・非表示は数えない）
    rec.base = null;            // {media, wall, manual, countable}
  }

  function videoState(rec) {
    if (!rec.started) { return 'none'; }
    if (rec.manualStarted) { return rec.manualEngaged ? 'manual_engaged' : 'manual_started'; }
    if (rec.origin === 'auto') { return rec.engaged ? 'auto_engaged' : 'auto_started'; }
    return 'unknown';
  }

  // リンク露出・クリック時点のページ内の動画状態（複数あるときは最も強い関与）
  function pageVideoState() {
    var best = 'none';
    videos.forEach(function (rec) {
      var s = videoState(rec);
      if (STATE_RANK[s] > STATE_RANK[best]) { best = s; }
    });
    return best;
  }

  function videoRatio(v) {
    if (!v.getBoundingClientRect) { return 0; }
    var r = v.getBoundingClientRect();
    var w = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 0;
    var h = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0;
    var area = r.width * r.height;
    if (!area || !w || !h) { return 0; }
    var iw = Math.max(0, Math.min(r.right, w) - Math.max(r.left, 0));
    var ih = Math.max(0, Math.min(r.bottom, h) - Math.max(r.top, 0));
    return (iw * ih) / area;
  }

  // 前面タブで動画の60%以上が見えている
  function viewable(rec) {
    return pageVisible() && videoRatio(rec.el) >= VIDEO_VISIBLE_RATIO;
  }

  function videoBase(rec) {
    return { video_id: rec.id, play_origin: rec.origin || 'unknown' };
  }

  // 前回からの再生の進みを、条件を満たしていた間だけ足す。シーク（壁時計より大きい進み）や巻き戻しは足さない
  function flush(rec) {
    var v = rec.el;
    var t = now();
    var media = Number(v.currentTime) || 0;
    var ok = viewable(rec);
    var b = rec.base;
    // 区間の始めに再生中かつ見えていて、終わりにも見えている区間だけ数える（停止・終端の直前の再生分は数える）
    if (b && b.countable && ok && !v.seeking) {
      var dm = media - b.media;
      var dw = (t - b.wall) / 1000;
      var rate = Math.max(1, Number(v.playbackRate) || 1);
      if (dm > 0 && dm <= dw * rate + 0.35) {
        rec.watched += dm;
        if (b.manual) { rec.manualWatched += dm; }
      }
    }
    rec.base = { media: media, wall: t, manual: rec.manualActive,
                 countable: rec.started && ok && !rec.buffering && !v.paused && !v.ended && !v.seeking };
    checkEngaged(rec);
  }

  function checkEngaged(rec) {
    var d = Number(rec.el.duration);
    if (!rec.started || !(d > 0) || !isFinite(d)) { return; }
    var reachedManual = !rec.manualEngaged && rec.manualWatched >= d * 0.5;
    if (reachedManual) { rec.manualEngaged = true; }
    if (!rec.engaged && rec.watched >= d * 0.5) {
      rec.engaged = true;
      track('video_engaged', params(extend(videoBase(rec), { manual_engaged: rec.manualEngaged ? 'yes' : 'no' })));
    }
    // 先に自動再生で全体のしきい値に達していても、手動の達成を独立して記録する
    if (reachedManual) {
      track('video_manual_engaged', params(extend(videoBase(rec), { manual_engaged: 'yes' })));
    }
  }

  function extend(a, b) {
    for (var k in b) { if (Object.prototype.hasOwnProperty.call(b, k)) { a[k] = b[k]; } }
    return a;
  }

  function playButtonsFor(rec) {
    return rec.buttons || [];
  }
  function updateButtons(rec) {
    var v = rec.el;
    var label = v.ended ? 'もう一度見る' : (v.paused ? '動画を再生' : '一時停止');
    playButtonsFor(rec).forEach(function (b) { b.textContent = label; });
  }

  // 再生の契機。v.play() の直前に付け、playing で実際に始まったときに使う。失敗したら外す
  function requestPlay(rec, intent) {
    var v = rec.el;
    rec.intent = intent;
    var p;
    try { p = v.play(); } catch (err) { rec.intent = null; return; }
    if (p && typeof p.then === 'function') {
      p.then(null, function () { if (rec.intent === intent) { rec.intent = null; } updateButtons(rec); });
    }
  }

  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var saveData = !!(navigator.connection && navigator.connection.saveData);
  var hasIO = typeof window.IntersectionObserver === 'function';

  document.querySelectorAll('video[data-analytics-video], video[data-play-in-view]').forEach(function (v) {
    var rec = { el: v, id: attr(v, 'data-analytics-video'), title: attr(v, 'aria-label'), intent: null, buttons: [],
                autoTried: false, touched: false, measured: v.hasAttribute('data-analytics-video') };
    newVideoRecord(rec);
    if (rec.measured) { videos.push(rec); }

    v.addEventListener('playing', safe(function () {
      var intent = rec.intent;
      rec.intent = null;
      if (rec.measured) {
        if (!rec.started) {
          rec.started = true;
          rec.origin = intent || 'unknown';
          track('video_start', params(extend(videoBase(rec), { video_title: rec.title, video_provider: 'html5' })));
        }
        rec.buffering = false;
        if (intent === 'manual') {
          rec.base = null; // 手動開始前の区間を持ち越さない
          rec.manualActive = true;
          if (!rec.manualStarted) {
            rec.manualStarted = true;
            track('video_manual_start', params(extend(videoBase(rec), { video_title: rec.title, video_provider: 'html5' })));
          }
        }
        flush(rec);
      }
      updateButtons(rec);
    }));
    ['timeupdate', 'pause', 'waiting', 'seeking', 'seeked', 'ratechange'].forEach(function (t) {
      v.addEventListener(t, safe(function () {
        if (rec.measured) {
          if (t === 'waiting') { rec.buffering = true; }
          if (t === 'seeking' || t === 'seeked') { rec.base = null; }
          flush(rec);
          if (t === 'pause') { rec.manualActive = false; }
        }
        updateButtons(rec);
      }));
    });
    v.addEventListener('ended', safe(function () {
      if (rec.measured) {
        flush(rec);
        rec.manualActive = false;
        if (rec.started && !rec.completed) {
          rec.completed = true;
          var d = Number(v.duration);
          var pct = d > 0 && isFinite(d) ? Math.min(100, Math.round(rec.watched / d * 100)) : 0;
          track('video_complete', params(extend(videoBase(rec), {
            manual_engaged: rec.manualEngaged ? 'yes' : 'no', watched_percent: pct })));
        }
      }
      updateButtons(rec);
    }));
    // 標準コントロールの操作は自動の一時停止を止めるためだけに使う（手動再生の根拠にはしない）
    ['pointerdown', 'keydown'].forEach(function (t) { v.addEventListener(t, function () { rec.touched = true; }); });

    // 補助の再生ボタン（明示的な手動再生）
    var vid = attr(v, 'id');
    if (vid) {
      document.querySelectorAll('button[data-video-play]').forEach(function (b) {
        if (attr(b, 'data-video-play') !== vid) { return; }
        rec.buttons.push(b);
        b.addEventListener('click', safe(function () {
          rec.touched = true;
          if (v.paused || v.ended) { requestPlay(rec, 'manual'); } else { v.pause(); }
        }));
      });
    }

    // 図解動画：画面に入ったら音なしで一度だけ自動再生（動きを減らす設定・データ節約時・IntersectionObserver なしでは再生しない）
    if (!v.hasAttribute('data-play-in-view') || reduce || saveData || !hasIO) { return; }
    var io = new window.IntersectionObserver(safe(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting && en.intersectionRatio >= AUTOPLAY_RATIO) {
          if (!rec.autoTried && !rec.touched) {
            rec.autoTried = true;
            v.muted = true;
            requestPlay(rec, 'auto');
          }
        } else if (rec.autoTried && !rec.touched && !v.paused) {
          v.pause();
          io.unobserve(v);
        }
      });
    }), { threshold: [0, AUTOPLAY_RATIO] });
    io.observe(v);
  });

  // ------------------------------------------------ 商品の検索リンク
  function linkInfo(a) {
    return {
      shop: attr(a, 'data-shop'),
      item: attr(a, 'data-item'),
      content_item_id: attr(a, 'data-content-item-id'),
      item_type: attr(a, 'data-item-type'),
      placement: attr(a, 'data-placement'),
      slot: attr(a, 'data-slot'),
      link_id: attr(a, 'data-link-id')
    };
  }
  function linkState(id) {
    if (!view.links[id]) { view.links[id] = { impression: null, firstClick: false, timer: null }; }
    return view.links[id];
  }
  function sendImpression(a, reason) {
    var info = linkInfo(a);
    if (!info.link_id) { return null; }
    var st = linkState(info.link_id);
    if (st.timer) { clearTimeout(st.timer); st.timer = null; }
    if (st.impression) { return st.impression; }
    // 露出時の動画状態をここで固定する（first_click はこの値を使う）
    st.impression = { video_state: pageVideoState(), impression_reason: reason };
    track('affiliate_impression', params(extend(info, st.impression)));
    return st.impression;
  }

  var shopLinks = [];
  document.querySelectorAll('a[data-shop]').forEach(function (a) { shopLinks.push({ el: a, inView: false }); });

  function startTimer(entry) {
    var id = attr(entry.el, 'data-link-id');
    if (!id) { return; }
    var st = linkState(id);
    if (st.impression || st.timer || !entry.inView || !pageVisible()) { return; }
    st.timer = setTimeout(safe(function () {
      st.timer = null;
      if (entry.inView && pageVisible()) { sendImpression(entry.el, 'viewport'); }
    }), IMPRESSION_MS);
  }
  function stopTimer(entry) {
    var id = attr(entry.el, 'data-link-id');
    var st = id && view.links[id];
    if (st && st.timer) { clearTimeout(st.timer); st.timer = null; }
  }

  if (hasIO && shopLinks.length) {
    var linkIO = new window.IntersectionObserver(safe(function (entries) {
      entries.forEach(function (en) {
        shopLinks.forEach(function (entry) {
          if (entry.el !== en.target) { return; }
          entry.inView = en.isIntersecting && en.intersectionRatio >= IMPRESSION_RATIO;
          if (entry.inView) { startTimer(entry); } else { stopTimer(entry); }
        });
      });
    }), { threshold: [0, IMPRESSION_RATIO] });
    shopLinks.forEach(function (entry) { linkIO.observe(entry.el); });
  }

  function onLinkActivate(ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[data-shop]') : null;
    if (!a) { return; }
    var info = linkInfo(a);
    var clickState = pageVideoState();
    var imp = sendImpression(a, 'interaction');  // 1秒より前に押されたときも、押す前に露出を送る
    track('affiliate_click', params(extend(extend({}, info), {
      link_url: a.href, video_state: clickState, transport_type: 'beacon' })));
    if (info.link_id) {
      var st = linkState(info.link_id);
      if (!st.firstClick) {
        st.firstClick = true;
        track('affiliate_first_click', params(extend(extend({}, info), {
          video_state: imp.video_state, impression_reason: imp.impression_reason, transport_type: 'beacon' })));
      }
    }
    if (articleId && !view.articleClickSent) {
      view.articleClickSent = true;
      track('article_affiliate_click', params({ transport_type: 'beacon' }));
    }
  }
  // 左クリック・タップ・Enter は click、中ボタンは auxclick（button=1）。遷移は妨げない（preventDefault しない）
  document.addEventListener('click', safe(function (ev) {
    if (typeof ev.button === 'number' && ev.button !== 0) { return; }
    onLinkActivate(ev);
  }));
  document.addEventListener('auxclick', safe(function (ev) {
    if (ev.button !== 1) { return; }
    onLinkActivate(ev);
  }));

  // ------------------------------------------------ タブの表示・非表示、BFCache
  document.addEventListener('visibilitychange', safe(function () {
    videos.forEach(flush);
    shopLinks.forEach(function (entry) { if (pageVisible()) { startTimer(entry); } else { stopTimer(entry); } });
  }));
  window.addEventListener('scroll', safe(function () { videos.forEach(function (rec) { if (!rec.el.paused) { flush(rec); } }); }), { passive: true });
  window.addEventListener('pagehide', safe(function () {
    videos.forEach(flush);
    shopLinks.forEach(stopTimer);
  }));
  window.addEventListener('pageshow', safe(function (ev) {
    if (!ev || !ev.persisted) { return; }
    // BFCache から戻った：リスナーは付け直さず、ページ閲覧ごとの状態だけ新しくする
    newView();
    videos.forEach(function (rec) { newVideoRecord(rec); rec.intent = null; });
    sendArticleView();
    shopLinks.forEach(startTimer);
  }));

  sendArticleView();
})();
