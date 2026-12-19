'use strict';
/* Headless checks for On The Floor (index.html) — node vm + DOM/canvas stubs.
   Run: node test-headless.js
   Covers: clean load + 600 frames, pause (freezes elapsed + patience,
   resumes via key/button/API), and the feedback layer firing on the
   floor's real events: order-up, pickup, wrong table, delivery, pay,
   bus, near-miss warning, walk-out. Plus the high-DPI backing store. */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const m = html.match(/<script>\n([\s\S]*?)<\/script>/);
if (!m) { console.error('FAIL: game script not found in index.html'); process.exit(1); }
const SRC = m[1];

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('  ok  ' + name); }
  else { failed++; console.log('  FAIL ' + name); }
}

function makeCtx() {
  return {
    fillStyle: '', strokeStyle: '', font: '', textAlign: '', textBaseline: '',
    globalAlpha: 1, shadowColor: '', shadowBlur: 0, lineWidth: 1,
    clearRect() {}, fillRect() {}, beginPath() {}, closePath() {},
    moveTo() {}, lineTo() {}, arcTo() {}, arc() {}, fill() {}, stroke() {},
    fillText() {}, save() {}, restore() {}, translate() {}, scale() {},
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; }
  };
}
function makeEl() {
  return {
    style: {}, children: [], textContent: '', id: '',
    setAttribute() {}, getAttribute() { return null; },
    addEventListener() {}, appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { return c; }
  };
}

function loadGame(dpr) {
  const canvas = makeEl();
  canvas.width = 960; canvas.height = 540;
  canvas.getContext = () => makeCtx();
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 960, height: 540 });
  const canvasListeners = {};
  canvas.addEventListener = (type, fn) => { (canvasListeners[type] = canvasListeners[type] || []).push(fn); };
  const wrap = makeEl();
  const listeners = { window: {}, document: {} };
  const store = {};
  const rafQueue = [];
  const sandbox = {
    console, setInterval, clearInterval, setTimeout, clearTimeout,
    module: { exports: {} },
    navigator: {},
    devicePixelRatio: dpr || 1,
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    },
    document: {
      hidden: false,
      getElementById: id => (id === 'game' ? canvas : (id === 'wrap' ? wrap : null)),
      createElement: () => makeEl(),
      addEventListener: (type, fn) => { (listeners.document[type] = listeners.document[type] || []).push(fn); },
      body: makeEl()
    },
    requestAnimationFrame: cb => { rafQueue.push(cb); return rafQueue.length; }
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = (type, fn) => { (listeners.window[type] = listeners.window[type] || []).push(fn); };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);

  let ts = 0;
  function pumpFrames(n) {
    for (let i = 0; i < n; i++) {
      ts += 16.7;
      const cb = rafQueue.shift();
      if (!cb) throw new Error('no requestAnimationFrame callback queued');
      cb(ts);
    }
  }
  function key(code) {
    const ev = { code, target: null, preventDefault() {} };
    (listeners.window.keydown || []).slice().forEach(fn => fn(ev));
  }
  function tap(x, y) {
    const ev = { clientX: x, clientY: y, preventDefault() {} };
    (canvasListeners.pointerdown || []).slice().forEach(fn => fn(ev));
  }
  return { G: sandbox.module.exports, canvas, pumpFrames, key, tap };
}

/* ================= load + menu frames ================= */
console.log('load & menu');
const game = loadGame(1);
const G = game.G;
check('exports the test hooks', !!G && typeof G.startGame === 'function' && typeof G.togglePause === 'function');
check('starts in menu state', G.state().state === 'menu');
game.pumpFrames(600);
check('600 menu frames run clean', true);

/* ================= start + pause ================= */
console.log('pause');
game.key('Space');
check('Space starts the shift', G.state().state === 'playing');
game.pumpFrames(90);
check('clock runs while playing', G.state().elapsed > 1);
game.key('KeyP');
check('P pauses', G.state().paused === true);
const frozenElapsed = G.state().elapsed;
const frozenPatience = G.state().tables.reduce((s, t) => s + t.patience, 0);
game.pumpFrames(180);
check('elapsed frozen while paused', G.state().elapsed === frozenElapsed);
check('patience frozen while paused', G.state().tables.reduce((s, t) => s + t.patience, 0) === frozenPatience);
game.key('Escape');
check('Esc resumes', G.state().paused === false);
game.pumpFrames(30);
check('clock runs again after resume', G.state().elapsed > frozenElapsed);
// canvas pause button (top-right under the hearts) and overlay resume button
game.tap(923, 55);
check('canvas ⏸ button pauses', G.state().paused === true);
game.pumpFrames(5); // let the pause overlay draw (sets the resume rect)
game.tap(480, 315);
check('overlay RESUME button resumes', G.state().paused === false);
// auto-pause API used by blur/visibility handlers
G.setPaused(true);
check('setPaused(true) pauses', G.state().paused === true);
G.setPaused(false);
check('setPaused(false) resumes', G.state().paused === false);

