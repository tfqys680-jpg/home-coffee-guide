#!/usr/bin/env node
// js/main.js の GA4 計測（coffee_v2）を実際に動かして確かめるテスト。
// 依存パッケージなし（Node 18 以上の標準機能だけ）。生成済みの記事HTMLからリンク・動画・ボタンの属性を読み取り、
// 最小限の DOM・IntersectionObserver・時計をスタブして main.js を vm で実行し、gtag の呼び出し内容と回数を検証する。
// 実ブラウザー（native controls・iPhone Safari など）での動作を保証するものではない。
// 実行: node tools/site/tests/test_main_js.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const REPO = path.resolve(__dirname, '../../..');
const MAIN_JS = fs.readFileSync(path.join(REPO, 'js/main.js'), 'utf8');
const PAGE_GRIND = 'column/coffee-grind-size-guide/index.html';
const PAGE_BREW = 'column/hand-drip-taste-adjustment/index.html';

// ------------------------------------------------------------------ 最小 DOM
function decode(s) {
  return s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function parseAttrs(s) {
  const out = {};
  const re = /([\w:-]+)(?:="([^"]*)")?/g;
  let m;
  while ((m = re.exec(s))) { out[m[1]] = m[2] === undefined ? '' : decode(m[2]); }
  return out;
}
function matchesSimple(el, sel) {
  const re = /^([a-z]+)?((?:\.[\w-]+|#[\w-]+|\[[\w-]+(?:="[^"]*")?\])*)$/i;
  const m = re.exec(sel.trim());
  if (!m) { throw new Error('unsupported selector in fake DOM: ' + sel); }
  if (m[1] && el.tagName !== m[1].toUpperCase()) { return false; }
  const parts = m[2].match(/\.[\w-]+|#[\w-]+|\[[\w-]+(?:="[^"]*")?\]/g) || [];
  return parts.every((p) => {
    if (p[0] === '.') { return (el.attrs.class || '').split(/\s+/).includes(p.slice(1)); }
    if (p[0] === '#') { return el.attrs.id === p.slice(1); }
    const am = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(p);
    if (!(am[1] in el.attrs)) { return false; }
    return am[2] === undefined || el.attrs[am[1]] === am[2];
  });
}
function matches(el, sel) { return sel.split(',').some((s) => matchesSimple(el, s)); }

class Target {
  constructor() { this._l = {}; }
  addEventListener(t, f) { (this._l[t] = this._l[t] || []).push(f); }
  removeEventListener(t, f) { this._l[t] = (this._l[t] || []).filter((g) => g !== f); }
  listenerCount(t) { return (this._l[t] || []).length; }
  dispatch(type, props) {
    const ev = Object.assign({ type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } }, props || {});
    for (const f of (this._l[type] || []).slice()) { f.call(this, ev); }
    if (ev.bubbleTo) { for (const f of (ev.bubbleTo._l[type] || []).slice()) { f.call(ev.bubbleTo, ev); } }
    return ev;
  }
}
class El extends Target {
  constructor(tag, attrs) {
    super();
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.parent = null;
    this.textContent = '';
    const self = this;
    this.classList = { toggle(c) { const s = new Set((self.attrs.class || '').split(/\s+/).filter(Boolean)); const has = s.has(c); if (has) { s.delete(c); } else { s.add(c); } self.attrs.class = [...s].join(' '); return !has; } };
  }
  getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  hasAttribute(n) { return n in this.attrs; }
  closest(sel) { let e = this; while (e) { if (e.attrs && matches(e, sel)) { return e; } e = e.parent; } return null; }
  get href() { return this.attrs.href; }
}

class Video extends El {
  constructor(attrs, env) {
    super('video', attrs);
    this.env = env;
    this.paused = true; this.ended = false; this.seeking = false;
    this.currentTime = 0; this.duration = 20; this.playbackRate = 1; this.muted = 'muted' in attrs;
    this.rect = { left: 0, top: 100, right: 390, bottom: 320, width: 390, height: 220 }; // 画面内
    this.playMode = 'resolve'; // resolve | reject | stall（playing が遅れて来る）
    this.playCalls = 0;
  }
  getBoundingClientRect() { return this.rect; }
  play() {
    this.playCalls++;
    if (this.playMode === 'reject') { return Promise.reject(new Error('NotAllowedError')); }
    if (this.ended) { this.currentTime = 0; this.ended = false; }
    this.paused = false;
    this.dispatch('play');
    if (this.playMode === 'resolve') { this.dispatch('playing'); }
    return Promise.resolve();
  }
  pause() { if (!this.paused) { this.paused = true; this.dispatch('pause'); } }
}

function loadPageElements(rel) {
  const html = fs.readFileSync(path.join(REPO, rel), 'utf8');
  const out = [];
  const re = /<(a|video|button|article)\b([^>]*)>/g;
  let m;
  while ((m = re.exec(html))) { out.push({ tag: m[1], attrs: parseAttrs(m[2]) }); }
  return out;
}

// ------------------------------------------------------------------ 環境
function makeEnv(opts) {
  opts = Object.assign({ page: PAGE_GRIND, gtag: true, reduce: false, saveData: false, io: true }, opts || {});
  const env = { calls: [], timers: [], clock: 0, ios: [], storageTouched: [] };
  const doc = new Target();
  doc.visibilityState = 'visible';
  doc.documentElement = { clientWidth: 390, clientHeight: 800 };
  const elements = [];
  let articleEl = null;
  for (const { tag, attrs } of loadPageElements(opts.page)) {
    const el = tag === 'video' ? new Video(attrs, env) : new El(tag, attrs);
    if (tag === 'article') { articleEl = el; }
    if (tag === 'a' && articleEl) { el.parent = articleEl; }
    elements.push(el);
  }
  doc.querySelector = (sel) => elements.find((e) => matches(e, sel)) || null;
  doc.querySelectorAll = (sel) => elements.filter((e) => matches(e, sel));
  doc.getElementById = (id) => elements.find((e) => e.attrs.id === id) || null;

  class FakeIO {
    constructor(cb) { this.cb = cb; this.targets = new Set(); env.ios.push(this); }
    observe(t) { this.targets.add(t); }
    unobserve(t) { this.targets.delete(t); }
    disconnect() { this.targets.clear(); }
  }
  const win = new Target();
  const ctx = {
    document: doc,
    navigator: { connection: opts.saveData ? { saveData: true } : {} },
    performance: { now: () => env.clock },
    setTimeout: (fn, ms) => { const id = env.timers.length + 1; env.timers.push({ id, at: env.clock + ms, fn, done: false }); return id; },
    clearTimeout: (id) => { const t = env.timers.find((x) => x.id === id); if (t) { t.done = true; } },
    matchMedia: (q) => ({ matches: opts.reduce && q.includes('prefers-reduced-motion: reduce') }),
    innerWidth: 390, innerHeight: 800,
    addEventListener: win.addEventListener.bind(win),
    removeEventListener: win.removeEventListener.bind(win),
    Date, Math, Object, Number, String, isFinite, Promise,
  };
  for (const k of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(ctx, k, { get() { env.storageTouched.push(k); return null; } });
  }
  Object.defineProperty(doc, 'cookie', { get() { env.storageTouched.push('cookie'); return ''; }, set() { env.storageTouched.push('cookie'); } });
  if (opts.io) { ctx.IntersectionObserver = FakeIO; }
  if (opts.gtag === true) { ctx.gtag = (cmd, name, params) => { env.calls.push({ cmd, name, params }); }; }
  if (opts.gtag === 'throws') { ctx.gtag = () => { throw new Error('blocked'); }; }
  ctx.window = ctx;
  vm.createContext(ctx);
  env.ctx = ctx; env.doc = doc; env.win = win; env.elements = elements;

  env.run = () => vm.runInContext(MAIN_JS, ctx, { filename: 'main.js' });
  // vm の中で作られたオブジェクトは比較のため素のオブジェクトにする
  env.events = (name) => env.calls.filter((c) => c.name === name).map((c) => JSON.parse(JSON.stringify(c.params)));
  env.names = () => env.calls.map((c) => c.name);
  env.reset = () => { env.calls.length = 0; };
  env.tick = (ms) => {
    const end = env.clock + ms;
    for (;;) {
      const due = env.timers.filter((t) => !t.done && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) { break; }
      env.clock = due.at; due.done = true; due.fn();
    }
    env.clock = end;
  };
  env.links = () => elements.filter((e) => e.tagName === 'A' && 'data-shop' in e.attrs);
  env.link = (linkId) => elements.find((e) => e.attrs['data-link-id'] === linkId);
  env.videos = () => elements.filter((e) => e.tagName === 'VIDEO');
  env.video = (suffix) => env.videos().find((v) => (v.attrs['data-analytics-video'] || '').endsWith(suffix));
  env.button = (videoHtmlId) => elements.find((e) => e.tagName === 'BUTTON' && e.attrs['data-video-play'] === videoHtmlId);
  env.intersect = (el, ratio) => {
    for (const io of env.ios) {
      if (io.targets.has(el)) { io.cb([{ target: el, isIntersecting: ratio > 0, intersectionRatio: ratio }]); }
    }
  };
  env.click = (el, props) => {
    const child = new El('span', {}); child.parent = el; // 中の文字をクリックしても拾えること
    const ev = Object.assign({ button: 0, detail: 1 }, props || {});
    return el.dispatch('click', Object.assign(ev, { target: child, bubbleTo: doc })); // 要素 → document へ伝わる
  };
  env.auxclick = (el, button) => {
    const child = new El('span', {}); child.parent = el;
    return el.dispatch('auxclick', { button, target: child, bubbleTo: doc });
  };
  env.setVisibility = (state) => { doc.visibilityState = state; doc.dispatch('visibilitychange'); };
  // 再生を秒単位で進める（250ms ごとに timeupdate。終端で pause → ended）
  env.advance = (v, secs) => {
    for (let i = 0; i < Math.round(secs * 4); i++) {
      if (v.paused) { env.tick(250); continue; }
      env.tick(250);
      v.currentTime = Math.min(v.duration, v.currentTime + 0.25);
      v.dispatch('timeupdate');
      if (v.currentTime >= v.duration) { v.paused = true; v.ended = true; v.dispatch('pause'); v.dispatch('ended'); break; }
    }
  };
  env.seek = (v, t) => {
    v.seeking = true; v.dispatch('seeking'); v.currentTime = t; v.seeking = false; v.dispatch('seeked'); v.dispatch('timeupdate');
    if (t >= v.duration && !v.paused) { v.paused = true; v.ended = true; v.dispatch('pause'); v.dispatch('ended'); }
  };
  // 標準コントロール（native controls）で再生：契機を確かめられないので unknown になるはず
  env.nativePlay = (v) => {
    v.dispatch('pointerdown');
    if (v.ended) { v.currentTime = 0; v.ended = false; }
    v.paused = false; v.dispatch('play'); v.dispatch('playing');
  };
  return env;
}

const flush = () => new Promise((r) => setImmediate(r));
const MIDDLE_PRODUCT = 'middle:product:hario-mss-1tb:amazon';
const MIDDLE_SEARCH = 'middle:search:adjustable-coffee-mill:rakuten';
const END_PRODUCT = 'end:product:hario-mss-1tb:amazon';
const END_SEARCH = 'end:search:coarse-ground-coffee-french-press:amazon';

// ------------------------------------------------------------------ 生成HTMLの前提
test('生成HTMLにリンク・動画の計測属性がある（中ほど・末尾とも商品例と種類検索を区別）', () => {
  const env = makeEnv();
  const links = env.links();
  assert.ok(links.length >= 8);
  for (const a of links) {
    for (const k of ['data-shop', 'data-item', 'data-placement', 'data-content-item-id', 'data-item-type', 'data-slot', 'data-link-id']) {
      assert.ok(a.attrs[k], `${k} がない: ${a.attrs.href}`);
    }
  }
  const ids = links.map((a) => a.attrs['data-link-id']);
  assert.equal(new Set(ids).size, ids.length, 'link_id が重複');
  for (const id of [MIDDLE_PRODUCT, MIDDLE_SEARCH, END_PRODUCT, END_SEARCH]) { assert.ok(env.link(id), id); }
  assert.equal(env.link(END_PRODUCT).attrs['data-item-type'], 'product');
  assert.equal(env.link(END_SEARCH).attrs['data-item-type'], 'category_search');
  assert.equal(env.link(MIDDLE_PRODUCT).attrs['data-placement'], 'product');
  assert.equal(env.link(MIDDLE_SEARCH).attrs['data-placement'], 'middle');
  assert.equal(env.link(END_SEARCH).attrs['data-placement'], 'end');
});

// ------------------------------------------------------------------ 記事閲覧
test('article_view はページ読み込みごとに1回、記事IDと計測版つき', () => {
  const env = makeEnv();
  env.run();
  assert.deepEqual(env.events('article_view'), [{ measurement_version: 'coffee_v2', article_id: 'coffee-grind-size-guide' }]);
});

test('再初期化（main.js を2回実行）でもイベントとリスナーを重ねない', () => {
  const env = makeEnv();
  env.run(); env.run();
  assert.equal(env.events('article_view').length, 1);
  env.click(env.link(MIDDLE_PRODUCT));
  assert.equal(env.events('affiliate_click').length, 1);
  assert.equal(env.doc.listenerCount('click'), 1);
});

test('ページ遷移後（新しいページ読み込み）は状態が初期化され、ストレージを使わない', () => {
  const a = makeEnv(); a.run(); a.click(a.link(MIDDLE_PRODUCT));
  const b = makeEnv(); b.run(); b.click(b.link(MIDDLE_PRODUCT));
  assert.equal(b.events('article_view').length, 1);
  assert.equal(b.events('affiliate_first_click').length, 1);
  assert.equal(b.events('article_affiliate_click').length, 1);
  assert.deepEqual([...a.storageTouched, ...b.storageTouched], []);
});

test('BFCache から戻ったら新しい閲覧として数え、リスナーは重ねない', () => {
  const env = makeEnv(); env.run();
  env.click(env.link(MIDDLE_PRODUCT));
  env.win.dispatch('pagehide', { persisted: true });
  env.win.dispatch('pageshow', { persisted: false }); // 通常の表示では何もしない
  assert.equal(env.events('article_view').length, 1);
  env.win.dispatch('pageshow', { persisted: true });
  assert.equal(env.events('article_view').length, 2);
  env.click(env.link(MIDDLE_PRODUCT));
  assert.equal(env.events('affiliate_click').length, 2);
  assert.equal(env.events('affiliate_first_click').length, 2);
  assert.equal(env.events('article_affiliate_click').length, 2);
});

// ------------------------------------------------------------------ リンク
test('クリック：既存4項目＋リンク共通項目、遷移を妨げない、関連イベントの順序', () => {
  const env = makeEnv(); env.run(); env.reset();
  const a = env.link(MIDDLE_PRODUCT);
  const ev = env.click(a);
  assert.equal(ev.defaultPrevented, false);
  assert.deepEqual(env.names(), ['affiliate_impression', 'affiliate_click', 'affiliate_first_click', 'article_affiliate_click']);
  const c = env.events('affiliate_click')[0];
  assert.equal(c.shop, 'amazon');
  assert.equal(c.item, 'HARIO コーヒーミル・セラミックスリム');
  assert.equal(c.placement, 'product');
  assert.equal(c.link_url, a.attrs.href);
  assert.ok(c.link_url.includes('tag=homecoffeegui-22'));
  assert.equal(c.content_item_id, 'product:hario-mss-1tb');
  assert.equal(c.item_type, 'product');
  assert.equal(c.slot, 'middle');
  assert.equal(c.link_id, MIDDLE_PRODUCT);
  assert.equal(c.article_id, 'coffee-grind-size-guide');
  assert.equal(c.measurement_version, 'coffee_v2');
  assert.equal(c.video_state, 'none');
  assert.equal(c.transport_type, 'beacon');
  assert.ok(Object.keys(c).length <= 25, 'GA4 のパラメータ上限');
  assert.deepEqual(env.events('article_affiliate_click')[0], { measurement_version: 'coffee_v2', article_id: 'coffee-grind-size-guide', transport_type: 'beacon' });
});

test('連打：click は操作回数、first_click・impression はリンクごと1回、記事のクリックは1回', () => {
  const env = makeEnv(); env.run();
  for (let i = 0; i < 3; i++) { env.click(env.link(MIDDLE_PRODUCT)); }
  env.click(env.link(END_SEARCH));
  assert.equal(env.events('affiliate_click').length, 4);
  assert.deepEqual(env.events('affiliate_first_click').map((p) => p.link_id), [MIDDLE_PRODUCT, END_SEARCH]);
  assert.deepEqual(env.events('affiliate_impression').map((p) => p.link_id), [MIDDLE_PRODUCT, END_SEARCH]);
  assert.equal(env.events('article_affiliate_click').length, 1);
});

test('Enter（キーボードの click）・中クリック（auxclick button=1）を数え、二重に数えない', () => {
  const env = makeEnv(); env.run();
  env.click(env.link(MIDDLE_PRODUCT), { detail: 0 }); // Enter キー
  assert.equal(env.events('affiliate_click').length, 1);
  env.auxclick(env.link(MIDDLE_SEARCH), 1);
  assert.equal(env.events('affiliate_click').length, 2);
  env.click(env.link(MIDDLE_SEARCH), { button: 1 }); // 中ボタンの click が来るブラウザーでも二重にしない
  env.auxclick(env.link(MIDDLE_SEARCH), 2);          // 右クリックは数えない
  assert.equal(env.events('affiliate_click').length, 2);
  assert.equal(env.events('affiliate_click')[1].link_id, MIDDLE_SEARCH);
});

test('商品リンク以外のクリックは計測しない', () => {
  const env = makeEnv(); env.run(); env.reset();
  const other = env.elements.find((e) => e.tagName === 'A' && !('data-shop' in e.attrs));
  env.click(other);
  assert.deepEqual(env.names(), []);
});

test('露出：50%以上が前面タブで連続1秒、途中で外れたらやり直し、link_id ごと1回', () => {
  const env = makeEnv(); env.run(); env.reset();
  const a = env.link(END_PRODUCT);
  env.intersect(a, 0.6); env.tick(999);
  assert.equal(env.events('affiliate_impression').length, 0);
  env.tick(1);
  assert.equal(env.events('affiliate_impression').length, 1);
  const imp = env.events('affiliate_impression')[0];
  assert.equal(imp.impression_reason, 'viewport');
  assert.equal(imp.video_state, 'none');
  assert.equal(imp.link_id, END_PRODUCT);
  assert.equal(imp.slot, 'end');
  env.intersect(a, 0); env.intersect(a, 0.6); env.tick(2000);
  assert.equal(env.events('affiliate_impression').length, 1);
  // 途中リセット
  const b = env.link(END_SEARCH);
  env.intersect(b, 0.6); env.tick(500); env.intersect(b, 0.3); env.tick(600);
  env.intersect(b, 0.6); env.tick(999);
  assert.equal(env.events('affiliate_impression').length, 1);
  env.tick(1);
  assert.equal(env.events('affiliate_impression').length, 2);
});

test('露出：50%未満では数えない', () => {
  const env = makeEnv(); env.run();
  env.intersect(env.link(END_PRODUCT), 0.49); env.tick(5000);
  assert.equal(env.events('affiliate_impression').length, 0);
});

test('非表示タブでは露出の時計を止め、前面に戻ったら連続1秒を測り直す', () => {
  const env = makeEnv(); env.run();
  const a = env.link(END_PRODUCT);
  env.intersect(a, 0.8); env.tick(600);
  env.setVisibility('hidden'); env.tick(5000);
  assert.equal(env.events('affiliate_impression').length, 0);
  env.setVisibility('visible'); env.tick(999);
  assert.equal(env.events('affiliate_impression').length, 0);
  env.tick(1);
  assert.equal(env.events('affiliate_impression').length, 1);
});

test('1秒より前にクリック：先に interaction の露出を送り、あとから viewport を重ねない', () => {
  const env = makeEnv(); env.run(); env.reset();
  const a = env.link(MIDDLE_SEARCH);
  env.intersect(a, 0.9); env.tick(300);
  env.click(a);
  assert.deepEqual(env.names().slice(0, 2), ['affiliate_impression', 'affiliate_click']);
  assert.equal(env.events('affiliate_impression')[0].impression_reason, 'interaction');
  env.tick(3000);
  assert.equal(env.events('affiliate_impression').length, 1);
});

test('露出時の動画状態を固定し、first_click はその値、click はクリック時点の値', async () => {
  const env = makeEnv(); env.run();
  const a = env.link(END_PRODUCT);
  env.intersect(a, 0.9); env.tick(1000);
  assert.equal(env.events('affiliate_impression')[0].video_state, 'none');
  const v = env.video(':explainer');
  env.intersect(v, 0.8); await flush();
  assert.equal(env.events('video_start')[0].play_origin, 'auto');
  env.click(a);
  assert.equal(env.events('affiliate_click')[0].video_state, 'auto_started');
  assert.equal(env.events('affiliate_first_click')[0].video_state, 'none');
  assert.equal(env.events('affiliate_first_click')[0].impression_reason, 'viewport');
  // クリック先行のリンクは、クリック時点の状態で露出を固定
  env.click(env.link(MIDDLE_PRODUCT));
  const imp2 = env.events('affiliate_impression')[1];
  assert.equal(imp2.impression_reason, 'interaction');
  assert.equal(imp2.video_state, 'auto_started');
  assert.equal(env.events('affiliate_first_click')[1].video_state, 'auto_started');
});

test('IntersectionObserver がない：自動再生・viewport 露出なし、クリックと手動再生は計測', async () => {
  const env = makeEnv({ io: false }); env.run();
  env.tick(5000);
  assert.equal(env.events('affiliate_impression').length, 0);
  env.click(env.link(END_PRODUCT));
  assert.equal(env.events('affiliate_impression')[0].impression_reason, 'interaction');
  assert.equal(env.events('affiliate_click').length, 1);
  const v = env.video(':explainer');
  assert.equal(v.playCalls, 0);
  env.click(env.button('video-explainer')); await flush();
  assert.equal(env.events('video_start')[0].play_origin, 'manual');
});

test('gtag がない・gtag が例外を投げる：UIとリンク移動を妨げない', async () => {
  for (const gtag of [false, 'throws']) {
    const env = makeEnv({ gtag }); env.run();
    const ev = env.click(env.link(MIDDLE_PRODUCT));
    assert.equal(ev.defaultPrevented, false);
    const v = env.video(':explainer');
    env.click(env.button('video-explainer')); await flush();
    assert.equal(v.paused, false);
    assert.equal(env.button('video-explainer').textContent, '一時停止');
  }
});

test('低速読込：gtag があとから定義されても以後のイベントは送る。playing が来るまで開始にしない', async () => {
  const env = makeEnv({ gtag: false }); env.run();
  const calls = [];
  env.ctx.gtag = (cmd, name, params) => calls.push({ name, params });
  env.click(env.link(MIDDLE_PRODUCT));
  assert.ok(calls.some((c) => c.name === 'affiliate_click'));
  const v = env.video(':explainer');
  v.playMode = 'stall';
  env.click(env.button('video-explainer')); await flush();
  assert.ok(!calls.some((c) => c.name === 'video_start'));
  env.tick(3000); v.dispatch('playing');
  const start = calls.filter((c) => c.name === 'video_start');
  assert.equal(start.length, 1);
  assert.equal(start[0].params.play_origin, 'manual');
});

// ------------------------------------------------------------------ 動画
test('自動再生の成功：画面内60%・消音で1回だけ、playing で video_start（auto, html5）', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  env.intersect(v, 0.5); await flush();
  assert.equal(v.playCalls, 0);
  env.intersect(v, 0.7); await flush();
  assert.equal(v.playCalls, 1);
  assert.equal(v.muted, true);
  assert.deepEqual(env.events('video_start'), [{ measurement_version: 'coffee_v2', article_id: 'coffee-grind-size-guide',
    video_id: 'coffee-grind-size-guide:explainer', play_origin: 'auto', video_title: v.attrs['aria-label'], video_provider: 'html5' }]);
  assert.equal(env.events('video_manual_start').length, 0);
  env.intersect(v, 0.9); await flush();
  assert.equal(v.playCalls, 1);
});

test('自動再生が拒否：開始イベントを作らず、その後の手動再生は manual', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  v.playMode = 'reject';
  env.intersect(v, 0.8); await flush();
  assert.equal(env.events('video_start').length, 0);
  v.playMode = 'resolve';
  env.click(env.button('video-explainer')); await flush();
  assert.equal(env.events('video_start')[0].play_origin, 'manual');
  assert.equal(env.events('video_manual_start').length, 1);
});

