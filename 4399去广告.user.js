// ==UserScript==
// @name         4399 广告修复助手 · canPlayAd 修复版
// @namespace    行简/腾讯元宝AI
// @version      FIX-4.0
// @description  修复 canPlayAd 无限自递归（api.js:33）导致的 10001 回调爆栈：接管并安全化 canPlayAd、投递期间防重入、自动探测回调载荷形态并记忆、捕获首个异常堆栈、抑制重试风暴。含常驻诊断条与一键报告。
// @match        *://*/*
// @exclude      *://*.gov.cn/*
// @exclude      *://*.alipay.com/*
// @exclude      *://*.paypal.com/*
// @exclude      *://*bank*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

// ==UserScript==
// @name         4399 广告修复助手 · canPlayAd 修复版-本注释为仅4399网页时显示的。
// @namespace    行简/腾讯元宝AI
// @version      FIX-4.0
// @description  修复 canPlayAd 无限自递归（api.js:33）导致的 10001 回调爆栈：接管并安全化 canPlayAd、投递期间防重入、自动探测回调载荷形态并记忆、捕获首个异常堆栈、抑制重试风暴。含常驻诊断条与一键报告。
// @match        *://4399.com/*
// @match        *://*.4399.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
  const D = W.document;
  const noop = function () {};
  const safe = function (fn) {
    try { return fn.apply(null, [].slice.call(arguments, 1)); }
    catch (e) { try { REC.err('safe:' + ((e && e.message) || e)); } catch (e2) {} return undefined; }
  };
  const IS_TOP = (function () { try { return W.top === W.self; } catch (e) { return false; } })();

  /* ============ 诊断记录 ============ */
  const REC = {
    frameId: (function () { try { return IS_TOP ? 'TOP' : location.href.slice(0, 80); } catch (e) { return '?'; } })(),
    h5Found: false, h5Hooked: false,
    playAdCalls: 0, cbCodes: [], cbErrors: [], errs: [],
    nestedBlocked: 0, suppressed: 0, delivered10001: 0,
    canPlayAdCalls: 0, canPlayAdPatched: false, canPlayAdBlocked: 0,
    okVariant: '', variantLog: [], firstStack: '', failSessions: 0,
    err(m) { try { if (this.errs.length < 40) this.errs.push(String(m).slice(0, 200)); } catch (e) {} },
    cb(code) { try { this.cbCodes.push(code); } catch (e) {} }
  };
  W.__AD_DIAG = W.__AD_DIAG || [];
  safe(function () { W.__AD_DIAG.push(REC); });

  /* ==================== 配置 ==================== */
  const CFG_KEY = 'yb4399_ad_fix_v4';
  const DEFAULTS = {
    enabled: true,
    mode: 'skip',
    sendStart: true,         // 先发 10000
    flowDelay: 300,          // 10000 → 10001 间隔(ms)
    preferredVariant: '',    // 上次成功的载荷形态，下次优先试（v4 起重置）
    suppressMs: 1500,        // 送达后抑制游戏重试的窗口(ms)，0=不抑制
    videoUrl: '', videoInNewTab: false,
    platformUrl: 'https://example.com', holdSeconds: 15,
    turbo: false, autoClickSkip: true, showBar: true
  };
  const hasGM = typeof GM_setValue === 'function' && typeof GM_getValue === 'function';
  function loadCfg() {
    let raw = null;
    try { raw = hasGM ? GM_getValue(CFG_KEY, null) : W.localStorage.getItem(CFG_KEY); } catch (e) {}
    const c = Object.assign({}, DEFAULTS);
    if (raw) { try { Object.assign(c, typeof raw === 'string' ? JSON.parse(raw) : raw); } catch (e) {} }
    return c;
  }
  let cfg = loadCfg();
  function saveCfg(c) { try { const r = JSON.stringify(c); hasGM ? GM_setValue(CFG_KEY, r) : W.localStorage.setItem(CFG_KEY, r); } catch (e) {} }

  /* ==================== 10001 载荷变体 ====================
     证据：v2 中前两种载荷抛 Maximum call stack size exceeded，
     第三种 {code, result, message} 未抛异常 → 游戏按载荷形态分支。
     本版依次尝试，首个不抛异常即采用并记住。                     */
  const VARIANTS = [
    { n: 'A_data',   f: function () { return { code: 10001, message: '播放结束', data: {} }; } },
    { n: 'B_result', f: function () { return { code: 10001, result: 10001, message: '播放结束' }; } },
    { n: 'C_msg',    f: function () { return { code: 10001, message: '播放结束' }; } },
    { n: 'D_plain',  f: function () { return { code: 10001 }; } },
    { n: 'E_num',    f: function () { return 10001; } },
    { n: 'F_ended',  f: function () { return { code: 10001, message: '播放结束', data: { isEnded: true, verify: true } }; } }
  ];

  function orderedVariants() {
    const list = VARIANTS.slice();
    const pref = cfg.preferredVariant;
    if (pref) {
      for (let i = 0; i < list.length; i++) {
        if (list[i].n === pref && i > 0) { const p = list.splice(i, 1)[0]; list.unshift(p); break; }
      }
    }
    return list;
  }

  let delivering = 0, broadcasting = false, lastDeliverAt = 0, inCanGuard = false;

  // 依次尝试各形态，返回是否送达
  function deliver10001(fn) {
    if (typeof fn !== 'function') return false;
    const list = orderedVariants();
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      delivering++;
      const prevCanGuard = inCanGuard; inCanGuard = false;   // 允许游戏内部校验，但版本是安全版
      let ok = false, em = '';
      try {
        fn(v.f());
        ok = true;
      } catch (e) {
        em = (e && e.message) || String(e);
        if (!REC.firstStack) REC.firstStack = String((e && e.stack) || em).slice(0, 900);
      } finally {
        delivering--;
        inCanGuard = prevCanGuard;
      }
      if (ok) {
        REC.okVariant = v.n;
        REC.variantLog.push(v.n + ':ok');
        REC.delivered10001++;
        REC.cb(10001);
        if (cfg.preferredVariant !== v.n) { cfg.preferredVariant = v.n; saveCfg(cfg); }
        return true;
      }
      REC.variantLog.push(v.n + ':' + em.slice(0, 40));
      REC.cbErrors.push(em);
      REC.err('cb10001[' + v.n + ']:' + em);
    }
    REC.failSessions++;
    return false;
  }

  /* ==================== 接管官方 SDK ==================== */
  function wrapH5API(api) {
    if (!api || typeof api !== 'object' || api.__ybHooked) return api;
    safe(function () {
      REC.h5Found = true;
      const origPlay = typeof api.playAd === 'function' ? api.playAd.bind(api) : null;
      const origCall = typeof api.callPlayAd === 'function' ? api.callPlayAd.bind(api) : null;

      api.playAd = function (cb) {
        REC.playAdCalls++;

        // 抑制窗口：刚送达过，游戏立刻重试的一律吞掉，打断 9 连调用风暴
        if (cfg.suppressMs > 0 && lastDeliverAt && (Date.now() - lastDeliverAt) < cfg.suppressMs) {
          REC.suppressed++;
          return undefined;
        }
        // 递归熔断：发码期间嵌套调用直接忽略
        if (delivering > 0 || broadcasting) { REC.nestedBlocked++; return undefined; }
        if (!cfg.enabled) return origPlay ? origPlay(cb) : undefined;

        const fn = (typeof cb === 'function') ? cb : null;

        // 第一步：开始播放
        if (cfg.sendStart && fn) {
          delivering++;
          try { fn({ code: 10000, message: '开始播放', data: {} }); REC.cb(10000); }
          catch (e) { REC.err('cb10000:' + ((e && e.message) || e)); }
          finally { delivering--; }
        }

        function finish() {
          const ok = deliver10001(fn);
          if (ok) lastDeliverAt = Date.now();
          broadcastAdSuccess();
          render();
        }

        if (cfg.mode === 'skip') {
          W.setTimeout(finish, Math.max(0, +cfg.flowDelay || 0));
        } else {
          pendingFinish = finish;
          runModeUI();
        }
        return undefined;
      };

      api.callPlayAd = function (cb) {
        if (!cfg.enabled) return origCall ? origCall(cb) : undefined;
        try { cb && cb({ canPlayAd: true, remain: 999 }); } catch (e) {}
      };

      // ★ 根因修复：SDK 的 canPlayAd 在 api.js:33 无限自递归
      //   （at Object.canPlayAd (api.js:33:5) → (api.js:33:25) 反复）
      //   游戏收到 10001 后会调它做二次校验 → 直接爆栈 → 奖励发不出
      const origCan = typeof api.canPlayAd === 'function' ? api.canPlayAd.bind(api) : null;
      api.canPlayAd = function (cb) {
        REC.canPlayAdCalls++;
        if (!cfg.enabled) return origCan ? origCan(cb) : undefined;
        if (inCanGuard) {         // 重入保护：绝不允许再进一次
          REC.canPlayAdBlocked++;
          return undefined;
        }
        inCanGuard = true;
        try {
          cb && cb({ canPlayAd: true, remain: 999, code: 0, message: 'ok' });
        } catch (e) {
          REC.err('canPlayAd cb:' + ((e && e.message) || e));
        } finally {
          inCanGuard = false;
        }
        return undefined;
      };
      REC.canPlayAdPatched = true;

      Object.defineProperty(api, '__ybHooked', { value: true, enumerable: false, configurable: true });
      REC.h5Hooked = true;
    });
    return api;
  }

  function installH5Hook() {
    safe(function () { if (W.H5API) wrapH5API(W.H5API); });
    safe(function () {
      let v = W.H5API;
      Object.defineProperty(W, 'H5API', {
        configurable: true,
        get() { return v; },
        set(nv) { v = wrapH5API(nv); }
      });
      if (v) W.H5API = v;
    });
    ['h5api', 'H5Api', 'ADSDK', 'adSdk', 'GameAD', 'gameAd', 'h5Sdk'].forEach(function (k) {
      safe(function () { if (W[k] && typeof W[k].playAd === 'function') wrapH5API(W[k]); });
    });
    safe(function () {
      const fs = D.querySelectorAll('iframe');
      REC.iframes = fs.length;
      fs.forEach(function (f) {
        try { const iw = f.contentWindow; if (iw && iw.H5API) wrapH5API(iw.H5API); } catch (e) {}
      });
    });
  }

  /* ==================== 时间加速 ==================== */
  const RealDate = W.Date;
  const rawNow = RealDate.now.bind(RealDate);
  let turboOn = false, virtualMs = 0, turboTimer = null;
  safe(function () {
    W.Date = new Proxy(RealDate, {
      construct: (t, a) => a.length ? new t(...a) : new t(rawNow() + virtualMs),
      apply: (t, s, a) => a.length ? new t(...a) : new t(rawNow() + virtualMs),
      get: (t, p) => p === 'now' ? (() => rawNow() + virtualMs) : (typeof t[p] === 'function' ? t[p].bind(t) : t[p])
    });
  });
  const rawST = W.setTimeout.bind(W), rawSI = W.setInterval.bind(W);
  W.setTimeout = function (fn, d) { return rawST.apply(W, [fn, turboOn ? Math.min(+d || 0, 4) : d].concat([].slice.call(arguments, 2))); };
  W.setInterval = function (fn, d) { return rawSI.apply(W, [fn, turboOn ? Math.max(Math.min(+d || 0, 4), 4) : d].concat([].slice.call(arguments, 2))); };
  function startTurbo() {
    if (!cfg.turbo || turboOn) return;
    turboOn = true; virtualMs = 0;
    turboTimer = rawSI(function () { virtualMs += 3000; }, 50);
    rawST(stopTurbo, 8000);
  }
  function stopTurbo() { if (!turboOn) return; turboOn = false; virtualMs = 0; if (turboTimer) { W.clearInterval(turboTimer); turboTimer = null; } }

  /* ==================== 模式①②：替身浮层 ==================== */
  let overlayEl = null, cdTimer = null, pendingFinish = null;

  function runModeUI() {
    if (cfg.mode === 'video') return runVideoMode();
    if (cfg.mode === 'platform') return runPlatformMode();
  }

  function mkOverlay(title) {
    closeOverlay();
    safe(function () {
      const wrap = D.createElement('div');
      wrap.id = 'yb4399-overlay';
      wrap.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483646;background:rgba(0,0,0,.85);' +
        'display:flex;flex-direction:column;color:#fff;font:14px/1.6 -apple-system,"Microsoft YaHei",sans-serif';
      const bar = D.createElement('div');
      bar.style.cssText = 'flex:0 0 46px;display:flex;align-items:center;justify-content:space-between;padding:0 14px;background:rgba(255,255,255,.1)';
      const t = D.createElement('span'); t.textContent = '⏳ ' + (title || '广告替身');
      const btn = D.createElement('button');
      btn.textContent = '结束并返回成功';
      btn.style.cssText = 'padding:7px 14px;border:0;border-radius:6px;background:#ff8c1a;color:#fff;cursor:pointer;font-size:13px;font-weight:600';
      btn.onclick = () => finishUI('手动结束');
      bar.appendChild(t); bar.appendChild(btn);
      const body = D.createElement('div'); body.style.cssText = 'flex:1;position:relative;overflow:hidden';
      wrap.appendChild(bar); wrap.appendChild(body);
      (D.body || D.documentElement).appendChild(wrap);
      overlayEl = { root: wrap, body: body };
    });
    return overlayEl;
  }

  function finishUI(reason) {
    closeOverlay();
    const f = pendingFinish; pendingFinish = null;
    if (f) f(); else { broadcastAdSuccess(); render(); }
    toast('已返回「观看成功」· ' + reason);
  }
  W.__yb4399_finish = function (r) { finishUI(r || '手动触发'); };

  function startCountdown(sec, box) {
    safe(function () {
      if (cfg.turbo) startTurbo();
      let left = Math.max(1, +sec || 15);
      const tip = D.createElement('div');
      tip.style.cssText = 'position:absolute;right:12px;bottom:12px;padding:7px 14px;border-radius:20px;background:rgba(0,0,0,.65);font-size:13px;z-index:3;pointer-events:none';
      (box || overlayEl).body.appendChild(tip);
      tip.textContent = left + 's 后自动返回成功';
      if (cdTimer) W.clearInterval(cdTimer);
      cdTimer = W.setInterval(function () {
        left--;
        if (left <= 0) { W.clearInterval(cdTimer); cdTimer = null; finishUI('停留结束'); }
        else tip.textContent = left + 's 后自动返回成功';
      }, 1000);
    });
  }

  function closeOverlay() {
    if (cdTimer) { W.clearInterval(cdTimer); cdTimer = null; }
    if (overlayEl) { safe(function () { overlayEl.root.remove(); }); overlayEl = null; }
  }

  function runVideoMode() {
    const url = (cfg.videoUrl || '').trim();
    if (!url) { toast('未填视频链接，按「直接跳过」处理'); finishUI('无视频链接'); return; }
    if (cfg.videoInNewTab) {
      W.open(url, '_blank');
      startCountdown(cfg.holdSeconds, mkOverlay('广告替身 · 视频（新标签）'));
      return;
    }
    const box = mkOverlay('广告替身 · 视频');
    safe(function () {
      if (/\.(mp4|webm|m3u8|ogg|mov)(\?|$)/i.test(url)) {
        const v = D.createElement('video');
        v.src = url; v.controls = true; v.autoplay = true; v.muted = true; v.playsInline = true;
        v.style.cssText = 'width:100%;height:100%;background:#000;object-fit:contain;display:block';
        v.addEventListener('ended', () => finishUI('视频播放结束'));
        v.addEventListener('error', function () {
          if (box.body.querySelector('.yb-vwarn')) return;
          const w = D.createElement('div');
          w.className = 'yb-vwarn';
          w.style.cssText = 'position:absolute;left:12px;right:12px;top:12px;z-index:4;padding:10px 12px;border-radius:8px;background:rgba(220,60,60,.92);color:#fff;font-size:13px';
          w.textContent = '视频加载失败（链接失效/跨域/需登录）。停留结束仍会返回成功，也可点右上角「结束并返回成功」。';
          box.body.appendChild(w);
        });
        box.body.appendChild(v);
        const p = v.play && v.play(); if (p && p.catch) p.catch(noop);
      } else {
        const f = D.createElement('iframe');
        f.src = url; f.style.cssText = 'width:100%;height:100%;border:0;background:#fff';
        box.body.appendChild(f);
      }
      startCountdown(cfg.holdSeconds, box);
    });
  }

  function runPlatformMode() {
    const url = (cfg.platformUrl || 'https://example.com').trim();
    const box = mkOverlay('广告替身 · 平台页');
    safe(function () {
      const f = D.createElement('iframe');
      f.src = url; f.style.cssText = 'width:100%;height:100%;border:0;background:#fff';
      f.setAttribute('referrerpolicy', 'no-referrer');
      box.body.appendChild(f);
      startCountdown(cfg.holdSeconds, box);
    });
  }

  /* ==================== 广播完成信号 ==================== */
  const adListeners = [];
  safe(function () {
    const rawAEL = W.EventTarget.prototype.addEventListener;
    W.EventTarget.prototype.addEventListener = function (type, fn, opt) {
      try {
        if (typeof type === 'string' && typeof fn === 'function' && /ad|reward|video|complete|close|advert/i.test(type)) {
          adListeners.push({ target: this, type: type, fn: fn });
        }
      } catch (e) {}
      return rawAEL.call(this, type, fn, opt);
    };
  });

  function broadcastAdSuccess() {
    if (broadcasting) return;
    broadcasting = true;
    try {
      safe(function () {
        D.querySelectorAll('video').forEach(function (v) {
          try {
            v.muted = true;
            if (isFinite(v.duration) && v.duration > 0) v.currentTime = Math.max(0, v.duration - 0.05);
            ['ended', 'timeupdate', 'canplaythrough'].forEach(t => { try { v.dispatchEvent(new Event(t)); } catch (e) {} });
          } catch (e) {}
        });
      });
      adListeners.forEach(function (r) {
        if (!/complete|reward|success|close|finish|end/i.test(r.type)) return;
        safe(function () { r.fn.call(r.target, new Event(r.type)); });
      });
      ['onAdComplete', 'onAdClose', 'onAdReward', 'adComplete', 'adCallback', 'onRewarded', 'onVideoComplete',
       '__adOnClose', 'onAdEnd', 'adSuccess', 'onAdShowEnd', 'onRewardVerified'].forEach(function (n) {
        safe(function () { if (typeof W[n] === 'function') W[n]({ success: true, code: 10001 }); });
      });
      ['adcomplete', 'ad_complete', 'adClose', 'adClosed', 'rewarded', 'reward', 'videoComplete', 'adSuccess', 'adEnd']
        .forEach(function (n) {
          safe(function () { W.dispatchEvent(new CustomEvent(n, { detail: { code: 10001 } })); });
          safe(function () { D.dispatchEvent(new CustomEvent(n, { detail: { code: 10001 } })); });
        });
      hideAdLayers();
    } finally { broadcasting = false; }
    stopTurbo();
  }

  const RE_AD_TEXT = /(看.{0,4}(视频|广告)|广告|激励|免费复活|领.{0,3}奖励|观看.{0,4}视频|广告时间)/i;
  const RE_AD_NODE = /(^|[-_ ])(ad|ads|advert|guanggao|gg|union)([-_ ]|$)|adbox|ad-wrap|ad-modal|ad-mask|ad-pop|video-ad|reward/i;
  const RE_SKIP = /^(跳过|跳过广告|关闭|关闭广告|skip|close|x|×)\s*$/i;
  let adActive = false, adNode = null;

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 30) return false;
    const s = W.getComputedStyle(el);
    return !!s && s.display !== 'none' && s.visibility !== 'hidden' && (+s.opacity || 1) > 0.05;
  }

  function hideAdLayers() {
    safe(function () {
      ['.ad-mask', '.ad-modal', '.ad-wrap', '.adbox', '#ad', '.advert', '.video-ad', '.ad-pop',
       '[class*="ad-mask"]', '[class*="adMask"]', '[id*="adWrap"]'].forEach(function (sel) {
        try { D.querySelectorAll(sel).forEach(el => el.style.setProperty('display', 'none', 'important')); } catch (e) {}
      });
      if (adNode && adNode.style) adNode.style.setProperty('display', 'none', 'important');
      adNode = null; adActive = false;
    });
  }

  function scanAd() {
    if (!cfg.enabled || adActive || overlayEl) return;
    let best = null, bestScore = 0;
    safe(function () {
      const all = D.querySelectorAll('div,section,iframe,video,aside');
      for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (!(el instanceof W.HTMLElement)) continue;
        let s = 0;
        const id = el.id || '', cls = (el.className && el.className.toString()) || '';
        if (RE_AD_NODE.test(id) || RE_AD_NODE.test(cls)) s += 3;
        if (el.tagName === 'IFRAME' && /union|advert|adserv|gdt|csj|pangle|admob|tanx/i.test(el.src || '')) s += 3;
        if (el.tagName === 'VIDEO') s += 1;
        if (s > 0 && isVisible(el)) s += 2;
        if (s >= 3 && RE_AD_TEXT.test((el.innerText || '').slice(0, 200))) s += 2;
        if (s > bestScore) { bestScore = s; best = el; }
      }
    });
    if (best && bestScore >= 7) {
      adActive = true; adNode = best;
      if (cfg.autoClickSkip && clickSkipBtn(best)) {
        rawST(function () { if (adActive) { broadcastAdSuccess(); toast('已点跳过并关闭广告层'); } }, 800);
        return;
      }
      if (cfg.turbo) {
        startTurbo();
        rawST(function () { if (adActive) { broadcastAdSuccess(); toast('时间加速：广告已完成'); } }, 1200);
        return;
      }
      broadcastAdSuccess();
      render();
    }
  }

  function clickSkipBtn(scope) {
    let hit = false;
    safe(function () {
      const btns = (scope || D).querySelectorAll('button,a,span,div,em,i');
      for (let i = 0; i < btns.length; i++) {
        const b = btns[i];
        const t = (b.innerText || b.textContent || '').trim();
        if (t.length <= 8 && RE_SKIP.test(t) && isVisible(b)) { b.click(); hit = true; return; }
      }
    });
    return hit;
  }

  /* ==================== Toast ==================== */
  let toastTimer = null;
  function toast(msg) {
    safe(function () {
      let t = D.getElementById('yb4399-toast');
      if (!t) {
        t = D.createElement('div'); t.id = 'yb4399-toast';
        t.style.cssText = 'position:fixed;left:50%;bottom:150px;transform:translateX(-50%);z-index:2147483647;' +
          'padding:10px 16px;border-radius:8px;background:rgba(0,0,0,.82);color:#fff;font-size:14px;' +
          'max-width:80vw;text-align:center;transition:opacity .25s;font-family:-apple-system,"Microsoft YaHei",sans-serif';
        (D.body || D.documentElement).appendChild(t);
      }
      t.textContent = msg; t.style.opacity = '1';
      W.clearTimeout(toastTimer);
      toastTimer = rawST(() => { t.style.opacity = '0'; }, 2200);
    });
  }

  /* ==================== 常驻诊断条 ==================== */
  function render() {
    if (!IS_TOP) return;
    safe(function () {
      const bar = D.getElementById('yb4399-diagbar');
      if (!bar) return;
      const h5 = REC.h5Found ? (REC.h5Hooked ? '已接管✓' : '发现未接管') : '未发现';
      const col = REC.h5Hooked ? '#0f0' : (REC.h5Found ? '#ff0' : '#f66');
      const okCol = REC.delivered10001 > 0 ? '#0f0' : '#f66';
      bar.innerHTML =
        '<b style="color:#ff8c1a">4399广告</b>' +
        '<span>H5API:<b style="color:' + col + '">' + h5 + '</b></span>' +
        '<span>调用:<b>' + REC.playAdCalls + '</b></span>' +
        '<span>送达:<b style="color:' + okCol + '">' + REC.delivered10001 + '</b></span>' +
        '<span>形态:<b style="color:' + okCol + '">' + (REC.okVariant || '无') + '</b></span>' +
        '<span>canPlayAd:<b style="color:' + (REC.canPlayAdPatched ? '#0f0' : '#f66') + '">' +
          (REC.canPlayAdPatched ? '已修复✓' : '未接管') + '</b></span>' +
        '<span>抑制:<b>' + REC.suppressed + '</b></span>' +
        '<span style="color:' + (REC.cbErrors.length ? '#f66' : '#0f0') + '">异常:<b>' + REC.cbErrors.length + '</b></span>' +
        '<span id="yb-copy" style="margin-left:auto;padding:3px 8px;background:#ff8c1a;border-radius:4px;cursor:pointer">复制报告</span>' +
        '<span id="yb-toggle" style="padding:3px 8px;background:#444;border-radius:4px;cursor:pointer">面板</span>' +
        '<span id="yb-x" style="padding:3px 8px;background:#333;border-radius:4px;cursor:pointer">×</span>';
      D.getElementById('yb-copy').onclick = copyReport;
      D.getElementById('yb-toggle').onclick = () => openPanel && openPanel();
      D.getElementById('yb-x').onclick = () => { bar.style.display = 'none'; };
    });
  }

  function buildBar() {
    if (!IS_TOP || !cfg.showBar) return;
    safe(function () {
      if (D.getElementById('yb4399-diagbar')) return;
      const bar = D.createElement('div');
      bar.id = 'yb4399-diagbar';
      bar.style.cssText = 'position:fixed;left:0;top:0;right:0;z-index:2147483643;background:#111;color:#fff;' +
        'font:12px/1.5 -apple-system,"Microsoft YaHei",monospace;padding:6px 10px;display:flex;' +
        'gap:8px;align-items:center;flex-wrap:wrap;box-shadow:0 2px 8px rgba(0,0,0,.4)';
      (D.body || D.documentElement).appendChild(bar);
      render();
    });
  }

  function copyReport() {
    safe(function () {
      let frames = [];
      try {
        D.querySelectorAll('iframe').forEach(function (f, i) {
          let same = null;
          try { same = !!(f.contentWindow && f.contentWindow.H5API); } catch (e) { same = 'cross-origin'; }
          frames.push({ i: i, src: (f.src || '').slice(0, 140), hasH5API: same });
        });
      } catch (e) {}
      const rep = {
        url: location.href, ua: navigator.userAgent,
        h5Found: REC.h5Found, h5Hooked: REC.h5Hooked,
        playAdCalls: REC.playAdCalls,
        cbCodes: REC.cbCodes,
        delivered10001: REC.delivered10001,
        okVariant: REC.okVariant,
        variantLog: REC.variantLog.slice(-12),
        cbErrors: REC.cbErrors.slice(0, 6),
        firstStack: REC.firstStack,
        nestedBlocked: REC.nestedBlocked,
        suppressed: REC.suppressed,
        failSessions: REC.failSessions,
        canPlayAdPatched: REC.canPlayAdPatched,
        canPlayAdCalls: REC.canPlayAdCalls,
        canPlayAdBlocked: REC.canPlayAdBlocked,
        errs: REC.errs.slice(0, 12),
        frames: frames, cfg: cfg
      };
      const txt = JSON.stringify(rep, null, 2);
      try { navigator.clipboard.writeText(txt); } catch (e) {}
      try { console.log('=== 4399 广告诊断报告 ===\n' + txt); } catch (e) {}
      toast('报告已复制（控制台也能看到）');
    });
  }

  /* ==================== 控制面板 ==================== */
  let openPanel = null;
  function buildPanel() {
    if (!IS_TOP || D.getElementById('yb4399-panel')) return;
    safe(function () {
      const p = D.createElement('div');
      p.id = 'yb4399-panel';
      p.style.cssText = 'position:fixed;right:10px;bottom:12px;width:min(300px,92vw);max-height:76vh;overflow:auto;' +
        'z-index:2147483645;background:#fff;color:#222;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.32);' +
        'padding:14px;font:13px/1.75 -apple-system,"Microsoft YaHei",sans-serif;display:none';
      p.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
          '<b style="font-size:15px">广告修复 · canPlayAd 修复版</b>' +
          '<span id="yb-close" style="cursor:pointer;color:#999;font-size:20px;padding:0 4px">×</span></div>' +
        '<div id="yb-diag" style="background:#f5f6f8;border-radius:8px;padding:8px 10px;margin-bottom:10px;font-size:12px;color:#555;line-height:1.7;word-break:break-all"></div>' +
        '<label style="display:flex;gap:6px;align-items:center;margin-bottom:8px"><input type="checkbox" id="yb-enabled"> 启用脚本</label>' +
        '<div style="font-weight:600;margin:10px 0 4px">广告处理方式</div>' +
        '<label style="display:block"><input type="radio" name="yb-mode" value="skip"> ③ 直接跳过返回成功</label>' +
        '<label style="display:block"><input type="radio" name="yb-mode" value="video"> ① 跳指定视频链接</label>' +
        '<label style="display:block"><input type="radio" name="yb-mode" value="platform"> ② 打开平台页</label>' +
        '<label style="display:flex;gap:6px;align-items:center;margin-top:8px"><input type="checkbox" id="yb-start"> 先发 10000（开始播放）</label>' +
        '<div style="margin:8px 0 4px;color:#888;font-size:12px">10000→10001 间隔(ms)，卡住可调到 1000~3000</div>' +
        '<input id="yb-delay" type="number" min="0" max="8000" style="width:100%;box-sizing:border-box;padding:7px;border:1px solid #ddd;border-radius:6px">' +
        '<div style="margin:8px 0 4px;color:#888;font-size:12px">重试抑制窗口(ms)，游戏狂调 playAd 时调大；0=不抑制</div>' +
        '<input id="yb-sup" type="number" min="0" max="20000" style="width:100%;box-sizing:border-box;padding:7px;border:1px solid #ddd;border-radius:6px">' +
        '<div style="margin:8px 0 4px;color:#888;font-size:12px">优先载荷形态（自动记忆，也可手动指定）</div>' +
        '<select id="yb-var" style="width:100%;box-sizing:border-box;padding:7px;border:1px solid #ddd;border-radius:6px">' +
        '<option value="">自动探测</option>' +
        VARIANTS.map(v => '<option value="' + v.n + '">' + v.n + '</option>').join('') + '</select>' +
        '<input id="yb-video" placeholder="视频链接 mp4/m3u8 或网页" style="width:100%;box-sizing:border-box;padding:7px;border:1px solid #ddd;border-radius:6px;margin-top:6px">' +
        '<input id="yb-plat" placeholder="平台页地址" style="width:100%;box-sizing:border-box;padding:7px;border:1px solid #ddd;border-radius:6px;margin-top:6px">' +
        '<div style="margin:8px 0 4px;color:#888;font-size:12px">停留时长（秒）</div>' +
        '<input id="yb-hold" type="number" min="1" max="120" style="width:100%;box-sizing:border-box;padding:7px;border:1px solid #ddd;border-radius:6px">' +
        '<label style="display:flex;gap:6px;align-items:center;margin-top:8px"><input type="checkbox" id="yb-turbo"> 时间加速</label>' +
        '<label style="display:flex;gap:6px;align-items:center;margin-top:4px"><input type="checkbox" id="yb-skipbtn"> 自动点「跳过」按钮</label>' +
        '<label style="display:flex;gap:6px;align-items:center;margin-top:4px"><input type="checkbox" id="yb-bar"> 显示顶部诊断条</label>' +
        '<button id="yb-fire" style="width:100%;margin-top:12px;padding:10px;border:0;border-radius:8px;background:#ff8c1a;color:#fff;font-size:14px;font-weight:600;cursor:pointer">立即返回「观看成功」</button>' +
        '<button id="yb-rpt" style="width:100%;margin-top:8px;padding:9px;border:1px solid #ddd;border-radius:8px;background:#f7f7f7;font-size:13px;cursor:pointer">复制诊断报告</button>' +
        '<button id="yb-clr" style="width:100%;margin-top:8px;padding:9px;border:1px solid #ddd;border-radius:8px;background:#f7f7f7;font-size:13px;cursor:pointer">清除形态记忆</button>';

      (D.body || D.documentElement).appendChild(p);
      const $ = (id) => D.getElementById(id);
      function sync() {
        $('yb-enabled').checked = cfg.enabled;
        const mr = p.querySelector('input[name=yb-mode][value="' + cfg.mode + '"]'); if (mr) mr.checked = true;
        $('yb-start').checked = !!cfg.sendStart;
        $('yb-delay').value = cfg.flowDelay;
        $('yb-sup').value = cfg.suppressMs;
        $('yb-var').value = cfg.preferredVariant || '';
        $('yb-video').value = cfg.videoUrl || '';
        $('yb-plat').value = cfg.platformUrl || '';
        $('yb-hold').value = cfg.holdSeconds;
        $('yb-turbo').checked = !!cfg.turbo;
        $('yb-skipbtn').checked = !!cfg.autoClickSkip;
        $('yb-bar').checked = !!cfg.showBar;
        $('yb-diag').innerHTML =
          'H5API：<b>' + (REC.h5Found ? (REC.h5Hooked ? '已接管 ✓' : '发现·未接管') : '未发现') + '</b>' +
          '<br>10001 送达：<b style="color:' + (REC.delivered10001 ? '#0a0' : '#c00') + '">' + REC.delivered10001 +
          '</b> 次｜成功形态：<b>' + (REC.okVariant || '无') + '</b>' +
          '<br>探测记录：' + (REC.variantLog.slice(-4).join(' , ') || '无') +
          '<br>canPlayAd：<b style="color:' + (REC.canPlayAdPatched ? '#0a0' : '#c00') + '">' +
            (REC.canPlayAdPatched ? '已安全化 ✓' : '未接管') + '</b>｜调用 ' + REC.canPlayAdCalls +
            '｜拦截重入 ' + REC.canPlayAdBlocked +
          '<br>抑制重试：<b>' + REC.suppressed + '</b>｜异常：<b>' + REC.cbErrors.length + '</b>' +
          '<br>URL：' + location.href.slice(0, 60);
      }
      $('yb-enabled').onchange = (e) => { cfg.enabled = e.target.checked; saveCfg(cfg); sync(); };
      p.querySelectorAll('input[name=yb-mode]').forEach(r => { r.onchange = () => { if (r.checked) { cfg.mode = r.value; saveCfg(cfg); } }; });
      $('yb-start').onchange = (e) => { cfg.sendStart = e.target.checked; saveCfg(cfg); };
      $('yb-delay').oninput = (e) => { cfg.flowDelay = Math.min(8000, Math.max(0, +e.target.value || 0)); saveCfg(cfg); };
      $('yb-sup').oninput = (e) => { cfg.suppressMs = Math.min(20000, Math.max(0, +e.target.value || 0)); saveCfg(cfg); };
      $('yb-var').onchange = (e) => { cfg.preferredVariant = e.target.value; saveCfg(cfg); sync(); };
      $('yb-video').oninput = (e) => { cfg.videoUrl = e.target.value.trim(); saveCfg(cfg); };
      $('yb-plat').oninput = (e) => { cfg.platformUrl = e.target.value.trim(); saveCfg(cfg); };
      $('yb-hold').oninput = (e) => { cfg.holdSeconds = Math.min(120, Math.max(1, +e.target.value || 15)); saveCfg(cfg); };
      $('yb-turbo').onchange = (e) => { cfg.turbo = e.target.checked; saveCfg(cfg); };
      $('yb-skipbtn').onchange = (e) => { cfg.autoClickSkip = e.target.checked; saveCfg(cfg); };
      $('yb-bar').onchange = (e) => {
        cfg.showBar = e.target.checked; saveCfg(cfg);
        const b = D.getElementById('yb4399-diagbar'); if (b) b.style.display = cfg.showBar ? 'flex' : 'none';
      };
      $('yb-fire').onclick = () => { broadcastAdSuccess(); toast('已广播「观看成功」信号'); render(); };
      $('yb-rpt').onclick = copyReport;
      $('yb-clr').onclick = function () {
        cfg.preferredVariant = ''; REC.okVariant = ''; REC.variantLog = []; REC.firstStack = '';
        saveCfg(cfg); sync(); toast('已清除形态记忆');
      };
      $('yb-close').onclick = () => { p.style.display = 'none'; };
      openPanel = function () { sync(); p.style.display = (p.style.display === 'block') ? 'none' : 'block'; };
      try { W.__yb4399_open = openPanel; } catch (e) {}
    });
  }

  /* ==================== 启动 ==================== */
  installH5Hook();

  [1200, 3000, 6000].forEach(function (t) {
    W.setTimeout(function () {
      safe(function () { if (W.H5API) wrapH5API(W.H5API); });
      ['h5api', 'H5Api', 'ADSDK', 'adSdk', 'GameAD', 'gameAd', 'h5Sdk'].forEach(function (k) {
        safe(function () { if (W[k] && typeof W[k].playAd === 'function' && !W[k].__ybHooked) wrapH5API(W[k]); });
      });
      if (IS_TOP) render();
    }, t);
  });

  function ready(fn) {
    if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', fn, { once: true });
    else fn();
  }

  ready(function () {
    buildBar(); buildPanel(); scanAd();
    safe(function () {
      new W.MutationObserver(function (muts) {
        for (let i = 0; i < muts.length; i++) {
          if (muts[i].addedNodes && muts[i].addedNodes.length) { scanAd(); break; }
        }
      }).observe(D.documentElement || D.body, { childList: true, subtree: true });
    });
    W.setInterval(scanAd, 2000);
    if (IS_TOP) W.setInterval(render, 1000);
    D.addEventListener('keydown', function (e) { if (e.key === 'F2') { e.preventDefault(); openPanel && openPanel(); } });
    if (IS_TOP && typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('📋 复制诊断报告', copyReport);
      GM_registerMenuCommand('⚙ 打开设置面板', () => openPanel && openPanel());
      GM_registerMenuCommand('🧹 清除载荷形态记忆', () => { cfg.preferredVariant = ''; REC.okVariant = ''; saveCfg(cfg); toast('已清除'); });
    }
  });

  W.__4399ad = { rec: REC, report: copyReport, cfg: cfg };
})();
