// ==UserScript==
// @name         手游虚拟按键面板 · 4399/7k7k 网页小游戏通用 (Virtual Gamepad)
// @namespace    https://github.com/vgpad/virtual-gamepad
// @version      1.0.0
// @description  手机浏览器玩网页小游戏的虚拟按键悬浮面板：真实派发键盘/鼠标事件、跨域 iframe 递归广播、单键&整体拖拽、分组主题继承、IndexedDB 存档与 JSON/服务器同步、自动识别操作说明生成键位预设。
// @author       行简 / 腾讯元宝AI
// @match        *://*/*
// @run-at       document-idle
// @grant        GM_registerMenuCommand
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @connect      *
// ==/UserScript==

(function () {
  'use strict';

  /* =====================================================================
   * 0. 基础工具
   * ===================================================================*/
  var ROOT_ID = '__vgpad_root';
  var isTop = (function () { try { return window.top === window.self; } catch (e) { return false; } })();
  var W = function () { return window.innerWidth || document.documentElement.clientWidth || 360; };
  var H = function () { return window.innerHeight || document.documentElement.clientHeight || 640; };

  function log() { try { console.log.apply(console, ['[VGPad]'].concat(Array.prototype.slice.call(arguments))); } catch (e) {} }
  function uid() { return 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function clone(o) { try { return JSON.parse(JSON.stringify(o)); } catch (e) { return o; } }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function inUI(node) {
    while (node && node.nodeType === 1) {
      if (node.id === ROOT_ID) return true;
      node = node.parentElement;
    }
    return false;
  }
  // 只读属性补齐（keyCode / which / charCode ...）
  function ro(obj, prop, value) {
    try {
      Object.defineProperty(obj, prop, { get: function () { return value; }, configurable: true, enumerable: true });
    } catch (e) { try { obj[prop] = value; } catch (e2) {} }
  }
  function safeDefineAll(ev, map) { for (var k in map) if (Object.prototype.hasOwnProperty.call(map, k)) ro(ev, k, map[k]); }

  /* =====================================================================
   * 1. 键位表 & 鼠标定义
   * ===================================================================*/
  var KEY_DEFS = {};
  (function buildKeys() {
    function add(id, key, code, keyCode, label, cat) {
      KEY_DEFS[id] = { id: id, key: key, code: code, keyCode: keyCode, label: label || key, cat: cat || 'key' };
    }
    var i, ch;
    for (i = 0; i < 26; i++) { ch = String.fromCharCode(65 + i); add(ch, ch, 'Key' + ch, 65 + i, ch); }
    for (i = 0; i < 10; i++) add(String(i), String(i), 'Digit' + i, 48 + i, String(i));
    add('ArrowLeft', 'ArrowLeft', 'ArrowLeft', 37, '←');
    add('ArrowUp', 'ArrowUp', 'ArrowUp', 38, '↑');
    add('ArrowRight', 'ArrowRight', 'ArrowRight', 39, '→');
    add('ArrowDown', 'ArrowDown', 'ArrowDown', 40, '↓');
    add('Space', ' ', 'Space', 32, '空格');
    add('Enter', 'Enter', 'Enter', 13, '↵');
    add('Tab', 'Tab', 'Tab', 9, 'Tab');
    add('Escape', 'Escape', 'Escape', 27, 'Esc');
    add('Backspace', 'Backspace', 'Backspace', 8, '⌫');
    add('Shift', 'Shift', 'ShiftLeft', 16, 'Shift');
    add('Ctrl', 'Control', 'ControlLeft', 17, 'Ctrl');
    add('Alt', 'Alt', 'AltLeft', 18, 'Alt');
    add('CapsLock', 'CapsLock', 'CapsLock', 20, 'Caps');
    for (i = 1; i <= 12; i++) add('F' + i, 'F' + i, 'F' + i, 111 + i, 'F' + i);
  })();

  var MOUSE_DEFS = {
    left: { label: '左键', button: 0, which: 1, buttons: 1 },
    middle: { label: '中键', button: 1, which: 2, buttons: 4 },
    right: { label: '右键', button: 2, which: 3, buttons: 2 },
    wheelUp: { label: '滚轮↑', wheel: -120 },
    wheelDown: { label: '滚轮↓', wheel: 120 }
  };

  /* =====================================================================
   * 2. 真实事件派发引擎
   * ===================================================================*/
  function keyTarget() {
    var el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement || inUI(el)) el = document.body;
    if (!el) el = document.documentElement || document.body;
    return el;
  }

  function makeKeyboardEvent(type, def) {
    var init = {
      key: def.key, code: def.code, location: 0,
      bubbles: true, cancelable: true, composed: true,
      ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
      repeat: false, view: window, detail: 0
    };
    var ev;
    try { ev = new KeyboardEvent(type, init); }
    catch (e) {
      try { ev = document.createEvent('KeyboardEvent'); ev.initKeyboardEvent(type, true, true, window, def.key, 0, false, false, false, false); }
      catch (e2) { ev = document.createEvent('Event'); ev.initEvent(type, true, true); }
    }
    var kc = def.keyCode || 0;
    var cc = 0;
    if (type === 'keypress' && typeof def.key === 'string' && def.key.length === 1) cc = def.key.charCodeAt(0);
    safeDefineAll(ev, {
      keyCode: kc, charCode: cc, which: (type === 'keypress' ? (cc || kc) : kc),
      keyIdentifier: def.key && def.key.length === 1 ? 'U+' + ('0000' + def.key.charCodeAt(0).toString(16).toUpperCase()).slice(-4) : def.key,
      keyLocation: 0
    });
    if (!ev.key) ro(ev, 'key', def.key);
    if (!ev.code) ro(ev, 'code', def.code);
    return ev;
  }

  function fireKeyLocal(type, def) {
    var t = keyTarget();
    try { t.dispatchEvent(makeKeyboardEvent(type, def)); } catch (e) { log('keydown dispatch fail', e); }
  }

  function elementFromPointSafe(x, y) {
    var root = document.getElementById(ROOT_ID);
    var hid = false;
    if (root && root.style.display !== 'none') { root.style.visibility = 'hidden'; root.style.pointerEvents = 'none'; hid = true; }
    var el = null;
    try { el = document.elementFromPoint(x, y); } catch (e) {}
    if (hid) { root.style.visibility = ''; root.style.pointerEvents = ''; }
    if (!el) el = document.body || document.documentElement;
    return el;
  }

  function makeMouseEvent(type, opt) {
    var x = Math.round(opt.x), y = Math.round(opt.y);
    var sx = x + (window.screenX || window.screenLeft || 0);
    var sy = y + (window.screenY || window.screenTop || 0);
    var init = {
      bubbles: true, cancelable: true, composed: true, view: window,
      clientX: x, clientY: y, screenX: sx, screenY: sy,
      button: opt.button || 0, buttons: opt.buttons || 0,
      ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
      relatedTarget: null, detail: opt.detail || 1
    };
    var ev;
    try { ev = new MouseEvent(type, init); } catch (e) {
      ev = document.createEvent('MouseEvents');
      ev.initMouseEvent(type, true, true, window, 1, x, y, x, y, false, false, false, false, opt.button || 0, null);
    }
    var which = opt.button === 2 ? 3 : (opt.button === 1 ? 2 : 1);
    safeDefineAll(ev, {
      which: which, pageX: x + (window.pageXOffset || document.documentElement.scrollLeft || 0),
      pageY: y + (window.pageYOffset || document.documentElement.scrollTop || 0)
    });
    // 相对目标的 offsetX/offsetY
    try {
      var tgt = opt.target;
      if (tgt && tgt.getBoundingClientRect) {
        var r = tgt.getBoundingClientRect();
        safeDefineAll(ev, { offsetX: x - r.left, offsetY: y - r.top, offsetLeft: r.left, offsetTop: r.top });
      }
    } catch (e) {}
    return ev;
  }

  function fireMouseLocal(action, mouseDef, x, y) {
    var tgt = elementFromPointSafe(x, y);
    var px = Math.round(x), py = Math.round(y);
    function m(type, button, buttons, detail) {
      var ev = makeMouseEvent(type, { x: px, y: py, button: button, buttons: buttons, detail: detail, target: tgt });
      try { tgt.dispatchEvent(ev); } catch (e) {}
    }
    if (action === 'wheel') {
      var dy = mouseDef.wheel || 0;
      var wev = null;
      try {
        wev = new WheelEvent('wheel', {
          bubbles: true, cancelable: true, composed: true, view: window,
          clientX: px, clientY: py, screenX: px + (window.screenX || 0), screenY: py + (window.screenY || 0),
          deltaY: dy, deltaX: 0, deltaZ: 0, deltaMode: 0, button: 0, buttons: 0, detail: 0
        });
      } catch (e) {
        wev = document.createEvent('Event'); wev.initEvent('wheel', true, true);
        safeDefineAll(wev, { deltaY: dy, clientX: px, clientY: py });
      }
      safeDefineAll(wev, { which: 1, wheelDelta: -dy, wheelDeltaY: -dy, wheelDeltaX: 0, pageX: px, pageY: py });
      try { tgt.dispatchEvent(wev); } catch (e) {}
      // 兼容老式 mousewheel
      try {
        var legacy = document.createEvent('Event');
        legacy.initEvent('mousewheel', true, true);
        safeDefineAll(legacy, { wheelDelta: -dy, wheelDeltaY: -dy, clientX: px, clientY: py, pageX: px, pageY: py, which: 1 });
        tgt.dispatchEvent(legacy);
      } catch (e2) {}
      return;
    }
    var btn = mouseDef.button || 0, btns = mouseDef.buttons || 1;
    m('mousemove', 0, 0, 0);
    if (action === 'down') m('mousedown', btn, btns, 1);
    else if (action === 'up') m('mouseup', btn, 0, 1);
    else { // click
      m('mousedown', btn, btns, 1);
      m('mouseup', btn, 0, 1);
      m('click', btn, 0, 1);
    }
    if (btn === 2) {
      try {
        var cev = makeMouseEvent('contextmenu', { x: px, y: py, button: 2, buttons: 0, detail: 1, target: tgt });
        tgt.dispatchEvent(cev);
      } catch (e) {}
    }
  }

  /* =====================================================================
   * 3. 跨域 iframe 递归广播（postMessage）
   * ===================================================================*/
  var BRIDGE = '__vgpad_msg__';

  function broadcast(msg) {
    if (!msg) return;
    var list = document.querySelectorAll('iframe');
    for (var i = 0; i < list.length; i++) {
      try {
        var w = list[i].contentWindow;
        if (w) w.postMessage(msg, '*');
      } catch (e) {}
    }
  }

  // 顶层：本地派发 + 向下广播；子框架：本地派发 + 继续向下广播
  function remoteDispatch(payload) {
    execPayload(payload, true);
    broadcast({ __vgpad: BRIDGE, payload: payload });
  }

  function execPayload(p, fromNetwork) {
    try {
      if (p.kind === 'key') {
        if (p.phase === 'down') {
          fireKeyLocal('keydown', p.def);
          if (p.keypress) fireKeyLocal('keypress', p.def);
        } else if (p.phase === 'up') {
          fireKeyLocal('keyup', p.def);
        } else {
          fireKeyLocal('keydown', p.def);
          if (p.keypress) fireKeyLocal('keypress', p.def);
          fireKeyLocal('keyup', p.def);
        }
      } else if (p.kind === 'mouse') {
        fireMouseLocal(p.action, p.def, p.x, p.y);
      }
    } catch (e) { log('exec fail', e); }
  }

  function installBridge() {
    window.addEventListener('message', function (e) {
      var d = e && e.data;
      if (!d || d.__vgpad !== BRIDGE || !d.payload) return;
      // 只向下转发，避免回环
      execPayload(d.payload, true);
      broadcast({ __vgpad: BRIDGE, payload: d.payload });
    }, false);
    // 子框架告知父层自己已就绪（便于父层立即重播一次状态，可选）
    try { if (!isTop && window.parent) window.parent.postMessage({ __vgpad: BRIDGE, hello: 1 }, '*'); } catch (e) {}
  }

  /* =====================================================================
   * 4. 触发入口（供 UI / 宏调用）
   * ===================================================================*/
  function triggerKey(id, phase) {
    var def = KEY_DEFS[id];
    if (!def) { log('未知按键', id); return; }
    var payload = { kind: 'key', phase: phase || 'press', def: def, keypress: !!CFG.global.sendKeypress };
    execPayload(payload, false);
    if (CFG.global.pierceIframe !== false) broadcast({ __vgpad: BRIDGE, payload: payload });
  }

  function triggerMouse(action, mid) {
    var def = MOUSE_DEFS[mid];
    if (!def) return;
    var x = clamp(CFG.mouse.x, 0, 1) * W();
    var y = clamp(CFG.mouse.y, 0, 1) * H();
    var payload = { kind: 'mouse', action: action, def: def, x: x, y: y };
    execPayload(payload, false);
    if (CFG.global.pierceIframe !== false) broadcast({ __vgpad: BRIDGE, payload: payload });
  }

  function triggerItem(keyObj, phase) {
    if (!keyObj) return;
    if (keyObj.type === 'mouse') triggerMouse(phase === 'up' ? 'up' : (phase === 'down' ? 'down' : 'click'), keyObj.key);
    else if (keyObj.type === 'macro') runMacro(keyObj);
    else triggerKey(keyObj.key, phase);
  }

  function runMacro(keyObj) {
    var steps = parseMacro(keyObj.script || '');
    if (keyObj.__running) return;
    keyObj.__running = true;
    (function loop(i) {
      if (i >= steps.length) { keyObj.__running = false; return; }
      var s = steps[i];
      if (s.wait) {
        setTimeout(function () { loop(i + 1); }, s.wait);
      } else if (s.mouse) {
        triggerMouse(s.act, s.mouse);
        setTimeout(function () { loop(i + 1); }, s.delay || 30);
      } else if (s.wheel) {
        triggerMouse('wheel', s.wheel > 0 ? 'wheelDown' : 'wheelUp');
        setTimeout(function () { loop(i + 1); }, s.delay || 30);
      } else {
        triggerKey(s.key, s.act);
        setTimeout(function () { loop(i + 1); }, s.delay || 30);
      }
    })(0);
  }

  // 宏语法: keydown W / keyup W / press W / wait 100 / mdown left / mup left / click left / wheel 120
  function parseMacro(text) {
    var out = [], lines = String(text || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/[;；]/g, ' ').trim();
      if (!line || line.charAt(0) === '#') continue;
      var m;
      if ((m = line.match(/^(?:wait|sleep|等待)\s+(\d+)$/i))) { out.push({ wait: parseInt(m[1], 10) }); continue; }
      if ((m = line.match(/^(wheel|滚轮)\s*(-?\d+)$/i))) { out.push({ wheel: parseInt(m[2], 10) }); continue; }
      if ((m = line.match(/^(mdown|mup|mclick|click|左键|右键|中键)\s*(left|right|middle|左|右|中)?$/i))) {
        var act = m[1].toLowerCase();
        var btn = (m[2] || 'left').toLowerCase();
        btn = (btn === '左' || btn === 'left') ? 'left' : (btn === 'right' || btn === '右' ? 'right' : 'middle');
        if (act === 'mdown') out.push({ mouse: btn, act: 'down' });
        else if (act === 'mup') out.push({ mouse: btn, act: 'up' });
        else out.push({ mouse: btn, act: 'click' });
        continue;
      }
      if ((m = line.match(/^(keydown|keyup|press|按下|松开|点击)\s+(.+)$/i))) {
        var a = m[1].toLowerCase();
        var phase = (a === 'keydown' || a === '按下') ? 'down' : (a === 'keyup' || a === '松开' ? 'up' : 'press');
        var nm = resolveKeyName(m[2].trim());
        if (nm) out.push({ key: nm, act: phase });
      }
    }
    return out;
  }

  function resolveKeyName(raw) {
    var t = String(raw || '').trim();
    if (!t) return null;
    var alias = {
      '空格': 'Space', 'space': 'Space', 'SPACE': 'Space', 'spacebar': 'Space',
      '←': 'ArrowLeft', 'left': 'ArrowLeft', '左': 'ArrowLeft', '左方向键': 'ArrowLeft',
      '→': 'ArrowRight', 'right': 'ArrowRight', '右': 'ArrowRight', '右方向键': 'ArrowRight',
      '↑': 'ArrowUp', 'up': 'ArrowUp', '上': 'ArrowUp', '上方向键': 'ArrowUp',
      '↓': 'ArrowDown', 'down': 'ArrowDown', '下': 'ArrowDown', '下方向键': 'ArrowDown',
      '回车': 'Enter', 'enter': 'Enter', 'shift': 'Shift', 'ctrl': 'Ctrl', 'control': 'Ctrl',
      'alt': 'Alt', 'tab': 'Tab', 'esc': 'Escape', 'escape': 'Escape', '空格键': 'Space'
    };
    if (alias[t]) return alias[t];
    if (alias[t.toLowerCase()]) return alias[t.toLowerCase()];
    var up = t.toUpperCase();
    if (KEY_DEFS[up]) return up;
    if (KEY_DEFS[t]) return t;
    if (/^[A-Za-z0-9]$/.test(t)) return t.toUpperCase();
    return null;
  }

  /* =====================================================================
   * 5. 存储：IndexedDB（降级 localStorage）
   * ===================================================================*/
  var Store = (function () {
    var DB_NAME = 'vgpad', STORE = 'kv', db = null, useLS = false;
    var LS_PREFIX = 'vgpad:';
    function openDB() {
      return new Promise(function (resolve) {
        if (db) return resolve(db);
        var req;
        try { req = indexedDB.open(DB_NAME, 1); }
        catch (e) { useLS = true; return resolve(null); }
        req.onupgradeneeded = function () {
          var d = req.result;
          if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE);
        };
        req.onsuccess = function () { db = req.result; resolve(db); };
        req.onerror = function () { useLS = true; resolve(null); };
        req.onblocked = function () { useLS = true; resolve(null); };
        setTimeout(function () { if (!db) { useLS = true; resolve(null); } }, 2500);
      });
    }
    function tx(mode, cb) {
      return openDB().then(function (d) {
        if (!d || useLS) return null;
        return new Promise(function (resolve) {
          try {
            var t = d.transaction(STORE, mode), os = t.objectStore(STORE), out;
            out = cb(os);
            t.oncomplete = function () { resolve(out && out.result !== undefined ? out.result : out); };
            t.onerror = function () { resolve(undefined); };
          } catch (e) { resolve(undefined); }
        });
      });
    }
    return {
      get: function (k) {
        return tx('readonly', function (os) { return os.get(k); }).then(function (v) {
          if (v === undefined || v === null) {
            try { var s = localStorage.getItem(LS_PREFIX + k); if (s) return JSON.parse(s); } catch (e) {}
          }
          return v;
        });
      },
      set: function (k, v) {
        try { localStorage.setItem(LS_PREFIX + k, JSON.stringify(v)); } catch (e) {}
        return tx('readwrite', function (os) { return os.put(v, k); });
      },
      del: function (k) {
        try { localStorage.removeItem(LS_PREFIX + k); } catch (e) {}
        return tx('readwrite', function (os) { return os['delete'](k); });
      },
      keys: function () {
        return tx('readonly', function (os) { return os.getAllKeys(); }).then(function (v) { return v || []; });
      },
      backend: function () { return useLS ? 'localStorage' : 'IndexedDB'; }
    };
  })();

  /* =====================================================================
   * 6. 配置模型 / 预设 / 布局
   * ===================================================================*/
  var CFG = null;

  function defaultConfig() {
    return {
      v: 1,
      profile: (location.hostname || 'default'),
      mode: 'play',              // play | single | all
      locked: false,
      visible: true,
      global: { color: '#ff9800', scale: 1, opacity: 0.85, sendKeypress: true, autoRepeat: false, pierceIframe: true },
      mouse: { x: 0.5, y: 0.45 },
      groups: []
    };
  }

  function mkGroup(name, type, color) {
    return { id: uid(), name: name, type: type || 'keyboard', inherit: false, theme: { color: color || CFG.global.color || '#ff9800', scale: 1, opacity: 0.85 }, keys: [] };
  }
  /* --- 内置 SVG 图标集（currentColor 白色描边/填充，随按键缩放） --- */
  var ICONS = {
    ArrowLeft: '<path d="M15.4 4.6 8 12l7.4 7.4 1.8-1.8L11.6 12l5.6-5.6z"/>',
    ArrowRight: '<path d="M8.6 4.6 16 12l-7.4 7.4-1.8-1.8L12.4 12 6.8 6.4z"/>',
    ArrowUp: '<path d="M12 4.6 4.6 12l1.8 1.8L12 8.2l5.6 5.6 1.8-1.8z"/>',
    ArrowDown: '<path d="M12 19.4 19.4 12l-1.8-1.8L12 15.8l-5.6-5.6L4.6 12z"/>',
    Space: '<path d="M3.5 9.5h17a1.5 1.5 0 0 1 0 5h-17a1.5 1.5 0 0 1 0-5z" opacity=".95"/>',
    Jump: '<path d="M12 3.5 6.2 9.3l1.7 1.7 2.6-2.6v8.4h2.9V8.4l2.6 2.6 1.7-1.7z"/><rect x="5" y="19" width="14" height="2" rx="1"/>',
    Enter: '<path d="M9 7v5.2H4.6l1.6-1.6L5 9.4 1.4 13l3.6 3.6 1.2-1.2L4.6 14H11a1.6 1.6 0 0 0 1.6-1.6V7z"/><rect x="13" y="6" width="8" height="2" rx="1"/><rect x="13" y="12" width="8" height="2" rx="1"/>',
    Shift: '<path d="M12 3.6 5.4 10.2l1.7 1.7L10 9v9.4h4V9l2.9 2.9 1.7-1.7z"/>',
    Escape: '<path d="M12 4.2 5.2 11l-1.6-1.6L11 2.6h2l7.4 6.8-1.6 1.6z"/><rect x="10.6" y="11.4" width="2.8" height="8" rx="1.4"/>',
    Tab: '<path d="M3 8h11.6l-2.3-2.3 1.5-1.5L18.6 9l-4.8 4.8-1.5-1.5L14.6 10H3z"/><rect x="13" y="16" width="8" height="2.4" rx="1.2"/>',
    mLeft: '<rect x="7.2" y="3" width="9.6" height="18" rx="4.8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M7.2 8.6V7a4 4 0 0 1 4-4h1.6v5.6z"/>',
    mRight: '<rect x="7.2" y="3" width="9.6" height="18" rx="4.8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M16.8 8.6V7a4 4 0 0 0-4-4h-1.6v5.6z"/>',
    mMiddle: '<rect x="7.2" y="3" width="9.6" height="18" rx="4.8" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="11.1" y="5" width="1.8" height="4.6" rx=".9"/>',
    wheelUp: '<rect x="7.2" y="3" width="9.6" height="18" rx="4.8" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".55"/><path d="M12 4.4 7.6 8.8l1.5 1.5L12 7.4l2.9 2.9 1.5-1.5z"/><path d="M12 19.6 16.4 15l-1.5-1.5L12 16.4l-2.9-2.9-1.5 1.5z" opacity=".35"/>',
    wheelDown: '<rect x="7.2" y="3" width="9.6" height="18" rx="4.8" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".55"/><path d="M12 4.4 7.6 8.8l1.5 1.5L12 7.4l2.9 2.9 1.5-1.5z" opacity=".35"/><path d="M12 19.6 16.4 15l-1.5-1.5L12 16.4l-2.9-2.9-1.5 1.5z"/>',
    macro: '<path d="M13.6 2 5 14h5.4L9.4 22 19 9.4h-5.6z"/>',
    gamepad: '<path d="M7.8 7h8.4a5.8 5.8 0 0 1 5.8 5.8v.6a3.4 3.4 0 0 1-6.1 2.1l-.9-1.1h-6.8l-.9 1.1A3.4 3.4 0 0 1 2 13.4v-.6A5.8 5.8 0 0 1 7.8 7z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M7.6 10.6v3.2M6 12.2h3.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="16" cy="11.4" r="1.2"/><circle cx="18" cy="13.6" r="1.2"/>',
    cross: '<path d="M12 2.6v18.8M2.6 12h18.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="12" r="7.4" fill="none" stroke="currentColor" stroke-width="1.6"/>'
  };

  // 自动匹配图标：鼠标类取鼠标图标，方向/空格等功能键取形状图标，字母数字键留文字（更易辨认）
  function autoIcon(type, keyId) {
    if (type === 'mouse') {
      return ({ left: 'mLeft', right: 'mRight', middle: 'mMiddle', wheelUp: 'wheelUp', wheelDown: 'wheelDown' })[keyId] || null;
    }
    if (type === 'macro') return 'macro';
    if (ICONS[keyId]) return keyId;
    return null;
  }
  function svgIcon(name, size) {
    if (!name || !ICONS[name]) return '';
    return '<svg viewBox="0 0 24 24" width="' + Math.round(size * 0.62) + '" height="' + Math.round(size * 0.62) +
      '" fill="currentColor" aria-hidden="true">' + ICONS[name] + '</svg>';
  }

  function mkKey(type, keyId, label) {
    var lbl = label;
    if (!lbl) {
      if (type === 'key') lbl = (KEY_DEFS[keyId] && KEY_DEFS[keyId].label) || keyId;
      else if (type === 'mouse') lbl = (MOUSE_DEFS[keyId] && MOUSE_DEFS[keyId].label) || keyId;
      else lbl = '宏';
    }
    return { id: uid(), type: type, key: keyId, label: lbl, icon: 'auto', x: null, y: null, inherit: true, theme: { color: null, scale: 1, opacity: null }, script: '' };
  }

  function presetBinghuo7() {
    var g1 = mkGroup('冰娃', 'keyboard', '#2f7de1');
    var k1 = mkKey('key', 'A'), k2 = mkKey('key', 'D'), k3 = mkKey('key', 'W');
    k3.icon = 'Jump'; k3.label = '跳';
    g1.keys = [k1, k2, k3];
    var g2 = mkGroup('火娃', 'keyboard', '#c0562b');
    var h1 = mkKey('key', 'ArrowLeft'), h2 = mkKey('key', 'ArrowRight'), h3 = mkKey('key', 'ArrowUp');
    h3.icon = 'Jump'; h3.label = '跳';
    g2.keys = [h1, h2, h3];
    var g3 = mkGroup('新伙伴', 'keyboard', '#2fae63');
    var p1 = mkKey('key', 'G'), p2 = mkKey('key', 'J'), p3 = mkKey('key', 'Y');
    p3.icon = 'Jump'; p3.label = '跳';
    g3.keys = [p1, p2, p3];
    var g4 = mkGroup('切换角色', 'keyboard', '#ffb300');
    var s1 = mkKey('key', 'Space', '切换');
    s1.icon = 'Space';
    g4.keys = [s1];
    return [g1, g2, g3, g4];
  }

  // 继承规则：颜色/透明度按「整体 → 分组（未继承时覆盖）→ 单键（未继承时覆盖）」；
  // 缩放为三级相乘（整体 × 分组 × 单键），避免"继承勾选后分组缩放失效"的反直觉。
  function effectiveTheme(group, keyObj) {
    var g = CFG.global;
    var t = { color: g.color, scale: g.scale, opacity: g.opacity };
    t.scale = (+g.scale || 1) * (group && group.theme ? (+group.theme.scale || 1) : 1) * (keyObj && keyObj.theme ? (+keyObj.theme.scale || 1) : 1);
    // 勾选「继承整体」时忽略本组自定义色；否则使用分组自己的颜色/透明度
    if (group && group.inherit !== true && group.theme) {
      if (group.theme.color) t.color = group.theme.color;
      if (group.theme.opacity != null) t.opacity = group.theme.opacity;
    }
    if (keyObj && keyObj.inherit === false && keyObj.theme) {
      if (keyObj.theme.color) t.color = keyObj.theme.color;
      if (keyObj.theme.opacity != null) t.opacity = keyObj.theme.opacity;
    }
    return t;
  }

  function keySize(keyObj, group) {
    var t = effectiveTheme(group, keyObj);
    return Math.round(52 * (t.scale || 1));
  }

  var GROUP_SLOTS = [
    function (cw, ch) { return { x: 14, y: H() - ch - 24 }; },                    // 左下
    function (cw, ch) { return { x: W() - cw - 14, y: H() - ch - 24 }; },         // 右下
    function (cw, ch) { return { x: W() - cw - 14, y: H() - ch * 2 - 60 }; },     // 右上
    function (cw, ch) { return { x: Math.round((W() - cw) / 2), y: H() - ch - 12 }; }, // 中下
    function (cw, ch) { return { x: 14, y: H() - ch * 2 - 60 }; },                // 左上
    function (cw, ch) { return { x: Math.round((W() - cw) / 2), y: 120 }; }       // 中上
  ];

  function ensureLayout() {
    var pad = 8, size = keySize(null, null);
    for (var gi = 0; gi < CFG.groups.length; gi++) {
      var g = CFG.groups[gi];
      var n = g.keys.length;
      if (!n) continue;
      var cols = n === 3 ? 2 : Math.min(3, Math.max(1, n));
      var rows = n === 3 ? 2 : Math.ceil(n / cols);
      var cw = cols * (size + pad) - pad;
      var ch = rows * (size + pad) - pad;
      var slot = (GROUP_SLOTS[gi % GROUP_SLOTS.length])(cw, ch);
      var baseX = clamp(slot.x, 4, Math.max(4, W() - cw - 4));
      var baseY = clamp(slot.y, 4, Math.max(4, H() - ch - 4));
      for (var i = 0; i < n; i++) {
        var k = g.keys[i];
        if (k.x == null || k.y == null) {
          if (n === 3) {
            // 三角形：0 左下, 1 右下, 2 中上
            if (i === 0) { k.x = baseX; k.y = baseY + size + pad; }
            else if (i === 1) { k.x = baseX + size + pad; k.y = baseY + size + pad; }
            else { k.x = baseX + Math.round((size + pad) / 2); k.y = baseY; }
          } else {
            k.x = baseX + (i % cols) * (size + pad);
            k.y = baseY + Math.floor(i / cols) * (size + pad);
          }
        }
        clampKey(k, size);
      }
    }
  }

  function clampKey(k, size) {
    var s = size || keySize(null, null);
    k.x = clamp(k.x, 0, Math.max(0, W() - s));
    k.y = clamp(k.y, 0, Math.max(0, H() - s));
  }

  function normalizeConfig(c) {
    var d = defaultConfig();
    if (!c || typeof c !== 'object') return d;
    var out = d;
    if (typeof c.profile === 'string') out.profile = c.profile;
    if (c.mode) out.mode = c.mode;
    out.locked = !!c.locked;
    out.visible = c.visible !== false;
    if (c.global) for (var k in d.global) if (c.global[k] !== undefined) out.global[k] = c.global[k];
    if (c.mouse) { out.mouse.x = clamp(+c.mouse.x || 0, 0, 1); out.mouse.y = clamp(+c.mouse.y || 0, 0, 1); }
    if (Array.isArray(c.groups)) {
      out.groups = c.groups.map(function (g) {
        var ng = mkGroup(g && g.name, g && g.type, (g && g.theme && g.theme.color) || '#ff9800');
        ng.id = (g && g.id) || ng.id;
        ng.inherit = !!(g && g.inherit === true);
        if (g && g.theme) { ng.theme.scale = +g.theme.scale || 1; ng.theme.opacity = g.theme.opacity == null ? 0.85 : +g.theme.opacity; ng.theme.color = g.theme.color || ng.theme.color; }
        ng.keys = (g && Array.isArray(g.keys) ? g.keys : []).map(function (k) {
          var nk = mkKey(k && k.type, k && k.key, k && k.label);
          nk.id = (k && k.id) || nk.id;
          if (k && (k.type === 'key' || k.type === 'mouse' || k.type === 'macro')) nk.type = k.type;
          if (k && k.script != null) nk.script = k.script;
          nk.inherit = !(k && k.inherit === false);
          if (k && k.icon) nk.icon = k.icon;
          if (k && k.theme) { nk.theme = { color: k.theme.color || null, scale: +k.theme.scale || 1, opacity: k.theme.opacity == null ? null : +k.theme.opacity }; }
          nk.x = (k && typeof k.x === 'number') ? k.x : null;
          nk.y = (k && typeof k.y === 'number') ? k.y : null;
          return nk;
        });
        return ng;
      });
    }
    return out;
  }

  /* =====================================================================
   * 7. 自动识别「操作指南」→ 生成预设
   * ===================================================================*/
  var TOKEN_RE = /(←|→|↑|↓|空格|空格键|回车|enter|shift|ctrl|control|alt|tab|esc|escape|[A-Za-z]|F(?:1[0-2]|[1-9])|鼠标左键|鼠标右键|鼠标中键|滚轮)/i;

  function pageGuideText() {
    var root = document.body;
    if (!root) return '';
    var txt = '';
    try { txt = (root.innerText || root.textContent || ''); } catch (e) { txt = root.textContent || ''; }
    var blocks = [];
    // 优先取带语义的容器
    var sels = ['[class*=guide]', '[class*=Guide]', '[class*=help]', '[class*=Help]', '[class*=desc]', '[class*=Desc]',
      '[class*=intro]', '[class*=Intro]', '[class*=shuoming]', '[class*=sm]', '[id*=guide]', '[id*=help]', '[id*=desc]',
      '[class*=play]', '[class*=Play]', '[class*=operate]', '[class*=Operate]'];
    var seen = {};
    for (var s = 0; s < sels.length; s++) {
      try {
        var list = document.querySelectorAll(sels[s]);
        for (var i = 0; i < list.length; i++) {
          var t = (list[i].innerText || list[i].textContent || '').trim();
          if (t && t.length < 2000 && !seen[t]) { seen[t] = 1; blocks.push(t); }
        }
      } catch (e) {}
    }
    var out = blocks.join('\n');
    if (out.length < 10) out = txt.slice(0, 6000);
    return out;
  }

  function parseGuideToGroups(text) {
    var lines = String(text || '').split(/\r?\n/);
    var groups = [], cur = null;
    function push(role, color) {
      cur = mkGroup(role || '按键组', 'keyboard', color || '#ff9800');
      groups.push(cur);
      return cur;
    }
    var ROLE_COLOR = [
      [/火|红|red|fire/i, '#c0562b'],
      [/冰|蓝|blue|ice|water/i, '#2f7de1'],
      [/伙伴|绿|green|新/i, '#2fae63'],
      [/黄|yellow/i, '#ffb300'],
      [/紫|purple/i, '#8e5bd8']
    ];
    for (var li = 0; li < lines.length; li++) {
      var line = lines[li].trim();
      if (!line) continue;
      if (!TOKEN_RE.test(line)) continue;
      if (/^(操作|游戏说明|操作说明|操作指南|游戏指南|按键说明|控制)/.test(line) && line.length < 14) continue;
      var role = null;
      var m = line.match(/^([^：:；;，,。]{1,10})\s*[：:]\s*(.+)$/);
      var body = line;
      if (m && !TOKEN_RE.test(m[1])) { role = m[1].trim(); body = m[2]; }
      var color = '#ff9800';
      for (var c = 0; c < ROLE_COLOR.length; c++) if (ROLE_COLOR[c][0].test(role || line)) { color = ROLE_COLOR[c][1]; break; }
      if (role && (!cur || cur.name !== role)) push(role, color);
      if (!cur) push(role || '按键组', color);
      // 提取键
      var keys = [];
      body.replace(/←/g, function () { keys.push('ArrowLeft'); return ''; });
      body.replace(/→/g, function () { keys.push('ArrowRight'); return ''; });
      body.replace(/↑/g, function () { keys.push('ArrowUp'); return ''; });
      body.replace(/↓/g, function () { keys.push('ArrowDown'); return ''; });
      body.replace(/空格键|空格|spacebar|space/gi, function () { keys.push('Space'); return ''; });
      body.replace(/回车|enter/gi, function () { keys.push('Enter'); return ''; });
      body.replace(/\bshift\b/gi, function () { keys.push('Shift'); return ''; });
      body.replace(/\bctrl\b|\bcontrol\b/gi, function () { keys.push('Ctrl'); return ''; });
      body.replace(/\balt\b/gi, function () { keys.push('Alt'); return ''; });
      body.replace(/\btab\b/gi, function () { keys.push('Tab'); return ''; });
      body.replace(/\besc\b|\bescape\b/gi, function () { keys.push('Escape'); return ''; });
      body.replace(/\bF(1[0-2]|[1-9])\b/gi, function (s) { keys.push(s.toUpperCase()); return ''; });
      // 大写字母串 WASD / AD 等
      var runs = body.match(/\b[A-Z]{1,4}\b/g);
      if (runs) {
        for (var r = 0; r < runs.length; r++) {
          var word = runs[r];
          if (/^(HTML|URL|HTTP|HTTP|JS|CSS|VIP|NPC|OK|ID|PC|APP|IOS|ANDROID|RMB|USD)$/.test(word)) continue;
          if (word.length === 1) keys.push(word);
          else if (/^(WASD|WDSA)$/i.test(word)) { keys.push('W'); keys.push('A'); keys.push('S'); keys.push('D'); }
          else { for (var q = 0; q < word.length; q++) keys.push(word[q]); }
        }
      }
      // 鼠标（独立归入「鼠标」组，避免与键盘角色组混排）
      var mouseKeys = [];
      body.replace(/鼠标左键|左键/g, function () { mouseKeys.push('left'); return ''; });
      body.replace(/鼠标右键|右键/g, function () { mouseKeys.push('right'); return ''; });
      body.replace(/鼠标中键|中键/g, function () { mouseKeys.push('middle'); return ''; });
      body.replace(/滚轮(上)?/g, function () { mouseKeys.push('wheelUp'); return ''; });
      body.replace(/滚轮下/g, function () { mouseKeys.push('wheelDown'); return ''; });

      for (var a = 0; a < keys.length; a++) {
        if (!KEY_DEFS[keys[a]]) continue;
        if (cur.keys.length >= 8) break;
        var dup = false;
        for (var b = 0; b < cur.keys.length; b++) if (cur.keys[b].key === keys[a]) dup = true;
        if (!dup) cur.keys.push(mkKey('key', keys[a]));
      }
      if (mouseKeys.length) {
        var mg = null;
        for (var q2 = 0; q2 < groups.length; q2++) if (groups[q2].type === 'mouse') { mg = groups[q2]; break; }
        if (!mg) { mg = mkGroup('鼠标', 'mouse', '#8e5bd8'); groups.push(mg); }
        for (var d2 = 0; d2 < mouseKeys.length; d2++) {
          if (mg.keys.length >= 8) break;
          var dupM = false;
          for (var d3 = 0; d3 < mg.keys.length; d3++) if (mg.keys[d3].key === mouseKeys[d2]) dupM = true;
          if (!dupM) mg.keys.push(mkKey('mouse', mouseKeys[d2]));
        }
      }
    }
    // 清理空组 & 去重
    var res = [];
    for (var z = 0; z < groups.length; z++) if (groups[z].keys.length) res.push(groups[z]);
    return res;
  }

  /* =====================================================================
   * 8. 样式
   * ===================================================================*/
  var CSS = [
    '#' + ROOT_ID + '{}',
    '#__vgpad_root .vgp-layer{position:fixed;left:0;top:0;width:0;height:0;z-index:2147483000;}',
    '#__vgpad_root .vgp-key{position:fixed;display:flex;align-items:center;justify-content:center;',
    'border-radius:50%;color:#fff;font:600 16px/1 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;',
    'text-shadow:0 1px 2px rgba(0,0,0,.55);box-shadow:0 3px 10px rgba(0,0,0,.35),inset 0 0 0 2px rgba(255,255,255,.28);',
    'user-select:none;-webkit-user-select:none;touch-action:none;-webkit-touch-callout:none;cursor:pointer;',
    'transition:transform .05s ease,opacity .15s ease;z-index:2147483001;}',
    '#__vgpad_root .vgp-key.vgp-active{transform:scale(.9);filter:brightness(1.35);}',
    '#__vgpad_root .vgp-key.vgp-sel{box-shadow:0 0 0 3px #fff,0 3px 10px rgba(0,0,0,.4);}',
    '#__vgpad_root .vgp-cross{position:fixed;z-index:2147483002;width:36px;height:36px;margin:-18px 0 0 -18px;',
    'border-radius:50%;display:flex;align-items:center;justify-content:center;',
    'color:#fff;background:rgba(0,0,0,.32);box-shadow:0 0 0 2px rgba(255,255,255,.35);touch-action:none;}',
    '#__vgpad_root svg{display:block;pointer-events:none;}',
    '#__vgpad_root .vgp-handle{position:fixed;right:10px;bottom:12px;width:44px;height:44px;border-radius:50%;',
    'background:rgba(20,20,20,.78);color:#fff;display:flex;align-items:center;justify-content:center;',
    'font:700 18px/1 system-ui;z-index:2147483005;box-shadow:0 3px 12px rgba(0,0,0,.4);touch-action:none;',
    'border:1px solid rgba(255,255,255,.25);}',
    '#__vgpad_root .vgp-panel{position:fixed;left:0;right:0;bottom:0;max-height:78vh;overflow:auto;',
    'background:#15171c;color:#e9eef5;z-index:2147483006;padding:10px 12px 16px;',
    'font:13px/1.55 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;',
    'box-shadow:0 -6px 24px rgba(0,0,0,.5);border-top:1px solid rgba(255,255,255,.12);-webkit-overflow-scrolling:touch;}',
    '#__vgpad_root .vgp-panel h3{margin:0 0 8px;font-size:15px;color:#ffd08a;}',
    '#__vgpad_root .vgp-panel h4{margin:12px 0 6px;font-size:13px;color:#9fd2ff;border-bottom:1px solid rgba(255,255,255,.1);padding-bottom:4px;}',
    '#__vgpad_root .vgp-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:6px 0;}',
    '#__vgpad_root .vgp-row>label{opacity:.85;min-width:60px;}',
    '#__vgpad_root .vgp-btn{background:#2b3140;color:#e9eef5;border:1px solid rgba(255,255,255,.16);',
    'border-radius:8px;padding:7px 10px;font-size:13px;cursor:pointer;}',
    '#__vgpad_root .vgp-btn:active{background:#3b4457;}',
    '#__vgpad_root .vgp-btn.vgp-primary{background:#2f7de1;border-color:#2f7de1;}',
    '#__vgpad_root .vgp-btn.vgp-danger{background:#a33;border-color:#a33;}',
    '#__vgpad_root .vgp-btn.vgp-on{background:#2fae63;border-color:#2fae63;}',
    '#__vgpad_root .vgp-panel input[type=text],#__vgpad_root .vgp-panel input[type=number],',
    '#__vgpad_root .vgp-panel select,#__vgpad_root .vgp-panel textarea{background:#1e222b;color:#e9eef5;',
    'border:1px solid rgba(255,255,255,.16);border-radius:8px;padding:6px 8px;font-size:13px;width:100%;box-sizing:border-box;}',
    '#__vgpad_root .vgp-panel input[type=range]{width:120px;}',
    '#__vgpad_root .vgp-panel input[type=color]{width:44px;height:30px;padding:0;border:1px solid rgba(255,255,255,.2);background:none;}',
    '#__vgpad_root .vgp-group{border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:8px;margin:8px 0;background:#1a1e26;}',
    '#__vgpad_root .vgp-tips{opacity:.6;font-size:12px;margin:6px 0;}',
    '#__vgpad_root .vgp-chip{display:inline-flex;align-items:center;gap:4px;background:#262c38;border:1px solid rgba(255,255,255,.14);',
    'border-radius:999px;padding:4px 9px;margin:3px 4px 0 0;font-size:12px;}',
    '#__vgpad_root .vgp-chip b{font-weight:600;}',
    '#__vgpad_root .vgp-close{float:right;background:#3a3f4b;}',
    '#__vgpad_root .vgp-toast{position:fixed;left:50%;transform:translateX(-50%);bottom:12%;background:rgba(0,0,0,.85);',
    'color:#fff;padding:8px 14px;border-radius:20px;font-size:13px;z-index:2147483007;max-width:80vw;text-align:center;}'
  ].join('\n');

  function injectCSS() {
    if (document.getElementById('__vgpad_css')) return;
    var st = document.createElement('style');
    st.id = '__vgpad_css';
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  /* =====================================================================
   * 9. UI 构建与交互（仅顶层）
   * ===================================================================*/
  // —— 指针事件兼容层：新浏览器用 PointerEvent，老 Android / iOS 12 回退到 touch 事件 ——
  var HAS_PE = (typeof window.PointerEvent === 'function');
  var EV_DOWN = HAS_PE ? 'pointerdown' : 'touchstart';
  var EV_MOVE = HAS_PE ? 'pointermove' : 'touchmove';
  var EV_UP = HAS_PE ? 'pointerup' : 'touchend';
  var EV_CANCEL = HAS_PE ? 'pointercancel' : 'touchcancel';
  function normPtr(e) {
    var t = (e && e.touches && e.touches[0]) || (e && e.changedTouches && e.changedTouches[0]);
    if (!t) return e;
    return {
      clientX: t.clientX, clientY: t.clientY, target: e.target, pointerId: e.pointerId || 1,
      preventDefault: function () { try { e.preventDefault(); } catch (_) {} },
      stopPropagation: function () { try { e.stopPropagation(); } catch (_) {} }
    };
  }

  var rootEl, layerEl, handleEl, crossEl, panelEl = null, selectedKeyId = null;
  var repeatTimers = {};

  function buildUI() {
    injectCSS();
    rootEl = document.createElement('div');
    rootEl.id = ROOT_ID;
    layerEl = document.createElement('div');
    layerEl.className = 'vgp-layer';
    handleEl = document.createElement('div');
    handleEl.className = 'vgp-handle';
    handleEl.innerHTML = svgIcon('gamepad', 26);
    crossEl = document.createElement('div');
    crossEl.className = 'vgp-cross';
    crossEl.innerHTML = svgIcon('cross', 20);
    rootEl.appendChild(layerEl);
    rootEl.appendChild(crossEl);
    rootEl.appendChild(handleEl);
    (document.body || document.documentElement).appendChild(rootEl);
    renderKeys();
    bindHandle();
    bindCross();
    // 阻止面板/按键上的页面滚动与缩放
    document.addEventListener('touchmove', function (e) {
      if (inUI(e.target)) { try { e.preventDefault(); } catch (err) {} }
    }, { passive: false });
    window.addEventListener('resize', function () { ensureLayout(); renderKeys(); positionCross(); });
    window.addEventListener('orientationchange', function () { setTimeout(function () { ensureLayout(); renderKeys(); positionCross(); }, 350); });
  }

  function findKey(id) {
    for (var i = 0; i < CFG.groups.length; i++) {
      var g = CFG.groups[i];
      for (var j = 0; j < g.keys.length; j++) if (g.keys[j].id === id) return { g: g, k: g.keys[j] };
    }
    return null;
  }

  function renderKeys() {
    if (!layerEl) return;
    layerEl.innerHTML = '';
    if (!CFG.visible) { crossEl.style.display = 'none'; return; }
    for (var i = 0; i < CFG.groups.length; i++) {
      var g = CFG.groups[i];
      for (var j = 0; j < g.keys.length; j++) {
        var k = g.keys[j];
        var t = effectiveTheme(g, k);
        var size = keySize(k, g);
        var el = document.createElement('div');
        el.className = 'vgp-key' + (selectedKeyId === k.id ? ' vgp-sel' : '');
        el.dataset.id = k.id;
        el.style.left = k.x + 'px';
        el.style.top = k.y + 'px';
        el.style.width = size + 'px';
        el.style.height = size + 'px';
        el.style.background = t.color;
        el.style.opacity = String(t.opacity == null ? 0.85 : t.opacity);
        el.style.fontSize = Math.max(11, Math.round(size * 0.34)) + 'px';
        var iconName = k.icon === 'auto' ? autoIcon(k.type, k.key) : (k.icon === 'text' ? null : k.icon);
        var svg = iconName ? svgIcon(iconName, size) : '';
        el.innerHTML = svg || '<span>' + esc(k.label) + '</span>';
        layerEl.appendChild(el);
      }
    }
    crossEl.style.display = (CFG.mode === 'play') ? 'none' : 'flex';
    positionCross();
  }

  function positionCross() {
    crossEl.style.left = (clamp(CFG.mouse.x, 0, 1) * W()) + 'px';
    crossEl.style.top = (clamp(CFG.mouse.y, 0, 1) * H()) + 'px';
  }

  function toast(msg, ms) {
    var t = document.createElement('div');
    t.className = 'vgp-toast';
    t.textContent = msg;
    rootEl.appendChild(t);
    setTimeout(function () { try { t.remove(); } catch (e) {} }, ms || 1600);
  }

  function bindHandle() {
    var moved = false, sx = 0, sy = 0;
    handleEl.addEventListener(EV_DOWN, function (e) {
      e = normPtr(e);
      moved = false; sx = e.clientX; sy = e.clientY;
      try { handleEl.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });
    handleEl.addEventListener(EV_MOVE, function (e) {
      e = normPtr(e);
      if (Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) > 6) moved = true;
      if (moved) {
        handleEl.style.right = 'auto';
        handleEl.style.bottom = 'auto';
        handleEl.style.left = (e.clientX - 22) + 'px';
        handleEl.style.top = (e.clientY - 22) + 'px';
      }
    });
    handleEl.addEventListener(EV_UP, function (e) {
      e = normPtr(e);
      if (!moved) togglePanel();
    });
    handleEl.addEventListener('touchstart', function (e) { e.preventDefault(); }, { passive: false });
  }

  function bindCross() {
    var dragging = false, ox = 0, oy = 0;
    crossEl.addEventListener(EV_DOWN, function (e) {
      e = normPtr(e);
      if (CFG.mode === 'play') return;
      dragging = true;
      var r = crossEl.getBoundingClientRect();
      ox = e.clientX - (r.left + r.width / 2);
      oy = e.clientY - (r.top + r.height / 2);
      try { crossEl.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });
    crossEl.addEventListener(EV_MOVE, function (e) {
      e = normPtr(e);
      if (!dragging) return;
      CFG.mouse.x = clamp((e.clientX - ox) / W(), 0, 1);
      CFG.mouse.y = clamp((e.clientY - oy) / H(), 0, 1);
      positionCross();
    });
    crossEl.addEventListener(EV_UP, function () { if (dragging) { dragging = false; save(); } });
  }

  // 按键交互：游玩模式触发；single 拖动单键；all 拖动整体
  function bindLayer() {
    var dragState = null;
    layerEl.addEventListener(EV_DOWN, function (e) {
      e = normPtr(e);
      var el = e.target.closest ? e.target.closest('.vgp-key') : null;
      if (!el) {
        if (CFG.mode === 'all' && !CFG.locked) startDragAll(e);
        return;
      }
      var f = findKey(el.dataset.id);
      if (!f) return;
      e.preventDefault();
      if (CFG.mode === 'play') {
        el.classList.add('vgp-active');
        pressStart(f.k, el);
      } else if (CFG.mode === 'single') {
        if (CFG.locked) { selectedKeyId = f.k.id; renderKeys(); renderPanel(); return; }
        dragState = { id: f.k.id, ox: e.clientX - f.k.x, oy: e.clientY - f.k.y, moved: false, group: f.g };
        selectedKeyId = f.k.id;
        el.classList.add('vgp-sel');
      } else if (CFG.mode === 'all') {
        startDragAll(e);
      }
    });
    layerEl.addEventListener(EV_MOVE, function (e) {
      e = normPtr(e);
      if (!dragState) return;
      var f = findKey(dragState.id);
      if (!f) return;
      dragState.moved = true;
      f.k.x = e.clientX - dragState.ox;
      f.k.y = e.clientY - dragState.oy;
      clampKey(f.k, keySize(f.k, f.g));
      var el = layerEl.querySelector('[data-id="' + f.k.id + '"]');
      if (el) { el.style.left = f.k.x + 'px'; el.style.top = f.k.y + 'px'; }
    });
    function endDrag() {
      if (dragState) { dragState = null; save(); }
      if (dragAll) { dragAll = null; save(); }
    }
    layerEl.addEventListener(EV_UP, endDrag);
    layerEl.addEventListener(EV_CANCEL, endDrag);

    var dragAll = null;
    function startDragAll(e) {
      dragAll = { sx: e.clientX, sy: e.clientY, snapshot: CFG.groups.map(function (g) { return g.keys.map(function (k) { return { k: k, x: k.x, y: k.y }; }); }) };
      layerEl.addEventListener(EV_MOVE, onMoveAll);
    }
    function onMoveAll(e) {
      e = normPtr(e);
      if (!dragAll) return;
      var dx = e.clientX - dragAll.sx, dy = e.clientY - dragAll.sy;
      dragAll.snapshot.forEach(function (arr) {
        arr.forEach(function (it) {
          it.k.x = it.x + dx; it.k.y = it.y + dy;
          clampKey(it.k, keySize(it.k, null));
          var el = layerEl.querySelector('[data-id="' + it.k.id + '"]');
          if (el) { el.style.left = it.k.x + 'px'; el.style.top = it.k.y + 'px'; }
        });
      });
    }
    layerEl.addEventListener(EV_UP, function () {
      if (dragAll) { layerEl.removeEventListener(EV_MOVE, onMoveAll); }
    });
  }

  function pressStart(k, el) {
    triggerItem(k, 'down');
    var release = function () {
      try { el.classList.remove('vgp-active'); } catch (e) {}
      triggerItem(k, 'up');
      if (repeatTimers[k.id]) { clearInterval(repeatTimers[k.id]); delete repeatTimers[k.id]; }
      document.removeEventListener(EV_UP, release);
      document.removeEventListener('pointercancel', release);
    };
    document.addEventListener(EV_UP, release);
    document.addEventListener(EV_CANCEL, release);
    if (CFG.global.autoRepeat && k.type === 'key') {
      repeatTimers[k.id] = setInterval(function () { triggerItem(k, 'down'); }, 70);
    }
  }

  /* =====================================================================
   * 10. 控制面板
   * ===================================================================*/
  function togglePanel() {
    if (panelEl) { panelEl.remove(); panelEl = null; return; }
    panelEl = document.createElement('div');
    panelEl.className = 'vgp-panel';
    panelEl.innerHTML = panelHTML();
    rootEl.appendChild(panelEl);
    bindPanel();
  }

  function keyOptionsHTML() {
    var kb = [], ms = [];
    for (var id in KEY_DEFS) if (Object.prototype.hasOwnProperty.call(KEY_DEFS, id)) kb.push('<option value="' + id + '">' + esc(KEY_DEFS[id].label + ' · ' + id) + '</option>');
    for (var m in MOUSE_DEFS) if (Object.prototype.hasOwnProperty.call(MOUSE_DEFS, m)) ms.push('<option value="' + m + '">' + esc(MOUSE_DEFS[m].label) + '</option>');
    return '<optgroup label="键盘按键">' + kb.join('') + '</optgroup><optgroup label="鼠标操作">' + ms.join('') + '</optgroup>';
  }

  var ICON_LABELS = { ArrowLeft: '← 左箭头', ArrowRight: '→ 右箭头', ArrowUp: '↑ 上箭头', ArrowDown: '↓ 下箭头', Space: '空格条', Jump: '跳跃', Enter: '回车', Shift: 'Shift', Escape: 'Esc', Tab: 'Tab', mLeft: '鼠标左键', mRight: '鼠标右键', mMiddle: '鼠标中键', wheelUp: '滚轮上', wheelDown: '滚轮下', macro: '闪电(宏)', gamepad: '手柄', cross: '准星' };
  function iconOptionsHTML(cur) {
    var o = '<option value="auto"' + (cur === 'auto' ? ' selected' : '') + '>自动</option>';
    o += '<option value="text"' + (cur === 'text' ? ' selected' : '') + '>仅文字</option>';
    for (var n in ICONS) if (Object.prototype.hasOwnProperty.call(ICONS, n)) {
      o += '<option value="' + n + '"' + (cur === n ? ' selected' : '') + '>' + esc(ICON_LABELS[n] || n) + '</option>';
    }
    return o;
  }

  function panelHTML() {
    var g = CFG.global;
    var h = '';
    h += '<button class="vgp-btn vgp-close" data-act="close">关闭 ✕</button>';
    h += '<h3>虚拟按键面板 <span style="opacity:.6;font-size:12px">' + esc(CFG.profile) + '</span></h3>';

    // 模式
    h += '<h4>模式与布局</h4>';
    h += '<div class="vgp-row">';
    h += btn('mode', 'play', CFG.mode === 'play', '游玩');
    h += btn('mode', 'single', CFG.mode === 'single', '单键移动');
    h += btn('mode', 'all', CFG.mode === 'all', '整体移动');
    h += '</div>';
    h += '<div class="vgp-row">';
    h += btn('toggle', 'locked', CFG.locked, '锁定布局');
    h += btn('toggle', 'visible', !CFG.visible, '隐藏按键');
    h += btn('act', 'relayout', false, '重排布局');
    h += '</div>';

    // 整体主题
    h += '<h4>整体主题（继承基准）</h4>';
    h += '<div class="vgp-row"><label>颜色</label><input type="color" data-global="color" value="' + esc(g.color) + '">';
    h += '<label>缩放</label><input type="range" min="0.6" max="2" step="0.05" data-global="scale" value="' + g.scale + '"><span>' + g.scale.toFixed(2) + '</span></div>';
    h += '<div class="vgp-row"><label>透明度</label><input type="range" min="0.2" max="1" step="0.05" data-global="opacity" value="' + g.opacity + '"><span>' + g.opacity.toFixed(2) + '</span></div>';
    h += '<div class="vgp-row">';
    h += btn('toggleG', 'sendKeypress', g.sendKeypress, 'keypress');
    h += btn('toggleG', 'autoRepeat', g.autoRepeat, '按住连发');
    h += btn('toggleG', 'pierceIframe', g.pierceIframe !== false, 'iframe 穿透');
    h += '</div>';

    // 分组
    h += '<h4>分组与按键</h4>';
    for (var i = 0; i < CFG.groups.length; i++) {
      var grp = CFG.groups[i];
      h += '<div class="vgp-group" data-gid="' + grp.id + '">';
      h += '<div class="vgp-row"><input type="text" data-gname="' + grp.id + '" value="' + esc(grp.name) + '" style="flex:1;min-width:90px">';
      h += btn('gdel', grp.id, false, '删组', 'vgp-btn vgp-danger');
      h += '</div>';
      h += '<div class="vgp-row"><label>继承整体</label><input type="checkbox" data-ginherit="' + grp.id + '"' + (grp.inherit ? ' checked' : '') + '>';
      h += '<input type="color" data-gcolor="' + grp.id + '" value="' + esc(grp.theme.color || g.color) + '">';
      h += '<label>缩放</label><input type="range" min="0.6" max="2" step="0.05" data-gscale="' + grp.id + '" value="' + grp.theme.scale + '">';
      h += '<label>透明</label><input type="range" min="0.2" max="1" step="0.05" data-gopacity="' + grp.id + '" value="' + (grp.theme.opacity == null ? 0.85 : grp.theme.opacity) + '"></div>';
      h += '<div>';
      for (var j = 0; j < grp.keys.length; j++) {
        var k = grp.keys[j];
        h += '<span class="vgp-chip" data-kid="' + k.id + '"><b>' + esc(k.label) + '</b>'
          + '<span style="opacity:.6">' + esc(k.type === 'mouse' ? '鼠标' : (k.type === 'macro' ? '宏' : '键')) + '</span>'
          + '<span data-act="kdel" data-kid="' + k.id + '" style="color:#ff8a8a;cursor:pointer">✕</span></span>';
      }
      h += '</div>';
      h += '<div class="vgp-row" style="margin-top:6px"><select data-addsel="' + grp.id + '">' + keyOptionsHTML() + '</select>'
        + btn('addkey', grp.id, false, '加按键', 'vgp-btn vgp-primary') + '</div>';
      h += '</div>';
    }
    h += '<div class="vgp-row">' + btn('act', 'addgroup', false, '+ 新建分组', 'vgp-btn vgp-primary') + '</div>';

    // 选中单键设置
    var sel = selectedKeyId ? findKey(selectedKeyId) : null;
    if (sel) {
      h += '<h4>单键设置：' + esc(sel.k.label) + '</h4>';
      h += '<div class="vgp-row"><label>显示名</label><input type="text" data-klabel="' + sel.k.id + '" value="' + esc(sel.k.label) + '"></div>';
      h += '<div class="vgp-row"><label>图标</label><select data-kicon="' + sel.k.id + '">' + iconOptionsHTML(sel.k.icon) + '</select></div>';
      h += '<div class="vgp-row"><label>继承</label><input type="checkbox" data-kinherit="' + sel.k.id + '"' + (sel.k.inherit ? ' checked' : '') + '>'
        + '<input type="color" data-kcolor="' + sel.k.id + '" value="' + esc(sel.k.theme.color || (sel.g.theme.color || g.color)) + '">'
        + '<label>缩放</label><input type="range" min="0.6" max="2" step="0.05" data-kscale="' + sel.k.id + '" value="' + sel.k.theme.scale + '">'
        + '<label>透明</label><input type="range" min="0.2" max="1" step="0.05" data-kopacity="' + sel.k.id + '" value="' + (sel.k.theme.opacity == null ? 0.85 : sel.k.theme.opacity) + '"></div>';
      if (sel.k.type === 'macro') {
        h += '<div class="vgp-row"><textarea rows="5" data-kscript="' + sel.k.id + '" placeholder="keydown W&#10;wait 200&#10;keyup W&#10;click left">' + esc(sel.k.script) + '</textarea></div>';
      }
      h += '<div class="vgp-row">' + btn('act', 'testkey', false, '测试触发') + '</div>';
    }

    // 宏
    h += '<h4>自定义宏</h4>';
    h += '<div class="vgp-row"><select id="vgp_macro_group">' + CFG.groups.map(function (x) { return '<option value="' + x.id + '">' + esc(x.name) + '</option>'; }).join('') + '</select></div>';
    h += '<div class="vgp-row"><input type="text" id="vgp_macro_name" placeholder="宏名称，如 连跳"></div>';
    h += '<div class="vgp-row"><textarea id="vgp_macro_script" rows="4" placeholder="press W&#10;wait 150&#10;press W"></textarea></div>';
    h += '<div class="vgp-row">' + btn('act', 'addmacro', false, '添加宏按键', 'vgp-btn vgp-primary') + '</div>';
    h += '<div class="vgp-tips">语法：keydown/keyup/press + 键名；wait 毫秒；click/mdown/mup + left|right|middle；wheel ±120。</div>';

    // 自动识别
    h += '<h4>键位识别</h4>';
    h += '<div class="vgp-row">' + btn('act', 'preset7', false, '冰娃与火娃7 预设', 'vgp-btn vgp-primary')
      + btn('act', 'autoscan', false, '扫描页面说明')
      + btn('act', 'clearall', false, '清空全部', 'vgp-btn vgp-danger') + '</div>';
    h += '<div class="vgp-row"><textarea id="vgp_paste" rows="3" placeholder="粘贴操作说明，如：火娃：←→移动，↑跳跃"></textarea></div>';
    h += '<div class="vgp-row">' + btn('act', 'parsepaste', false, '解析粘贴内容') + '</div>';

    // 存档
    h += '<h4>存档（' + esc(Store.backend()) + ' / ' + esc(CFG.profile) + '）</h4>';
    h += '<div class="vgp-row">' + btn('act', 'save', false, '保存', 'vgp-btn vgp-primary')
      + btn('act', 'load', false, '读取')
      + btn('act', 'export', false, '导出 .json')
      + btn('act', 'copy', false, '复制 JSON') + '</div>';
    h += '<div class="vgp-row"><input type="file" id="vgp_file" accept=".json,application/json" style="flex:1">'
      + btn('act', 'importfile', false, '导入文件') + '</div>';
    h += '<div class="vgp-row"><textarea id="vgp_import" rows="3" placeholder="粘贴 JSON 配置"></textarea></div>';
    h += '<div class="vgp-row">' + btn('act', 'importpaste', false, '粘贴导入') + '</div>';

    // 同步
    h += '<h4>服务器同步</h4>';
    h += '<div class="vgp-row"><label>地址</label><input type="text" id="vgp_srv" placeholder="http://1.2.3.4:8787" value="' + esc(cfgSync.url || '') + '"></div>';
    h += '<div class="vgp-row"><label>密钥</label><input type="text" id="vgp_key" placeholder="同步密钥（支持中文）" value="' + esc(cfgSync.key || '') + '"></div>';
    h += '<div class="vgp-row"><label>存档ID</label><input type="text" id="vgp_sid" value="' + esc(cfgSync.id || CFG.profile) + '"></div>';
    h += '<div class="vgp-row">' + btn('act', 'ping', false, '测试连接')
      + btn('act', 'push', false, '上传', 'vgp-btn vgp-primary')
      + btn('act', 'pull', false, '下载') + '</div>';
    h += '<div class="vgp-tips">服务端代码见随附 sync-server.js（HTTP 拉取 / FTP 镜像 / MySQL 入库，含密钥校验）。</div>';
    return h;
  }

  function btn(act, val, on, text, cls) {
    return '<button class="' + (cls || 'vgp-btn') + (on ? ' vgp-on' : '') + '" data-act="' + act + '" data-val="' + esc(val) + '">' + esc(text) + '</button>';
  }

  var cfgSync = { url: '', key: '', id: '' };

  function bindPanel() {
    var p = panelEl;
    p.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-act]') : null;
      if (!t) return;
      var act = t.getAttribute('data-act');
      var val = t.getAttribute('data-val');
      e.preventDefault();
      handleAct(act, val, t);
    });
    p.addEventListener('input', function (e) {
      var el = e.target;
      var d;
      if ((d = el.getAttribute('data-global'))) {
        CFG.global[d] = (d === 'color') ? el.value : parseFloat(el.value);
        saveSoon(); renderKeys();
      } else if ((d = el.getAttribute('data-gname'))) {
        forEachGroup(d, function (g) { g.name = el.value; });
        saveSoon();
      } else if ((d = el.getAttribute('data-gcolor'))) {
        forEachGroup(d, function (g) { g.theme.color = el.value; }); saveSoon(); renderKeys();
      } else if ((d = el.getAttribute('data-gscale'))) {
        forEachGroup(d, function (g) { g.theme.scale = parseFloat(el.value); }); saveSoon(); renderKeys();
      } else if ((d = el.getAttribute('data-gopacity'))) {
        forEachGroup(d, function (g) { g.theme.opacity = parseFloat(el.value); }); saveSoon(); renderKeys();
      } else if ((d = el.getAttribute('data-klabel'))) {
        var f = findKey(d); if (f) f.k.label = el.value; saveSoon(); renderKeys();
      } else if ((d = el.getAttribute('data-kcolor'))) {
        var f2 = findKey(d); if (f2) f2.k.theme.color = el.value; saveSoon(); renderKeys();
      } else if ((d = el.getAttribute('data-kscale'))) {
        var f3 = findKey(d); if (f3) f3.k.theme.scale = parseFloat(el.value); saveSoon(); renderKeys();
      } else if ((d = el.getAttribute('data-kopacity'))) {
        var f4 = findKey(d); if (f4) f4.k.theme.opacity = parseFloat(el.value); saveSoon(); renderKeys();
      } else if ((d = el.getAttribute('data-kscript'))) {
        var f5 = findKey(d); if (f5) f5.k.script = el.value; saveSoon();
      }
    });
    p.addEventListener('change', function (e) {
      var el = e.target, d;
      if ((d = el.getAttribute('data-ginherit'))) {
        forEachGroup(d, function (g) { g.inherit = el.checked; }); saveSoon(); renderKeys();
      } else if ((d = el.getAttribute('data-kinherit'))) {
        var f = findKey(d); if (f) f.k.inherit = el.checked; saveSoon(); renderKeys();
      }
      else if ((d = el.getAttribute('data-kicon'))) {
        var f6 = findKey(d); if (f6) { f6.k.icon = el.value; saveSoon(); renderKeys(); renderPanel(); }
      }
    });
  }

  function forEachGroup(id, cb) {
    for (var i = 0; i < CFG.groups.length; i++) if (CFG.groups[i].id === id) { cb(CFG.groups[i]); return; }
  }
  function findGroup(id) {
    for (var i = 0; i < CFG.groups.length; i++) if (CFG.groups[i].id === id) return CFG.groups[i];
    return null;
  }

  function handleAct(act, val, node) {
    switch (act) {
      case 'close': panelEl.remove(); panelEl = null; return;
      case 'mode': CFG.mode = val; renderKeys(); break;
      case 'toggle': CFG[val] = !CFG[val]; if (val === 'visible') renderKeys(); break;
      case 'toggleG': CFG.global[val] = !CFG.global[val]; break;
      case 'relayout':
        CFG.groups.forEach(function (g) { g.keys.forEach(function (k) { k.x = null; k.y = null; }); });
        ensureLayout(); renderKeys(); break;
      case 'gdel': CFG.groups = CFG.groups.filter(function (g) { return g.id !== val; }); renderKeys(); break;
      case 'kdel': {
        CFG.groups.forEach(function (g) { g.keys = g.keys.filter(function (k) { return k.id !== val; }); });
        if (selectedKeyId === val) selectedKeyId = null; renderKeys(); break;
      }
      case 'addkey': {
        var g = findGroup(val); if (!g) return;
        var selEl = panelEl.querySelector('[data-addsel="' + val + '"]');
        var kid = selEl ? selEl.value : 'W';
        var type = MOUSE_DEFS[kid] ? 'mouse' : 'key';
        var nk = mkKey(type, kid);
        nk.x = clamp(40 + Math.random() * (W() - 140), 0, W() - 60);
        nk.y = clamp(H() / 2 + Math.random() * 120, 0, H() - 60);
        g.keys.push(nk); renderKeys(); break;
      }
      case 'addgroup': CFG.groups.push(mkGroup('新分组' + (CFG.groups.length + 1), 'keyboard', CFG.global.color)); renderKeys(); break;
      case 'addmacro': {
        var gid = valOf('vgp_macro_group');
        var gg = findGroup(gid) || (CFG.groups[0] || (CFG.groups.push(mkGroup('宏', 'macro', '#8e5bd8')), CFG.groups[0]));
        var nm = valOf('vgp_macro_name') || '宏';
        var sc = valOf('vgp_macro_script') || 'press W';
        var mk = mkKey('macro', 'macro', nm);
        mk.script = sc;
        mk.x = clamp(W() / 2 - 30, 0, W() - 60); mk.y = clamp(H() - 220, 0, H() - 60);
        gg.keys.push(mk); renderKeys(); break;
      }
      case 'testkey': if (selectedKeyId) { var f = findKey(selectedKeyId); if (f) triggerItem(f.k, 'press'); } break;
      case 'preset7': CFG.groups = presetBinghuo7(); ensureLayout(); renderKeys(); toast('已生成《冰娃与火娃7》预设'); break;
      case 'autoscan': {
        var txt = pageGuideText();
        var gs = parseGuideToGroups(txt);
        if (!gs.length) { toast('未识别到键位说明，可手动粘贴'); break; }
        CFG.groups = gs; ensureLayout(); renderKeys(); toast('识别到 ' + gs.length + ' 组键位'); break;
      }
      case 'parsepaste': {
        var gs2 = parseGuideToGroups(valOf('vgp_paste'));
        if (!gs2.length) { toast('未解析到键位'); break; }
        CFG.groups = gs2; ensureLayout(); renderKeys(); toast('解析到 ' + gs2.length + ' 组'); break;
      }
      case 'clearall': CFG.groups = []; renderKeys(); break;
      case 'save': save().then(function () { toast('已保存到 ' + Store.backend()); }); break;
      case 'load': load().then(function (c) { if (c) { CFG = normalizeConfig(c); ensureLayout(); renderKeys(); toast('已读取'); } else toast('无存档'); }); break;
      case 'export': exportFile(); break;
      case 'copy': copyJSON(); break;
      case 'importfile': importFile(); break;
      case 'importpaste': {
        try {
          var obj = JSON.parse(valOf('vgp_import'));
          CFG = normalizeConfig(obj); ensureLayout(); renderKeys(); save(); toast('导入成功');
        } catch (err) { toast('JSON 解析失败'); }
        break;
      }
      case 'ping': syncPing(); break;
      case 'push': syncPush(); break;
      case 'pull': syncPull(); break;
    }
    saveSoon();
    renderPanel();
  }

  function valOf(id) {
    var el = panelEl && panelEl.querySelector('#' + id);
    return el ? el.value : '';
  }

  function renderPanel() {
    if (!panelEl) return;
    var scroll = panelEl.scrollTop;
    panelEl.innerHTML = panelHTML();
    panelEl.scrollTop = scroll;
    // 同步输入框（同步区）
    var s = panelEl.querySelector('#vgp_srv'); if (s && cfgSync.url) s.value = cfgSync.url;
    var kk = panelEl.querySelector('#vgp_key'); if (kk && cfgSync.key) kk.value = cfgSync.key;
    var ii = panelEl.querySelector('#vgp_sid'); if (ii && cfgSync.id) ii.value = cfgSync.id;
  }

  /* =====================================================================
   * 11. 存取 / 导入导出
   * ===================================================================*/
  var saveTimer = null;
  function saveSoon() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { save(); }, 600);
  }
  function save() { return Store.set('cfg:' + CFG.profile, clone(stripRuntime(CFG))); }
  function load() { return Store.get('cfg:' + CFG.profile); }
  function stripRuntime(c) {
    var o = clone(c);
    o.groups.forEach(function (g) { g.keys.forEach(function (k) { delete k.__running; }); });
    return o;
  }

  function currentJSON() { return JSON.stringify({ app: 'vgpad', v: 1, profile: CFG.profile, savedAt: new Date().toISOString(), config: stripRuntime(CFG) }, null, 2); }

  function exportFile() {
    var text = currentJSON();
    var name = 'vgpad-' + CFG.profile.replace(/[^\w.-]+/g, '_') + '.json';
    try {
      if (typeof GM_download === 'function') {
        GM_download({ url: 'data:application/json;charset=utf-8,' + encodeURIComponent(text), name: name, saveAs: true });
        toast('已导出 ' + name); return;
      }
    } catch (e) {}
    try {
      var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
      toast('已导出 ' + name);
    } catch (e2) { toast('导出失败，请用复制 JSON'); }
  }

  function copyJSON() {
    var text = currentJSON();
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      ta.remove();
      toast(ok ? '已复制到剪贴板' : '复制失败，请手动选择');
    } catch (e) { toast('复制失败'); }
  }

  function importFile() {
    var inp = panelEl && panelEl.querySelector('#vgp_file');
    if (!inp || !inp.files || !inp.files[0]) { toast('请先选择文件'); return; }
    var fr = new FileReader();
    fr.onload = function () {
      try {
        var obj = JSON.parse(String(fr.result));
        var cfgObj = obj && obj.config ? obj.config : obj;
        CFG = normalizeConfig(cfgObj);
        if (obj && obj.profile) CFG.profile = obj.profile;
        ensureLayout(); renderKeys(); save(); toast('导入成功');
        renderPanel();
      } catch (e) { toast('文件解析失败'); }
    };
    fr.readAsText(inp.files[0], 'utf-8');
  }

  /* =====================================================================
   * 12. 同步（GM_xmlhttpRequest → fetch 降级）
   * ===================================================================*/
  function http(opts) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var finish = function (ok, obj) { if (done) return; done = true; ok ? resolve(obj) : reject(obj); };
      if (typeof GM_xmlhttpRequest === 'function') {
        try {
          GM_xmlhttpRequest({
            method: opts.method || 'GET',
            url: opts.url,
            headers: opts.headers || {},
            data: opts.body,
            timeout: 12000,
            onload: function (r) {
              var body = r.responseText;
              var json = null;
              try { json = JSON.parse(body); } catch (e) {}
              finish(r.status >= 200 && r.status < 300, { status: r.status, text: body, json: json });
            },
            onerror: function () { finish(false, { status: 0, text: 'network error' }); },
            ontimeout: function () { finish(false, { status: 0, text: 'timeout' }); }
          });
          return;
        } catch (e) {}
      }
      var init = { method: opts.method || 'GET', headers: opts.headers || {} };
      if (opts.body) init.body = opts.body;
      var to = setTimeout(function () { finish(false, { status: 0, text: 'timeout' }); }, 12000);
      fetch(opts.url, init).then(function (r) {
        return r.text().then(function (t) {
          clearTimeout(to);
          var j = null; try { j = JSON.parse(t); } catch (e) {}
          finish(r.ok, { status: r.status, text: t, json: j });
        });
      }).catch(function (e) { clearTimeout(to); finish(false, { status: 0, text: String(e) }); });
    });
  }

  function readSyncForm() {
    cfgSync.url = (valOf('vgp_srv') || cfgSync.url || '').replace(/\/+$/, '');
    cfgSync.key = valOf('vgp_key') || cfgSync.key || '';
    cfgSync.id = valOf('vgp_sid') || cfgSync.id || CFG.profile;
    return cfgSync;
  }

  // 中文密钥编码处理：统一 NFC + encodeURIComponent，服务端会做同规格归一化
  function normalizeKeyInput(s) {
    try { return String(s == null ? '' : s).normalize('NFC').replace(/^[﻿]+/, '').trim(); }
    catch (e) { return String(s == null ? '' : s).trim(); }
  }

  function syncPing() {
    var c = readSyncForm();
    if (!c.url) { toast('请填写服务器地址'); return; }
    http({ url: c.url + '/api/ping?key=' + encodeURIComponent(normalizeKeyInput(c.key)) })
      .then(function (r) { toast('连接成功：' + (r.json && r.json.ok ? 'ok' : r.status)); })
      .catch(function (e) { toast('连接失败：' + (e && e.text || 'error')); });
  }

  function syncPush() {
    var c = readSyncForm();
    if (!c.url) { toast('请填写服务器地址'); return; }
    var body = JSON.stringify({ id: c.id, key: normalizeKeyInput(c.key), data: stripRuntime(CFG), updatedAt: Date.now() });
    http({
      method: 'POST', url: c.url + '/api/config',
      headers: { 'Content-Type': 'application/json;charset=utf-8', 'X-VGPad-Key': encodeURIComponent(normalizeKeyInput(c.key)) },
      body: body
    }).then(function (r) { toast('上传成功'); })
      .catch(function (e) { toast('上传失败：' + ((e && e.json && e.json.error) || (e && e.text) || 'error')); });
  }

  function syncPull() {
    var c = readSyncForm();
    if (!c.url) { toast('请填写服务器地址'); return; }
    http({
      url: c.url + '/api/config?id=' + encodeURIComponent(c.id) + '&key=' + encodeURIComponent(normalizeKeyInput(c.key)),
      headers: { 'X-VGPad-Key': encodeURIComponent(normalizeKeyInput(c.key)) }
    }).then(function (r) {
      var j = r.json;
      var data = j && (j.data || j.config || j);
      if (!data || (!data.groups && !data.config)) { toast('服务器无此存档'); return; }
      var cfgObj = data.config || data;
      CFG = normalizeConfig(cfgObj);
      ensureLayout(); renderKeys(); save(); renderPanel();
      toast('下载并应用成功');
    }).catch(function (e) { toast('下载失败：' + ((e && e.json && e.json.error) || (e && e.text) || 'error')); });
  }

  /* =====================================================================
   * 13. 启动
   * ===================================================================*/
  function bootBridge() {
    installBridge();
    log('bridge mode in frame:', location.href.slice(0, 80));
  }

  function bootTop() {
    installBridge(); // 顶层也接收（例如被其他页面嵌入时）
    CFG = defaultConfig();
    CFG.groups = presetBinghuo7();
    load().then(function (c) {
      if (c && c.groups && c.groups.length) {
        CFG = normalizeConfig(c);
        log('已载入存档', CFG.profile, Store.backend());
      } else {
        log('无存档，使用默认《冰娃与火娃7》预设');
      }
      ensureLayout();
      buildUI();
      bindLayer();
      if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('打开虚拟按键面板', function () { if (!panelEl) togglePanel(); });
        GM_registerMenuCommand('显示/隐藏虚拟按键', function () { CFG.visible = !CFG.visible; renderKeys(); saveSoon(); });
        GM_registerMenuCommand('生成《冰娃与火娃7》预设', function () { CFG.groups = presetBinghuo7(); ensureLayout(); renderKeys(); save(); });
      }
    }).catch(function (e) {
      log('load fail', e);
      ensureLayout(); buildUI(); bindLayer();
    });
  }

  // 从同步区读取历史服务端配置（localStorage 兜底）
  try {
    var sc = localStorage.getItem('vgpad:sync');
    if (sc) cfgSync = JSON.parse(sc);
  } catch (e) {}
  var syncSaveTimer = null;
  var _readSync = readSyncForm;
  readSyncForm = function () {
    var c = _readSync();
    if (syncSaveTimer) clearTimeout(syncSaveTimer);
    syncSaveTimer = setTimeout(function () { try { localStorage.setItem('vgpad:sync', JSON.stringify(cfgSync)); } catch (e) {} }, 500);
    return c;
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { isTop ? bootTop() : bootBridge(); });
  } else {
    isTop ? bootTop() : bootBridge();
  }
})();