test('初回が手動：video_start と video_manual_start（manual）、自動再生しない', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  env.click(env.button('video-explainer')); await flush();
  assert.equal(env.events('video_start')[0].play_origin, 'manual');
  assert.equal(env.events('video_manual_start')[0].play_origin, 'manual');
  env.intersect(v, 0.8); await flush();
  assert.equal(v.playCalls, 1);
});

test('auto のあとに手動：play_origin は auto のまま、video_manual_start を1回、開始は増やさない', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  const btn = env.button('video-explainer');
  env.intersect(v, 0.8); await flush();
  assert.equal(btn.textContent, '一時停止');
  env.click(btn); // 一時停止
  assert.equal(v.paused, true);
  assert.equal(btn.textContent, '動画を再生');
  env.click(btn); await flush(); // 手動で再生
  env.click(btn); env.click(btn); await flush(); // もう一度停止・再生
  assert.equal(env.events('video_start').length, 1);
  assert.deepEqual(env.events('video_manual_start').map((p) => p.play_origin), ['auto']);
  env.intersect(env.link(END_PRODUCT), 1); env.tick(1000);
  assert.equal(env.events('affiliate_impression')[0].video_state, 'manual_started');
});

test('標準コントロールでの再生は契機を確かめられないので unknown、手動扱いにしない', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  env.nativePlay(v);
  assert.equal(env.events('video_start')[0].play_origin, 'unknown');
  assert.equal(env.events('video_manual_start').length, 0);
  env.intersect(env.link(END_PRODUCT), 1); env.tick(1000);
  assert.equal(env.events('affiliate_impression')[0].video_state, 'unknown');
  // 自動再生の後の native 再生も manual にしない
  const env2 = makeEnv(); env2.run();
  const v2 = env2.video(':explainer');
  env2.intersect(v2, 0.8); await flush();
  v2.pause(); env2.nativePlay(v2);
  assert.equal(env2.events('video_manual_start').length, 0);
});

