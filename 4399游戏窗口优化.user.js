// ==UserScript==
// @name         4399游戏窗口优化
// @namespace    行简/腾讯元宝AI
// @version      3.0
// @description  4399 小游戏窗口优化：锁定窗口 / 全屏 / 旋转 / 直链 / 选画面 / 收起。纯原生 JS，手机与电脑通用，自动隐藏广告与弹窗。
// @author       行简
// @match        *://*.4399.com/*
// @match        *://4399.com/*
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  /* ==================================================================
   * 模块 0：常量与通用工具
   * ================================================================== */
  var ROOT_ID   = 'ywOptRoot';      // 按钮组
  var CAP_ID    = 'ywOptCapsule';   // 收起后的胶囊
  var STYLE_ID  = 'ywOptStyle';     // 注入的样式
  var TIP_ID    = 'ywOptTip';       // 浮动提示条
  var HINT_ID   = 'ywOptHint';      // 选画面时的尺寸提示
  var LS_POS    = 'yw4399opt.pos.v3';    // 按钮组位置
  var LS_ROT    = 'yw4399opt.rotate.v3'; // 旋转模式
  var HASH_FLAG = '_v4auto';             // 直链自动全屏标记
  var IDLE_MS   = 2600;                  // 无交互淡出时间
  var MAX_Z     = 2147483647;
  var BLOCK_RE  = /antijs|antiindulgence|anti_indulgence|antiaddiction/i; // 防沉迷脚本特征

  var gameEl      = null;   // 当前锁定的游戏窗口
  var locked      = false;  // 是否处于锁定状态
  var fullscreen  = false;  // 是否处于全屏状态
  var rotated     = false;  // 当前是否应用了旋转
  var keepSet     = new Set();  // game -> body 路径上的保留节点
  var backupMap   = new Map();  // 元素 -> 原始 display（用于还原）
  var patchTimers = [];     // 锁定后的补刀定时器
  var pickList    = [];     // 选画面候选列表
  var pickIdx     = -1;
  var picking     = false;

  var ROT_MODES = ['auto', 'landscape', 'portrait'];
  var rotMode = 'auto';
  try { rotMode = localStorage.getItem(LS_ROT) || 'auto'; } catch (e) {}
  if (ROT_MODES.indexOf(rotMode) < 0) rotMode = 'auto';

  function $(id) { return document.getElementById(id); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function isPC() {
    return !/Android|iPhone|iPad|iPod|Mobile|Windows Phone|BlackBerry/i.test(navigator.userAgent);
  }
  function purify(s) { return String(s == null ? '' : s); }

  /* 统一的浮动提示条（仅用于操作反馈，不参与页面逻辑） */
  var tipEl = null, tipTimer = 0;
  function toast(msg, ms) {
    if (!document.body) return;
    if (!tipEl) {
      tipEl = document.createElement('div');
      tipEl.id = TIP_ID;
      tipEl.setAttribute('data-yw', '1');
      tipEl.style.cssText =
        'position:fixed;left:50%;bottom:76px;transform:translateX(-50%);z-index:' + MAX_Z +
        ';padding:8px 14px;border-radius:18px;background:rgba(0,0,0,.78);color:#fff;' +
        'font:13px/1.4 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;' +
        'pointer-events:none;opacity:0;transition:opacity .25s;max-width:80vw;text-align:center';
      document.body.appendChild(tipEl);
    }
    tipEl.textContent = msg;
    tipEl.style.opacity = '1';
    clearTimeout(tipTimer);
    tipTimer = setTimeout(function () { tipEl.style.opacity = '0'; }, ms || 1800);
  }

  /* ==================================================================
   * 模块 1：document-start 阶段 —— 拦截防沉迷脚本
   * 思路：拦 document.write、script.src 赋值、setAttribute，并锁死全局变量
   * ================================================================== */
  (function blockAntiIndulgence() {
    // 1.1 document.write / writeln 中夹带的防沉迷脚本
    try {
      var _w = document.write, _wl = document.writeln;
      document.write = function (s) {
        if (typeof s === 'string' && BLOCK_RE.test(s)) return;
        return _w.apply(document, arguments);
      };
      document.writeln = function (s) {
        if (typeof s === 'string' && BLOCK_RE.test(s)) return;
        return _wl.apply(document, arguments);
      };
    } catch (e) {}

    // 1.2 script.src 赋值拦截（createElement 后赋 src 的常见写法）
    try {
      var sp = HTMLScriptElement.prototype;
      var d = Object.getOwnPropertyDescriptor(sp, 'src');
      if (d && d.set) {
        Object.defineProperty(sp, 'src', {
          configurable: true,
          enumerable: d.enumerable,
          get: d.get,
          set: function (v) {
            if (BLOCK_RE.test(purify(v))) { this.type = 'text/blocked'; this.setAttribute('data-yw-blocked', '1'); return; }
            d.set.call(this, v);
          }
        });
      }
    } catch (e) {}

    // 1.3 setAttribute('src', ...) 拦截
    try {
      var _sa = Element.prototype.setAttribute;
      Element.prototype.setAttribute = function (n, v) {
        if (this.tagName === 'SCRIPT' && purify(n).toLowerCase() === 'src' && BLOCK_RE.test(purify(v))) {
          this.setAttribute('data-yw-blocked', '1');
          return;
        }
        return _sa.apply(this, arguments);
      };
    } catch (e) {}

    // 1.4 锁死防沉迷相关全局变量，永远返回 1
    ['Anti_golbalRunning', 'Anti_isLogin', 'Anti_golbalTime', 'Anti_isAdult'].forEach(function (k) {
      try {
        Object.defineProperty(window, k, {
          configurable: false,
          get: function () { return 1; },
          set: function () { return true; }
        });
      } catch (e) {}
    });
    try { window.Anti_golbalRunning = 1; window.Anti_isLogin = 1; } catch (e) {}
  })();

  /* ==================================================================
   * 模块 2：反调试免疫
   * 拦截 F12 / Ctrl+Shift+I 等快捷键监听；拦截含 debugger 的 setInterval
   * ================================================================== */
  (function antiDebug() {
    try {
      var _si = window.setInterval;
      window.setInterval = function (fn) {
        var src = typeof fn === 'function' ? fn.toString() : purify(fn);
        if (/debugger/.test(src)) return 0; // 直接吞掉，不注册
        return _si.apply(window, arguments);
      };
    } catch (e) {}

    window.addEventListener('keydown', function (e) {
      var k = purify(e.key).toLowerCase();
      var hit = (e.keyCode === 123 || k === 'f12' ||
        (e.ctrlKey && e.shiftKey && (k === 'i' || k === 'j' || k === 'c')) ||
        (e.ctrlKey && k === 'u'));
      if (hit) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
  })();

  /* ==================================================================
   * 模块 3：样式注入（按钮组外观 + 禁用橡皮筋回弹）
   * ================================================================== */
  function injectStyle() {
    if ($(STYLE_ID)) return;
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.setAttribute('data-yw', '1');
    st.textContent = [
      /* 禁用移动端橡皮筋回弹 */
      'html,body{overscroll-behavior:none !important;-webkit-overflow-scrolling:auto !important;}',
      /* 按钮组：固定在底部居中，直接挂 body，避免被层叠上下文限制 */
      '#' + ROOT_ID + '{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:' + MAX_Z +
        ';display:flex;align-items:center;gap:6px;padding:6px 10px;border-radius:22px;' +
        'background:rgba(20,22,28,.86);backdrop-filter:blur(6px);box-shadow:0 4px 18px rgba(0,0,0,.35);' +
        'opacity:.5;transition:opacity .35s ease;touch-action:none;user-select:none;' +
        'font:13px/1 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;max-width:96vw;flex-wrap:wrap;justify-content:center;}',
      '#' + ROOT_ID + ':hover{opacity:1 !important;}',
      '#' + CAP_ID + '{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:' + MAX_Z +
        ';padding:9px 16px;border-radius:20px;background:rgba(20,22,28,.86);color:#fff;' +
        'opacity:.5;transition:opacity .35s ease;touch-action:none;user-select:none;display:none;' +
        'font:13px/1 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.35);}',
      '#' + CAP_ID + ':hover{opacity:1 !important;}',
      '.yw-btn{display:inline-flex;align-items:center;gap:5px;padding:7px 11px;border:0;border-radius:16px;' +
        'background:rgba(255,255,255,.12);color:#fff;cursor:pointer;white-space:nowrap;' +
        'font:13px/1 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;transition:background .18s;}',
      '.yw-btn:hover{background:rgba(255,255,255,.26);}',
      '.yw-btn.on{background:#2f7cf6;}',
      '.yw-btn.dim{opacity:.35;}',
      '.yw-btn svg{display:block;}',
      '.yw-drag{cursor:grab;}',
      '#' + HINT_ID + '{position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:' + MAX_Z +
        ';padding:6px 12px;border-radius:14px;background:#e5342b;color:#fff;font:12px/1.4 sans-serif;display:none;pointer-events:none;}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(st);
  }

  /* ==================================================================
   * 模块 4：内联 SVG 图标（不使用任何 Unicode 符号字符，避免方块字）
   * ================================================================== */
  var SVG_WRAP = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
  var ICONS = {
    lock:  SVG_WRAP + '<rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>',
    full:  SVG_WRAP + '<path d="M4 9V5a1 1 0 0 1 1-1h4"/><path d="M20 9V5a1 1 0 0 0-1-1h-4"/><path d="M4 15v4a1 1 0 0 0 1 1h4"/><path d="M20 15v4a1 1 0 0 1-1 1h-4"/></svg>',
    rot:   SVG_WRAP + '<path d="M20.5 11a8.5 8.5 0 1 0-2.6 6.1"/><polyline points="20.5 4 20.5 11 13.5 11"/></svg>',
    link:  SVG_WRAP + '<path d="M14 4h5a1 1 0 0 1 1 1v5"/><path d="M20 4 11 13"/><path d="M18 14v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
    pick:  SVG_WRAP + '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>',
    fold:  SVG_WRAP + '<polyline points="6 9 12 15 18 9"/></svg>'
  };

  /* ==================================================================
   * 模块 5：按钮组 UI（构建 / 拖动 / 淡出 / 收起）
   * ================================================================== */
  var idleTimer = 0;
  function bump(el) { // 交互后恢复不透明并重新开始计时
    el.style.opacity = '1';
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () {
      el.style.opacity = '0.2';
    }, IDLE_MS);
  }

  /* 垂直拖动：只改 top，位置写入 localStorage */
  function addDrag(el, lsKey) {
    if (!el) return;
    var dragging = false, startY = 0, startTop = 0, moved = false;
    function down(e) {
      if (e.target.closest && e.target.closest('.yw-btn')) return; // 按钮不触发拖动
      dragging = true; moved = false;
      var p = e.touches ? e.touches[0] : e;
      startY = p.clientY;
      var r = el.getBoundingClientRect();
      startTop = r.top;
      el.classList.add('yw-drag');
      if (e.cancelable) e.preventDefault();
    }
    function move(e) {
      if (!dragging) return;
      var p = e.touches ? e.touches[0] : e;
      var dy = p.clientY - startY;
      if (Math.abs(dy) > 2) moved = true;
      var top = clamp(startTop + dy, 0, Math.max(0, window.innerHeight - el.offsetHeight));
      el.style.bottom = 'auto';
      el.style.top = top + 'px';
      if (e.cancelable) e.preventDefault();
    }
    function up() {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('yw-drag');
      if (moved) {
        try { localStorage.setItem(lsKey, String(parseInt(el.style.top, 10) || 0)); } catch (e2) {}
      }
    }
    if (window.PointerEvent) {
      el.addEventListener('pointerdown', down);
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    } else {
      el.addEventListener('mousedown', down);
      el.addEventListener('touchstart', down, { passive: false });
      window.addEventListener('mousemove', move);
      window.addEventListener('touchmove', move, { passive: false });
      window.addEventListener('mouseup', up);
      window.addEventListener('touchend', up);
    }
    // 恢复上次位置
    var saved = null;
    try { saved = localStorage.getItem(lsKey); } catch (e) {}
    if (saved !== null && saved !== '') {
      el.style.bottom = 'auto';
      el.style.top = clamp(parseInt(saved, 10) || 0, 0, Math.max(0, window.innerHeight - 60)) + 'px';
    }
  }

  function makeBtn(key, label) {
    var b = document.createElement('button');
    b.className = 'yw-btn';
    b.type = 'button';
    b.setAttribute('data-key', key);
    b.innerHTML = ICONS[key] + '<span>' + label + '</span>';
    return b;
  }

  function buildUI() {
    if (!document.body || $(ROOT_ID)) return;
    injectStyle();

    // 按钮组（直接挂 body，不嵌套在任何可能产生层叠上下文的容器里）
    var root = document.createElement('div');
    root.id = ROOT_ID;
    root.setAttribute('data-yw', '1');
    ['lock', 'full', 'rot', 'link', 'pick', 'fold'].forEach(function (k) {
      var label = { lock: '锁定窗口', full: '全屏', rot: '旋转', link: '直链', pick: '选画面', fold: '收起' }[k];
      root.appendChild(makeBtn(k, label));
    });
    document.body.appendChild(root);

    // 收起后的胶囊
    var cap = document.createElement('div');
    cap.id = CAP_ID;
    cap.setAttribute('data-yw', '1');
    cap.textContent = '游戏窗口优化';
    document.body.appendChild(cap);

    // 选画面尺寸提示
    var hint = document.createElement('div');
    hint.id = HINT_ID;
    hint.setAttribute('data-yw', '1');
    document.body.appendChild(hint);

    addDrag(root, LS_POS + '.bar');
    addDrag(cap, LS_POS + '.cap');

    root.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.yw-btn') : null;
      if (!b) return;
      bump(root);
      var k = b.getAttribute('data-key');
      if (k === 'lock') toggleLock();
      else if (k === 'full') toggleFullscreen();
      else if (k === 'rot') cycleRotate(b);
      else if (k === 'link') openDirect();
      else if (k === 'pick') onPick();
      else if (k === 'fold') setCollapsed(true);
    });
    root.addEventListener('pointermove', function () { bump(root); });

    cap.addEventListener('click', function () { bump(cap); setCollapsed(false); });

    var rotBtn = root.querySelector('[data-key="rot"]');
    if (rotBtn) {
      if (isPC()) rotBtn.classList.add('dim');  // 电脑上淡化显示
      updateRotLabel(rotBtn);
    }

    bump(root);
    if (isPC()) { clearTimeout(idleTimer); root.style.opacity = '0.5'; }
  }

  /* 收起 / 展开 */
  function setCollapsed(v) {
    var root = $(ROOT_ID), cap = $(CAP_ID);
    if (!root || !cap) return;
    root.style.display = v ? 'none' : '';
    cap.style.display = v ? '' : 'none';
    bump(v ? cap : root);
  }

  /* ==================================================================
   * 模块 6：游戏窗口识别（尺寸打分制）
   * 面积占比 / 媒体元素 / 宽高比 / 绝对尺寸 / 位置 / 关键字
   * ================================================================== */
  var MEDIA_SEL = 'iframe,canvas,embed,object,video';
  var POS_WORDS = ['game', 'play', 'flash', 'stage', 'content', 'swf', 'main'];
  var NEG_WORDS = ['ad', 'ads', 'banner', 'nav', 'comment', 'footer', 'header', 'sidebar', 'login', 'share'];

  function hasMediaSelf(el) {
    return el.matches && el.matches(MEDIA_SEL);
  }
  function hasDirectMedia(el) {
    if (!el.children) return false;
    for (var i = 0; i < el.children.length; i++) {
      if (hasMediaSelf(el.children[i])) return true;
    }
    return false;
  }

  function scoreElement(el) {
    var r = el.getBoundingClientRect();
    var w = r.width, h = r.height;
    if (w < 2 || h < 2) return -999;
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var ratio = (w * h) / Math.max(1, vw * vh);
    var score = 0;

    // 1. 面积占比：35%~100% 得满分，越大越好
    if (ratio >= 0.35) score += 75 + Math.round(clamp(ratio, 0, 1) * 10);
    else score += Math.round((ratio / 0.35) * 40);

    // 2. 媒体元素：自身 +35，直接父容器 +25
    if (hasMediaSelf(el)) score += 35;
    else if (hasDirectMedia(el)) score += 25;

    // 3. 宽高比
    var ar = w / h;
    if (ar >= 1.2 && ar <= 2.2) score += 20;
    else if (ar < 0.5 || ar > 3) score -= 12;

    // 4. 绝对尺寸
    if (w >= 480 && h >= 300) score += 15;
    else { if (w >= 480) score += 5; if (h >= 300) score += 5; }

    // 5. 位置：越靠近屏幕中心越高
    var cx = r.left + w / 2, cy = r.top + h / 2;
    var dist = Math.sqrt(Math.pow(cx - vw / 2, 2) + Math.pow(cy - vh / 2, 2));
    var maxD = Math.sqrt(Math.pow(vw / 2, 2) + Math.pow(vh / 2, 2)) || 1;
    score += Math.round((1 - clamp(dist / maxD, 0, 1)) * 12);

    // 6. 关键字：仅微调 +/-18
    var key = (el.id || '') + ' ' + (el.className && el.className.toString ? el.className.toString() : '');
    key = key.toLowerCase();
    var pos = false, neg = false;
    for (var i = 0; i < POS_WORDS.length; i++) { if (key.indexOf(POS_WORDS[i]) >= 0) { pos = true; break; } }
    for (var j = 0; j < NEG_WORDS.length; j++) { if (key.indexOf(NEG_WORDS[j]) >= 0) { neg = true; break; } }
    if (pos) score += 18;
    if (neg) score -= 18;

    return score;
  }

  function collectCandidates(limit) {
    var list = [], seen = new Set();
    function push(el) {
      if (!el || el.nodeType !== 1 || seen.has(el)) return;
      if (el.id === ROOT_ID || el.id === CAP_ID || el.id === TIP_ID || el.id === HINT_ID) return;
      if (el.getAttribute && el.getAttribute('data-yw')) return;
      var r = el.getBoundingClientRect();
      if (r.width < 60 || r.height < 60) return;
      seen.add(el);
      list.push(el);
    }
    var media = document.querySelectorAll(MEDIA_SEL);
    for (var i = 0; i < media.length; i++) push(media[i]);
    if (list.length < 3) { // 媒体元素太少时补充块级容器
      var divs = document.querySelectorAll('div,section,article,main');
      for (var j = 0; j < divs.length && list.length < 40; j++) {
        var d = divs[j];
        if (hasDirectMedia(d) || hasMediaSelf(d)) push(d);
      }
    }
    list.sort(function (a, b) {
      var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return (rb.width * rb.height) - (ra.width * ra.height);
    });
    return limit ? list.slice(0, limit) : list;
  }

  function detectGame() {
    var list = collectCandidates(0);
    var best = null, bestScore = -999;
    for (var i = 0; i < list.length; i++) {
      var s = scoreElement(list[i]);
      if (s > bestScore) { bestScore = s; best = list[i]; }
    }
    return { el: best, score: bestScore };
  }

  /* ==================================================================
   * 模块 7：锁定窗口（剪枝隐藏 + 补刀）
   * 只隐藏，不删除节点；不使用 MutationObserver
   * ================================================================== */
  function buildKeepSet(el) {
    keepSet = new Set();
    var n = el;
    while (n) {
      keepSet.add(n);
      n = n.parentElement;
    }
    [ROOT_ID, CAP_ID, TIP_ID, HINT_ID, STYLE_ID].forEach(function (id) {
      var o = $(id); if (o) keepSet.add(o);
    });
  }

  function hideEl(el) {
    if (!el || el.nodeType !== 1) return;
    if (el === gameEl || keepSet.has(el)) return;
    if (el.id === ROOT_ID || el.id === CAP_ID || el.id === TIP_ID || el.id === HINT_ID) return;
    if (el.getAttribute && el.getAttribute('data-yw')) return;
    if (!backupMap.has(el)) backupMap.set(el, el.style.display || ''); // 首次隐藏时备份原始 display
    var s = el.style;
    s.setProperty('display', 'none', 'important');
    s.setProperty('visibility', 'hidden', 'important');
    s.setProperty('opacity', '0', 'important');
    s.setProperty('pointer-events', 'none', 'important');
    s.setProperty('max-height', '0', 'important');
    s.setProperty('clip-path', 'inset(0)', 'important');
  }

  /* 沿保留路径向下剪枝：只走 keep 分支，不做全页面遍历 */
  function hideChildrenOf(parent) {
    if (!parent || !parent.children) return;
    var kids = parent.children;
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      if (keepSet.has(c)) {
        if (c !== gameEl) hideChildrenOf(c);
      } else {
        hideEl(c);
      }
    }
  }

  function sweepHide() {
    if (!locked || !gameEl || !document.body) return;
    hideChildrenOf(document.body);
    var hk = document.documentElement.children;
    for (var i = 0; i < hk.length; i++) {
      var n = hk[i];
      if (n === document.body || n.tagName === 'HEAD' || n.id === STYLE_ID) continue;
      if (keepSet.has(n)) continue;
      hideEl(n);
    }
  }

  /* 锁定后 5 秒内每 0.9 秒补刀一次（共 6 次），处理后插入的弹窗 / 广告 */
  function schedulePatch() {
    clearPatch();
    var n = 0;
    (function tick() {
      if (!locked) return;
      sweepHide();
      n++;
      if (n < 6) patchTimers.push(setTimeout(tick, 900));
    })();
  }
  function clearPatch() {
    for (var i = 0; i < patchTimers.length; i++) clearTimeout(patchTimers[i]);
    patchTimers = [];
  }

  function lockWindow(el) {
    if (!el) return false;
    gameEl = el;
    locked = true;
    buildKeepSet(el);
    sweepHide();
    layoutGame();
    schedulePatch();
    syncBtn('lock', true);
    return true;
  }

  function unlockWindow() {
    clearPatch();
    restoreAll();
    clearLayout();
    locked = false;
    gameEl = null;
    keepSet = new Set();
    syncBtn('lock', false);
    syncBtn('full', false);
  }

  /* ==================================================================
   * 模块 8：还原（按备份值恢复 display，移除所有隐藏样式）
   * ================================================================== */
  var HIDE_PROPS = ['display', 'visibility', 'opacity', 'pointer-events', 'max-height', 'clip-path'];
  function restoreAll() {
    backupMap.forEach(function (val, el) {
      try {
        el.style.display = val;
        for (var i = 1; i < HIDE_PROPS.length; i++) el.style.removeProperty(HIDE_PROPS[i]);
        el.style.removeProperty('display');
        if (val) el.style.setProperty('display', val);
      } catch (e) {}
    });
    backupMap.clear();
  }

  var LAYOUT_PROPS = ['position', 'left', 'top', 'right', 'bottom', 'width', 'height', 'margin', 'transform', 'transform-origin', 'z-index', 'background', 'object-fit'];
  function clearLayout() {
    if (!gameEl) return;
    var el = gameEl;
    for (var i = 0; i < LAYOUT_PROPS.length; i++) el.style.removeProperty(LAYOUT_PROPS[i]);
    rotated = false;
  }

  /* ==================================================================
   * 模块 9：布局（全屏拉伸 + 旋转）
   * ================================================================== */
  function needRotate() {
    if (!gameEl) return false;
    var portraitScreen = window.innerHeight > window.innerWidth;
    if (rotMode === 'landscape') return portraitScreen;
    if (rotMode === 'portrait') return false;
    // auto：手机竖屏玩横版游戏时自动旋转 90°
    var r = gameEl.getBoundingClientRect();
    return portraitScreen && r.width >= r.height;
  }

  function layoutGame() {
    if (!gameEl) return;
    var el = gameEl;
    var rot = needRotate();
    rotated = rot;
    var s = el.style;
    s.setProperty('margin', '0', 'important');
    s.setProperty('z-index', String(MAX_Z - 10), 'important');
    s.setProperty('background', '#000', 'important');
    s.setProperty('transform-origin', 'center center', 'important');

    if (fullscreen) {
      s.setProperty('position', 'fixed', 'important');
      s.setProperty('top', '0', 'important');
      s.setProperty('left', '0', 'important');
      s.setProperty('width', '100vw', 'important');
      s.setProperty('height', '100vh', 'important');
      s.setProperty('transform', rot ? 'rotate(90deg)' : 'none', 'important');
    } else if (rot) {
      s.setProperty('position', 'fixed', 'important');
      s.setProperty('top', '50%', 'important');
      s.setProperty('left', '50%', 'important');
      s.setProperty('width', '100vh', 'important');
      s.setProperty('height', '100vw', 'important');
      s.setProperty('transform', 'translate(-50%,-50%) rotate(90deg)', 'important');
    } else {
      ['position', 'top', 'left', 'right', 'bottom', 'width', 'height', 'margin', 'transform', 'transform-origin', 'background', 'z-index']
        .forEach(function (p) { el.style.removeProperty(p); });
    }
  }

  function lockOrientation(dir) {
    try {
      var o = screen.orientation || screen.mozOrientation || screen.msOrientation;
      if (o && o.lock) { var p = o.lock(dir); if (p && p.catch) p.catch(function () {}); }
      else if (screen.lockOrientation) screen.lockOrientation(dir);
    } catch (e) {}
  }

  /* ==================================================================
   * 模块 10：锁定 / 全屏 的开关逻辑
   * ================================================================== */
  function toggleLock() {
    if (locked) {
      if (fullscreen) exitFullscreen();
      unlockWindow();
      toast('已还原页面');
      return;
    }
    var r = detectGame();
    if (!r.el || r.score < 60) {
      toast('自动识别失败（得分 ' + Math.round(r.score) + '），请点“选画面”手动指定');
      return;
    }
    lockWindow(r.el);
    toast('已锁定游戏窗口');
  }

  function toggleFullscreen() {
    if (fullscreen) { exitFullscreen(); return; }
    if (!locked) {
      var r = detectGame();
      if (!r.el || r.score < 60) {
        toast('自动识别失败，请点“选画面”手动指定');
        return;
      }
      lockWindow(r.el);
    }
    fullscreen = true;
    layoutGame();
    syncBtn('full', true);
    try {
      var p = document.documentElement.requestFullscreen();
      if (p && p.catch) p.catch(function () { toast('浏览器拒绝全屏，已使用网页内全屏'); });
    } catch (e) { toast('浏览器拒绝全屏，已使用网页内全屏'); }
    lockOrientation(needRotate() ? 'landscape' : 'any');
  }

  function exitFullscreen() {
    fullscreen = false;
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      try {
        var q = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
        if (q && q.catch) q.catch(function () {});
      } catch (e) {}
    }
    syncBtn('full', false);
    if (autoFull && !locked) {
      // 由直链 #_v4auto 自动进入的全屏：退出后完整还原页面布局
      restoreAll();
      clearLayout();
      clearPatch();
    } else {
      // 原本已锁定的：退出全屏回到锁定状态
      layoutGame();
      sweepHide();
    }
  }

  document.addEventListener('fullscreenchange', function () {
    if (!document.fullscreenElement && !document.webkitFullscreenElement) {
      if (fullscreen) exitFullscreen(); // ESC 或浏览器退出：自动还原 / 回到锁定
    }
  });
  document.addEventListener('webkitfullscreenchange', function () {
    if (!document.fullscreenElement && !document.webkitFullscreenElement) {
      if (fullscreen) exitFullscreen();
    }
  });

  /* 旋转模式循环：自动 -> 横屏 -> 竖屏 */
  function cycleRotate(btn) {
    rotMode = ROT_MODES[(ROT_MODES.indexOf(rotMode) + 1) % ROT_MODES.length];
    try { localStorage.setItem(LS_ROT, rotMode); } catch (e) {}
    updateRotLabel(btn);
    if (locked) { layoutGame(); sweepHide(); }
    toast('旋转：' + ({ auto: '自动', landscape: '横屏', portrait: '竖屏' }[rotMode]));
    if (rotMode !== 'portrait' && needRotate()) lockOrientation('landscape');
  }
  function updateRotLabel(btn) {
    if (!btn) return;
    var span = btn.querySelector('span');
    var txt = { auto: '旋转·自动', landscape: '旋转·横屏', portrait: '旋转·竖屏' }[rotMode];
    if (span) span.textContent = txt;
  }

  function syncBtn(key, on) {
    var root = $(ROOT_ID);
    if (!root) return;
    var b = root.querySelector('[data-key="' + key + '"]');
    if (b) b.classList.toggle('on', !!on);
  }

  /* ==================================================================
   * 模块 11：直链（优先 window.strGamePath，其次面积最大的 iframe）
   * ================================================================== */
  function findDirectURL() {
    var url = '';
    try { if (window.strGamePath) url = String(window.strGamePath); } catch (e) {}
    if (!url) {
      var best = null, bestArea = 0;
      var fs = document.querySelectorAll('iframe');
      for (var i = 0; i < fs.length; i++) {
        var r = fs[i].getBoundingClientRect();
        var a = r.width * r.height;
        if (fs[i].src && a > bestArea) { bestArea = a; best = fs[i]; }
      }
      if (best) url = best.src;
    }
    if (!url) return '';
    try { url = new URL(url, location.href).href; } catch (e) {}
    url = url.split('#')[0];
    return url + '#' + HASH_FLAG; // 附加自动全屏标记
  }

  function openDirect() {
    var url = findDirectURL();
    if (!url) { toast('未识别到直链，请先点“选画面”或锁定窗口'); return; }
    try {
      var w = window.open(url, '_blank');
      if (!w) toast('弹窗被拦截，请允许本站弹出窗口');
      else toast('已在新标签页打开直链');
    } catch (e) { toast('打开失败：' + e.message); }
  }

  /* ==================================================================
   * 模块 12：选画面（按面积从大到小依次高亮，点击确认）
   * ================================================================== */
  function onPick() {
    if (!picking) {
      pickList = collectCandidates(20);
      if (!pickList.length) { toast('没有找到可选画面'); return; }
      pickIdx = -1;
      picking = true;
      document.addEventListener('click', pickClick, true);
      syncBtn('pick', true);
      nextPick();
    } else {
      nextPick();
    }
  }

  function nextPick() {
    if (!pickList.length) return;
    if (pickIdx >= 0 && pickList[pickIdx]) clearHighlight(pickList[pickIdx]);
    pickIdx = (pickIdx + 1) % pickList.length;
    var el = pickList[pickIdx];
    var r = el.getBoundingClientRect();
    el.style.setProperty('outline', '3px solid #e5342b', 'important');
    el.style.setProperty('outline-offset', '-3px', 'important');
    var hint = $(HINT_ID);
    if (hint) {
      hint.style.display = '';
      hint.textContent = '候选 ' + (pickIdx + 1) + '/' + pickList.length + ' · ' +
        Math.round(r.width) + 'x' + Math.round(r.height) + '，点击该画面确认，再次点“选画面”换下一个';
    }
    toast('已高亮第 ' + (pickIdx + 1) + ' 个候选画面');
  }

  function clearHighlight(el) {
    if (!el) return;
    el.style.removeProperty('outline');
    el.style.removeProperty('outline-offset');
  }

  function pickClick(e) {
    if (!picking) return;
    var root = $(ROOT_ID), cap = $(CAP_ID);
    if ((root && root.contains(e.target)) || (cap && cap.contains(e.target))) return;
    e.preventDefault();
    e.stopPropagation();
    var el = pickList[pickIdx];
    stopPick();
    if (el) {
      gameEl = null;
      locked = false;
      lockWindow(el);
      toast('已锁定所选画面');
    }
  }

  function stopPick() {
    picking = false;
    document.removeEventListener('click', pickClick, true);
    pickList.forEach(clearHighlight);
    var hint = $(HINT_ID);
    if (hint) hint.style.display = 'none';
    syncBtn('pick', false);
  }

  /* ==================================================================
   * 模块 13：直链自动全屏（检测 #_v4auto）
   * ================================================================== */
  var autoFull = location.hash.indexOf(HASH_FLAG) >= 0;
  function tryAutoFull() {
    if (!autoFull) return;
    var r = detectGame();
    if (r.el && r.score >= 60) gameEl = r.el;
    else {
      var m = document.querySelectorAll(MEDIA_SEL);
      var best = null, bestArea = 0;
      for (var i = 0; i < m.length; i++) {
        var rc = m[i].getBoundingClientRect();
        if (rc.width * rc.height > bestArea) { bestArea = rc.width * rc.height; best = m[i]; }
      }
      gameEl = best || document.body;
    }
    fullscreen = true;
    locked = false; // 直链页：仅全屏，退出后完整还原
    layoutGame();
    syncBtn('full', true);
    try {
      var p = document.documentElement.requestFullscreen();
      if (p && p.catch) p.catch(function () {});
    } catch (e) {}
    toast('直链模式：已自动全屏');
  }

  /* ==================================================================
   * 模块 14：旧版本按钮组清理（1.2s / 3s / 5s / 8s / 12s / 16s）
   * 只处理 body 直接子节点，不做全页面遍历；不使用 removeChild
   * ================================================================== */
  var CLEAN_PREFIX = ['_v3', '_v4', '_v5', '_v6', '_4399v6'];
  function cleanupOld() {
    if (!document.body) return;
    var kids = document.body.children;
    for (var i = 0; i < kids.length; i++) {
      var el = kids[i];
      if (!el || el.nodeType !== 1) continue;
      if (el.id === ROOT_ID || el.id === CAP_ID || el.id === TIP_ID || el.id === HINT_ID) continue;
      if (el.getAttribute && el.getAttribute('data-yw')) continue;
      var id = el.id || '';
      for (var j = 0; j < CLEAN_PREFIX.length; j++) {
        if (id.indexOf(CLEAN_PREFIX[j]) >= 0) {
          if (el.remove) el.remove();          // 不使用 removeChild，避免额外重绘
          else el.style.display = 'none';
          break;
        }
      }
    }
  }

  /* ==================================================================
   * 模块 15：移动端 viewport + 启动
   * ================================================================== */
  function setViewport() {
    if (!document.head) return false;
    var m = document.querySelector('meta[name="viewport"]');
    if (!m) {
      m = document.createElement('meta');
      m.setAttribute('name', 'viewport');
      document.head.appendChild(m);
    }
    m.setAttribute('content', 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no');
    return true;
  }

  function boot() {
    if (!document.body) return false;
    injectStyle();
    buildUI();
    cleanupOld();
    return true;
  }

  /* document-start 后 body 尚未生成，用短轮询等待（不引入 DOMContentLoaded 依赖顺序问题） */
  var bootTries = 0, bootTimer = 0;
  (function waitBoot() {
    if (boot()) { /* 启动完成 */ return; }
    if (bootTries++ < 60) bootTimer = setTimeout(waitBoot, 100);
  })();

  [1200, 3000, 5000, 8000, 12000, 16000].forEach(function (t) {
    setTimeout(function () {
      if (boot() || document.body) cleanupOld();
      if (document.body && !$(ROOT_ID)) buildUI();
    }, t);
  });

  window.addEventListener('DOMContentLoaded', function () { setViewport(); boot(); }, { once: true });
  [0, 60, 200, 600, 1200].forEach(function (t) { setTimeout(setViewport, t); });

  window.addEventListener('resize', function () { if (locked || fullscreen) layoutGame(); });
  window.addEventListener('orientationchange', function () {
    setTimeout(function () { if (locked || fullscreen) { layoutGame(); sweepHide(); } }, 300);
  });

  /* 直链新标签页：加载完成后自动进入全屏 */
  if (autoFull) {
    window.addEventListener('load', function () { setTimeout(tryAutoFull, 700); }, { once: true });
    setTimeout(tryAutoFull, 2500);
  }

  /* ESC：非全屏状态下按 ESC 也还原页面 */
  window.addEventListener('keydown', function (e) {
    if ((e.key === 'Escape' || e.keyCode === 27) && !fullscreen && locked) {
      unlockWindow();
      toast('已还原页面');
    }
  }, true);
})();
