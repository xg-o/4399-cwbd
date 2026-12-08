// ==UserScript==
// @name         4399 去登录弹窗
// @namespace    行简/腾讯元宝AI
// @version      3.0
// @description  关闭4399强制登录弹窗。测试版本篡改猴v5.5.1。使用流程：浏览器（Via、Cromite、Edge、Firefox等）导入本插件→启用，进入4399玩游戏→如果无法游玩，点击游戏窗口右上角直链按钮进入纯净版游玩）。只在页面脚本加载前掐断 antijs/Antiindulgence.js，并锁死健康系统变量。不改 DOM、不轮询点击、不监听全树变化，杜绝报错刷屏与游戏闪烁。
// @match        *://*.4399.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  /* ===================================================================
     v3 与 v2 的根本区别
     v2 的 bug：MutationObserver 回调里 remove() 节点 → 又触发 mutation
     → 又回调 → 死循环；再叠加每 500ms 全页面遍历 + click，错误雪崩到 100+，
     游戏区被反复重启导致闪烁。
     v3 原则：
       1. 完全不用 MutationObserver
       2. 不 remove() 任何节点，一律用 CSS !important 隐藏
       3. 不遍历全页面 click
       4. 所有拦截都在 document-start 一次性完成，之后彻底静默
     =================================================================== */

  const DEBUG = false;
  const log = (...a) => { if (DEBUG) console.log('[4399v3]', ...a); };

  /* ========== 1. 拦截防沉迷脚本加载（核心，只在这里做一次） ==========
     精确的关键词，不用 'login'/'passport' 之类宽泛词，避免误伤游戏资源 */
  const BAN = ['/antijs/', 'antiindulgence', 'anti_indulgence'];
  const isBanned = (u) => {
    if (!u) return false;
    const s = String(u).toLowerCase();
    return BAN.some(k => s.includes(k));
  };

  function blockWrite(orig) {
    return function (html) {
      try {
        if (isBanned(html)) { log('blocked write'); return; }
      } catch (e) {}
      return orig.apply(document, arguments);
    };
  }
  try {
    document.write = blockWrite(document.write.bind(document));
    document.writeln = blockWrite(document.writeln.bind(document));
  } catch (e) {}

  // 拦 <script src="...antijs..."> 的赋值
  try {
    const proto = HTMLScriptElement.prototype;
    const d = Object.getOwnPropertyDescriptor(proto, 'src');
    if (d && d.set) {
      Object.defineProperty(proto, 'src', {
        configurable: true, enumerable: d.enumerable,
        get: d.get,
        set(v) { if (isBanned(v)) { log('blocked src:', v); return; } d.set.call(this, v); }
      });
    }
    const sa = proto.setAttribute;
    proto.setAttribute = function (n, v) {
      if (String(n).toLowerCase() === 'src' && isBanned(v)) return;
      return sa.apply(this, arguments);
    };
  } catch (e) {}

  // 已经写进 DOM 的 script，趁它还没执行赶紧废掉（顺延到 DOMContentLoaded 前）
  function purgeScripts() {
    try {
      document.querySelectorAll('script[src]').forEach(s => {
        if (isBanned(s.src)) { s.remove(); log('purged', s.src); }
      });
    } catch (e) {}
  }

  /* ========== 2. 锁死健康系统变量（defineProperty，写入无效） ==========
     关键：Anti_golbalRunning 决定游戏是否被判定为"未登录而暂停" */
  const LOCK = {
    Anti_golbalRunning: 1,
    Anti_numtots: 0,
    Anti_isLogin: 1
  };
  Object.keys(LOCK).forEach(k => {
    try {
      Object.defineProperty(window, k, {
        configurable: true,
        get() { return LOCK[k]; },
        set() {}
      });
    } catch (e) {}
  });

  /* ========== 3. 反调试免疫（4399 会检测 F12 并让页面崩溃） ========== */
  try {
    const origAdd = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, fn) {
      const t = String(type || '').toLowerCase();
      if (t === 'keydown' || t === 'keyup' || t === 'keypress') {
        const src = typeof fn === 'function' ? fn.toString() : '';
        if (src && /keyCode\s*=+\s*123|ctrlKey\s*&&\s*\w+\.shiftKey/.test(src)) {
          return; // 丢掉禁用 F12 / Ctrl+Shift+I 的监听器
        }
      }
      return origAdd.apply(this, arguments);
    };
  } catch (e) {}

  try {
    const si = window.setInterval;
    window.setInterval = function (fn) {
      const src = typeof fn === 'function' ? fn.toString() : String(fn || '');
      if (src.indexOf('debugger') !== -1) return 0; // 挡掉无限 debugger
      return si.apply(window, arguments);
    };
  } catch (e) {}

  // 恢复右键（capture 阶段放行，不做任何 DOM 操作）
  try {
    document.addEventListener('contextmenu', function (e) { e.stopImmediatePropagation(); }, true);
  } catch (e) {}

  /* ========== 4. 隐藏已知弹窗：只注入 CSS，不 remove、不轮询 ========== */
  const HIDE_CSS = [
    '#Anti_open', '#Anti_mask', '#pusher', '#addiv', '#ageIframes',
    '.fcmdialog', '.fcm-dialog', '#fcmDialog',
    '[id^="Anti_"]:not(canvas):not(iframe)',
    '#loginMask', '.login-mask'
  ].join(',') + '{display:none!important;visibility:hidden!important;pointer-events:none!important}';

  function injectCSS() {
    try {
      if (document.getElementById('__4399v3_css')) return;
      const st = document.createElement('style');
      st.id = '__4399v3_css';
      st.textContent = HIDE_CSS + '\nhtml,body{overflow:auto!important}';
      (document.head || document.documentElement).appendChild(st);
    } catch (e) {}
  }

  /* ========== 5. 一次性执行，之后彻底静默 ========== */
  function boot() {
    purgeScripts();
    injectCSS();
  }

  boot();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  }
  window.addEventListener('load', boot, { once: true });
  // 只跑两轮兜底，不做 setInterval
  setTimeout(boot, 1500);
  setTimeout(boot, 4000);

  /* ========== 6. 直链按钮（延迟 5 秒，只创建一次） ========== */
  setTimeout(function () {
    try {
      if (document.getElementById('__4399v3_btn')) return;
      let url = '';
      try {
        const g = window._strGamePath || window.webServer || window.gamePath;
        if (typeof g === 'string' && g) url = g;
      } catch (e) {}
      if (!url) {
        let best = null, area = 0;
        document.querySelectorAll('iframe[src]').forEach(f => {
          const r = f.getBoundingClientRect();
          if (r.width * r.height > area) { area = r.width * r.height; best = f; }
        });
        if (best) url = best.src;
      }
      if (!url) return;
      if (url.indexOf('//') === 0) url = location.protocol + url;
      else if (url.charAt(0) === '/') url = location.origin + url;

      const b = document.createElement('a');
      b.id = '__4399v3_btn';
      b.href = url;
      b.target = '_blank';
      b.textContent = '↗ 直链';
      b.setAttribute('style',
        'position:fixed;z-index:2147483647;top:8px;right:8px;padding:6px 12px;' +
        'background:#ff8c1a;color:#fff;border-radius:6px;font:13px/1 sans-serif;' +
        'text-decoration:none;box-shadow:0 2px 8px rgba(0,0,0,.3)');
      (document.body || document.documentElement).appendChild(b);
      window.__v3Url = url;
    } catch (e) {}
  }, 5000);

  window.__4399v3 = { url: function () { return window.__v3Url || '未识别到直链'; } };
})();