test('一時停止→再開・バッファ復帰で video_start を増やさない', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  env.click(env.button('video-explainer')); await flush();
  env.advance(v, 2); v.pause(); env.tick(5000);
  env.nativePlay(v); env.advance(v, 1);
  v.dispatch('waiting'); env.tick(3000); v.dispatch('playing');
  assert.equal(env.events('video_start').length, 1);
});

test('実視聴で動画尺の50%に初めて届いたら video_engaged を1回', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer'); // duration 20 秒
  env.click(env.button('video-explainer')); await flush();
  env.advance(v, 9.5);
  assert.equal(env.events('video_engaged').length, 0);
  env.advance(v, 0.75);
  assert.equal(env.events('video_engaged').length, 1);
  assert.equal(env.events('video_engaged')[0].manual_engaged, 'yes');
  assert.equal(env.events('video_engaged')[0].play_origin, 'manual');
  env.advance(v, 5);
  assert.equal(env.events('video_engaged').length, 1);
  env.intersect(env.link(END_PRODUCT), 1); env.tick(1000);
  assert.equal(env.events('affiliate_impression')[0].video_state, 'manual_engaged');
});

test('自動で11秒見たあと、手動で再開してすぐクリックしても manual_started のまま', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  env.intersect(v, 0.8); await flush();
  env.advance(v, 11);
  assert.equal(env.events('video_engaged')[0].manual_engaged, 'no');
  v.pause(); env.click(env.button('video-explainer')); await flush();
  env.click(env.link(END_PRODUCT));
  assert.equal(env.events('affiliate_click')[0].video_state, 'manual_started');
  assert.equal(env.events('video_manual_start').length, 1);
  assert.equal(env.events('video_manual_engaged').length, 0);
  env.advance(v, 9);
  assert.equal(env.events('video_complete')[0].manual_engaged, 'no');

  // 再視聴の手動分だけを足し、以前に自動で engaged が出ていても手動関与を別に送る。
  env.click(env.button('video-explainer')); await flush();
  env.advance(v, 1);
  assert.equal(env.events('video_manual_engaged').length, 1);
  const p = env.events('video_manual_engaged')[0];
  assert.equal(p.play_origin, 'auto');
  assert.equal(p.manual_engaged, 'yes');
  assert.equal(p.measurement_version, 'coffee_v2');
  assert.equal(p.article_id, 'coffee-grind-size-guide');
  env.click(env.link(END_SEARCH));
  assert.equal(env.events('affiliate_click')[1].video_state, 'manual_engaged');
  env.advance(v, 12);
  assert.equal(env.events('video_manual_engaged').length, 1);
  assert.equal(env.events('video_engaged').length, 1);
  assert.equal(env.events('video_manual_start').length, 1);
});