/* ================= feedback on real events ================= */
console.log('feedback');
function drive(until, cap) {
  let n = 0;
  while (!until() && n < (cap || 500)) { G.update(0.1); n++; }
  return until();
}
// main-flow table: the auto-seater may already have seated one — reuse it,
// otherwise seat the first empty table by hand
let ti = G.state().tables.findIndex(t => t.state === 'ordering' || t.state === 'waiting');
if (ti < 0) {
  ti = G.state().tables.findIndex(t => t.state === 'empty');
  check('a table seats on request', ti >= 0 && G.seatAt(ti) === true);
} else {
  check('the floor auto-seated a table', true);
}
const wi = (ti + 1) % 5; // some other table — always the wrong one for ti's dish
check('the table orders and its dish lands on the pass', drive(() => {
  const s = G.state();
  return s.tables[ti].state === 'waiting' && s.pass.some(d => d.tableId === ti);
}));
check('order-up fired a burst', G.state().fxBursts > 0 && G.state().particles > 0);

let s = G.state();
const idx = s.pass.findIndex(d => d.tableId === ti);
const pBefore = s.particles, fxBefore = s.fxBursts;
check('pickUp takes the dish', G.pickUp(idx) === true && !!G.state().hand);
check('pickup burst fired', G.state().fxBursts > fxBefore && G.state().particles >= pBefore + 6);

const fxWrong = G.state().fxBursts;
G.tapTable(wi); // carrying ti's dish — any other table is the wrong table
s = G.state();
check('wrong table: burst + shake + red flash', s.fxBursts > fxWrong && s.shake > 0 && s.flash > 0.05);
for (let i = 0; i < 40; i++) G.update(0.05);
s = G.state();
check('shake and flash decay back to rest', s.shake === 0 && s.flash < 0.01);

const fxDeliver = G.state().fxBursts;
G.tapTable(ti);
s = G.state();
check('delivery lands the dish', !s.hand && s.dishes >= 1);
check('delivery burst + ring fired', s.fxBursts > fxDeliver && s.rings >= 1);

// pay: walk the table to the till
const t0 = G.state().tables[ti];
t0.state = 'eating'; t0.eatT = 0.01;
const earnBefore = G.state().earnings, fxPay = G.state().fxBursts;
G.update(0.05);
s = G.state();
check('pay adds earnings and serves the table', s.earnings > earnBefore && s.tablesServed >= 1);
check('pay coin burst + gold flash fired', s.fxBursts > fxPay && s.flash > 0.03);
check('table left dirty after paying', s.tables[ti].state === 'dirty');

const fxBus = G.state().fxBursts;
G.tapTable(ti);
s = G.state();
check('bus clears the table', s.tables[ti].state === 'empty');
check('bus dust burst fired', s.fxBursts > fxBus);

// near-miss warning: reseat the same table, run it down to its last quarter
check('the table reseats', G.seatAt(ti) === true);
check('the table reaches waiting again', drive(() => G.state().tables[ti].state === 'waiting'));
const t1 = G.state().tables[ti];
t1.patience = t1.maxPatience * 0.2;
const fxWarn = G.state().fxBursts;
G.update(0.05);
s = G.state();
check('near-miss warning fired (flag + ring + burst)', s.tables[ti].warned === true && s.rings >= 1 && s.fxBursts > fxWarn);

// walk-out: the same table's patience runs out
const heartsBefore = G.state().hearts;
G.state().tables[ti].patience = 0.01;
G.update(0.05);
s = G.state();
check('walk-out costs a heart', s.hearts === heartsBefore - 1);
check('walk-out shake + red flash fired', s.shake > 5 && s.flash > 0.1);

/* ================= long clean run ================= */
console.log('endurance');
game.pumpFrames(600);
check('600 more frames run clean (state: ' + G.state().state + ')', true);

/* ================= high-DPI ================= */
console.log('high-DPI');
const hd = loadGame(2);
check('DPR 2 doubles the backing store', hd.canvas.width === 1920 && hd.canvas.height === 1080);
hd.key('Space');
hd.pumpFrames(120);
check('high-DPI build plays clean', hd.G.state().state === 'playing');

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