test('自動と手動の合計が50%を超えても手動視聴だけが50%未満なら手動関与ではない', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  env.intersect(v, 0.8); await flush();
  env.advance(v, 8);
  v.pause(); env.click(env.button('video-explainer')); await flush();
  env.advance(v, 2);
  assert.equal(env.events('video_engaged')[0].manual_engaged, 'no');
  assert.equal(env.events('video_manual_engaged').length, 0);
  env.advance(v, 8);
  assert.equal(env.events('video_manual_engaged').length, 1);
  env.advance(v, 2);
  assert.equal(env.events('video_complete')[0].manual_engaged, 'yes');
});

test('手動の後でも、停止から標準コントロールで再開した時間を手動視聴へ足さない', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  env.click(env.button('video-explainer')); await flush();
  env.advance(v, 2); v.pause();
  env.nativePlay(v); env.advance(v, 10);
  assert.equal(env.events('video_engaged')[0].manual_engaged, 'no');
  assert.equal(env.events('video_manual_engaged').length, 0);
  env.click(env.link(END_PRODUCT));
  assert.equal(env.events('affiliate_click')[0].video_state, 'manual_started');
});

test('バッファ待ちや小さなシークで手動視聴のしきい値を超えない', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  env.click(env.button('video-explainer')); await flush();
  env.advance(v, 9.75);
  v.dispatch('waiting'); env.tick(1000);
  v.dispatch('playing');
  // seeking が配信される頃にはフラグが落ちている場合も、飛ばした時間は数えない。
  v.currentTime += 0.25; v.dispatch('seeking'); v.dispatch('seeked');
  assert.equal(env.events('video_manual_engaged').length, 0);
  env.advance(v, 0.25);
  assert.equal(env.events('video_manual_engaged').length, 1);
});

test('停止中・非表示タブ・画面外の時間は実視聴に足さない', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  env.click(env.button('video-explainer')); await flush();
  env.advance(v, 4);
  env.setVisibility('hidden'); env.advance(v, 6); env.setVisibility('visible');
  v.rect = { left: 0, top: 900, right: 390, bottom: 1120, width: 390, height: 220 }; // 画面外
  env.win.dispatch('scroll'); env.advance(v, 6);
  v.rect = { left: 0, top: 100, right: 390, bottom: 320, width: 390, height: 220 };
  env.win.dispatch('scroll');
  v.pause(); env.tick(60000); // 停止中
  env.nativePlay(v); env.advance(v, 4); // 終端（20秒）へ
  assert.equal(env.events('video_engaged').length, 0, '見えていた再生は約8秒');
  const done = env.events('video_complete');
  assert.equal(done.length, 1);
  assert.ok(done[0].watched_percent >= 35 && done[0].watched_percent <= 45, String(done[0].watched_percent));
});

test('画面外に出た自動再生の動画は一時停止する（既存の挙動）', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  env.intersect(v, 0.8); await flush();
  assert.equal(v.paused, false);
  env.intersect(v, 0.2);
  assert.equal(v.paused, true);
});

test('終端へのシーク：video_complete は1回、watched_percent は実視聴の分だけ、engaged にならない', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  env.click(env.button('video-explainer')); await flush();
  env.advance(v, 1);
  env.seek(v, 20);
  const done = env.events('video_complete');
  assert.equal(done.length, 1);
  assert.ok(done[0].watched_percent <= 10, String(done[0].watched_percent));
  assert.equal(done[0].manual_engaged, 'no');
  assert.equal(env.events('video_manual_engaged').length, 0);
  assert.equal(env.events('video_engaged').length, 0);
});

test('再視聴：video_start・video_complete は初回だけ、ボタンは「もう一度見る」', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  const btn = env.button('video-explainer');
  env.intersect(v, 0.8); await flush();
  env.advance(v, 21);
  assert.equal(btn.textContent, 'もう一度見る');
  const first = env.events('video_complete');
  assert.equal(first.length, 1);
  assert.equal(first[0].play_origin, 'auto');
  assert.equal(first[0].manual_engaged, 'no');
  assert.ok(first[0].watched_percent >= 95);
  env.click(btn); await flush();
  env.advance(v, 21);
  assert.equal(env.events('video_start').length, 1);
  assert.equal(env.events('video_complete').length, 1);
  assert.equal(env.events('video_manual_start').length, 1);
});

test('video_start がない ended では video_complete を送らない', () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  v.dispatch('ended');
  assert.equal(env.events('video_complete').length, 0);
});

test('動きを減らす設定・データ節約：自動再生しないが、手動再生とリンク計測はできる', async () => {
  for (const opt of [{ reduce: true }, { saveData: true }]) {
    const env = makeEnv(opt); env.run();
    const v = env.video(':explainer');
    env.intersect(v, 1); await flush();
    assert.equal(v.playCalls, 0);
    env.click(env.button('video-explainer')); await flush();
    assert.equal(env.events('video_start')[0].play_origin, 'manual');
    env.intersect(env.link(END_PRODUCT), 1); env.tick(1000);
    assert.equal(env.events('affiliate_impression').length, 1);
  }
});

test('手動専用の動画（data-play-in-view なし）も計測し、自動再生しない', async () => {
  const env = makeEnv({ page: PAGE_BREW }); env.run();
  const demo = env.video(':brew-demo');
  assert.ok(demo, 'brew-demo の動画');
  assert.equal('data-play-in-view' in demo.attrs, false);
  env.intersect(demo, 1); await flush();
  assert.equal(demo.playCalls, 0);
  env.click(env.button('video-brew-demo')); await flush();
  const s = env.events('video_start');
  assert.equal(s.length, 1);
  assert.equal(s[0].video_id, 'hand-drip-taste-adjustment:brew-demo');
  assert.equal(s[0].play_origin, 'manual');
  // 同じページの図解動画は別の video_id で数える
  env.intersect(env.video(':explainer'), 0.8); await flush();
  assert.deepEqual(env.events('video_start').map((p) => p.video_id),
    ['hand-drip-taste-adjustment:brew-demo', 'hand-drip-taste-adjustment:explainer']);
});

test('購入・売上のイベントを送らず、すべてのイベントに coffee_v2 と記事IDが付く', async () => {
  const env = makeEnv(); env.run();
  const v = env.video(':explainer');
  env.intersect(v, 0.8); await flush();
  env.advance(v, 21);
  env.intersect(env.link(END_PRODUCT), 1); env.tick(1000);
  env.click(env.link(END_PRODUCT));
  env.click(env.link(MIDDLE_SEARCH));
  v.pause(); env.click(env.button('video-explainer')); await flush();
  env.advance(v, 10);
  const allowed = new Set(['article_view', 'affiliate_impression', 'affiliate_click', 'affiliate_first_click', 'article_affiliate_click',
    'video_start', 'video_manual_start', 'video_engaged', 'video_manual_engaged', 'video_complete']);
  for (const c of env.calls) {
    assert.equal(c.cmd, 'event');
    assert.ok(allowed.has(c.name), c.name);
    assert.equal(c.params.measurement_version, 'coffee_v2', c.name);
    assert.equal(c.params.article_id, 'coffee-grind-size-guide', c.name);
    assert.ok(!('value' in c.params) && !('items' in c.params) && !('currency' in c.params), c.name);
  }
  assert.deepEqual([...new Set(env.names())].sort(), [...allowed].sort());
});
