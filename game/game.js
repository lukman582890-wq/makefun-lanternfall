'use strict';
/* LANTERNFALL — The Shifting Labyrinth.
   A procedural maze game in one file: seeded labyrinth generation, lantern
   fog, sun-shard hunting, BFS-pathfinding sentinels, procedural audio.
   Zero dependencies, zero network, zero assets — open index.html and play. */

// ------------------------------------------------------------------ setup --
const canvas = document.getElementById('game-canvas');
const ctx = canvas.getContext('2d');
const W = canvas.width, H = canvas.height;
const $ = (id) => document.getElementById(id);
const els = {
  level: $('hud-level'), shards: $('hud-shards'), lives: $('hud-lives'),
  time: $('hud-time'), score: $('hud-score'), hint: $('btn-hint'),
  sound: $('btn-sound'), pause: $('btn-pause'), overlay: $('overlay'),
  ovTitle: $('ov-title'), ovText: $('ov-text'), ovStats: $('ov-stats'),
  ovSeed: $('ov-seed'), ovHow: $('ov-how'), start: $('btn-start'),
  how: $('btn-how'), toast: $('toast'), best: $('foot-best'),
};
const SHOT = new URLSearchParams(location.search).get('shot');
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const dist2 = (ax, ay, bx, by) => (ax - bx) * (ax - bx) + (ay - by) * (ay - by);

// Seeded RNG (mulberry32): the same seed always rebuilds the same labyrinth,
// which is what makes R-restarts, shared seeds and screenshots reproducible.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------- maze model --
// Each cell stores its standing walls as a bitmask: N=1, E=2, S=4, W=8.
const DIRS = [
  { dx: 0, dy: -1, bit: 1, opp: 4 },
  { dx: 1, dy: 0, bit: 2, opp: 8 },
  { dx: 0, dy: 1, bit: 4, opp: 1 },
  { dx: -1, dy: 0, bit: 8, opp: 2 },
];

function generateMaze(cols, rows, rng) {
  const walls = new Uint8Array(cols * rows).fill(15);
  const seen = new Uint8Array(cols * rows);
  const stack = [0];
  seen[0] = 1;
  while (stack.length) {
    const cur = stack[stack.length - 1];
    const cx = cur % cols, cy = (cur / cols) | 0;
    const options = [];
    for (const d of DIRS) {
      const nx = cx + d.dx, ny = cy + d.dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      if (!seen[ny * cols + nx]) options.push({ d, n: ny * cols + nx });
    }
    if (!options.length) { stack.pop(); continue; }
    const pick = options[(rng() * options.length) | 0];
    walls[cur] &= ~pick.d.bit;
    walls[pick.n] &= ~pick.d.opp;
    seen[pick.n] = 1;
    stack.push(pick.n);
  }
  // Braid the maze: knock through some extra walls so corridors loop.
  // Pure tree mazes have exactly one route and punish every wrong turn;
  // loops are what let you actually shake a sentinel off your tail.
  const knock = Math.floor(cols * rows * 0.09);
  for (let i = 0; i < knock; i++) {
    const cx = 1 + ((rng() * (cols - 2)) | 0);
    const cy = 1 + ((rng() * (rows - 2)) | 0);
    const d = DIRS[(rng() * 4) | 0];
    const cur = cy * cols + cx, nxt = (cy + d.dy) * cols + cx + d.dx;
    walls[cur] &= ~d.bit;
    walls[nxt] &= ~d.opp;
  }
  return walls;
}

// Breadth-first distances + parent links from one cell. Used for shard and
// exit placement, sentinel hunting, and the player's hint path.
function bfs(maze, cols, rows, from) {
  const dist = new Int32Array(cols * rows).fill(-1);
  const prev = new Int32Array(cols * rows).fill(-1);
  const queue = [from];
  dist[from] = 0;
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const cx = cur % cols, cy = (cur / cols) | 0;
    for (const d of DIRS) {
      if (maze[cur] & d.bit) continue;
      const nx = cx + d.dx, ny = cy + d.dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const n = ny * cols + nx;
      if (dist[n] !== -1) continue;
      dist[n] = dist[cur] + 1;
      prev[n] = cur;
      queue.push(n);
    }
  }
  return { dist, prev };
}

function pathTo(prev, target) {
  const path = [];
  for (let c = target; c !== -1; c = prev[c]) path.push(c);
  return path.reverse();
}

// ------------------------------------------------------------------ audio --
// Everything is synthesized: shard chimes, sentinel growls, portal hum.
const AudioBox = {
  ctx: null, muted: false, master: null,
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(this.ctx.destination);
    this.ambient();
  },
  tone(freq, dur, type, vol, slideTo, delay) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + (delay || 0);
    const osc = this.ctx.createOscillator(), g = this.ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(vol || 0.16, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g); g.connect(this.master);
    osc.start(t); osc.stop(t + dur + 0.02);
  },
  ambient() {
    // A low two-note drone with a slow swell — the labyrinth breathing.
    const g = this.ctx.createGain(); g.gain.value = 0.028; g.connect(this.master);
    for (const f of [55, 82.4]) {
      const o = this.ctx.createOscillator();
      o.type = 'triangle'; o.frequency.value = f; o.connect(g); o.start();
    }
    const lfo = this.ctx.createOscillator(), lg = this.ctx.createGain();
    lfo.frequency.value = 0.07; lg.gain.value = 0.014;
    lfo.connect(lg); lg.connect(g.gain); lfo.start();
  },
  shard(n) { this.tone(660 + n * 90, 0.35, 'sine', 0.18); this.tone(1320 + n * 180, 0.3, 'sine', 0.07); },
  unlock() { [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.5, 'triangle', 0.16, null, i * 0.09)); },
  caught() { this.tone(220, 0.5, 'sawtooth', 0.16, 55); this.tone(110, 0.6, 'square', 0.08, 40); },
  growl() { this.tone(98, 0.45, 'sawtooth', 0.07, 73); },
  step() { this.tone(190 + Math.random() * 40, 0.05, 'triangle', 0.02); },
  clear() { [392, 523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.7, 'triangle', 0.15, null, i * 0.11)); },
  over() { [330, 262, 196, 131].forEach((f, i) => this.tone(f, 0.8, 'triangle', 0.15, null, i * 0.18)); },
  tick() { this.tone(1200, 0.06, 'square', 0.05); },
};

// -------------------------------------------------------------- game state --
const game = {
  state: 'menu',           // menu | playing | paused | clear | over
  level: 1, score: 0, lives: 3, hints: 3,
  seed: (Math.random() * 1e9) | 0,
  cols: 0, rows: 0, cell: 32, ox: 0, oy: 0, maze: null,
  player: null, shards: [], exit: null, sentinels: [],
  timeLeft: 0, elapsed: 0, hintUntil: 0, hintPath: [],
  particles: [], floaters: [], shake: 0, flash: 0,
  best: +(localStorage.getItem('lanternfall-best') || 0),
  staticLayer: document.createElement('canvas'),
  fogLayer: document.createElement('canvas'),
};
game.fogLayer.width = W; game.fogLayer.height = H;

const cellCenter = (i) => ({
  x: game.ox + (i % game.cols + 0.5) * game.cell,
  y: game.oy + (((i / game.cols) | 0) + 0.5) * game.cell,
});
const cellAt = (x, y) => {
  const cx = clamp(((x - game.ox) / game.cell) | 0, 0, game.cols - 1);
  const cy = clamp(((y - game.oy) / game.cell) | 0, 0, game.rows - 1);
  return cy * game.cols + cx;
};

function levelConfig(level) {
  const cols = Math.min(13 + level * 2, 31);
  const rows = Math.max(9, Math.round(cols * 0.66) | 1);
  return {
    cols, rows,
    shards: Math.min(2 + level, 7),
    sentinels: Math.min(1 + ((level / 2) | 0), 5),
    seconds: 75 + level * 15,
    lantern: Math.max(4.4 - level * 0.22, 2.9),   // light radius, in cells
    sentinelSpeed: 2.45 + level * 0.16,           // cells per second
  };
}

function buildLevel(level) {
  const cfg = levelConfig(level);
  game.cols = cfg.cols; game.rows = cfg.rows;
  game.cell = Math.floor(Math.min((W - 24) / cfg.cols, (H - 24) / cfg.rows));
  game.ox = (W - game.cell * cfg.cols) / 2;
  game.oy = (H - game.cell * cfg.rows) / 2;
  const rng = mulberry32(game.seed + level * 7919);
  game.maze = generateMaze(cfg.cols, cfg.rows, rng);
  game.cfg = cfg;
  game.timeLeft = cfg.seconds;
  game.elapsed = 0;
  game.hintPath = []; game.hintUntil = 0;
  game.particles = []; game.floaters = [];

  const start = 0;
  const { dist } = bfs(game.maze, cfg.cols, cfg.rows, start);
  // Exit: one of the farthest cells from the entrance.
  let far = [];
  let maxD = 0;
  for (let i = 0; i < dist.length; i++) if (dist[i] > maxD) maxD = dist[i];
  for (let i = 0; i < dist.length; i++) if (dist[i] >= maxD - 2) far.push(i);
  const exitCell = far[(rng() * far.length) | 0];
  game.exit = { cell: exitCell, ...cellCenter(exitCell), open: false };

  // Shards: far from the start and spread away from each other, so a level
  // is a tour of the whole labyrinth, never a single corridor sweep.
  const chosen = [];
  const candidates = [];
  for (let i = 0; i < dist.length; i++) {
    if (dist[i] > maxD * 0.35 && i !== exitCell) candidates.push(i);
  }
  for (let s = 0; s < cfg.shards && candidates.length; s++) {
    let bestI = -1, bestScore = -1;
    for (const c of candidates) {
      if (chosen.includes(c)) continue;
      let spread = dist[c];
      for (const o of chosen) {
        const dx = (c % cfg.cols) - (o % cfg.cols);
        const dy = ((c / cfg.cols) | 0) - ((o / cfg.cols) | 0);
        spread = Math.min(spread, Math.hypot(dx, dy) * 2.2);
      }
      const score = spread + rng() * 3;
      if (score > bestScore) { bestScore = score; bestI = c; }
    }
    if (bestI >= 0) chosen.push(bestI);
  }
  game.shards = chosen.map((c, i) => ({ cell: c, ...cellCenter(c), got: false, phase: i * 1.7 }));

  const sc = cellCenter(start);
  game.player = {
    x: sc.x, y: sc.y, r: game.cell * 0.30, face: 1, bob: 0,
    stamina: 1, invuln: 0, stepTimer: 0, moving: false,
  };

  // Sentinels spawn deep in the maze, away from the entrance.
  game.sentinels = [];
  const deep = candidates.filter((c) => dist[c] > maxD * 0.55);
  for (let i = 0; i < cfg.sentinels; i++) {
    const c = deep.length ? deep[(rng() * deep.length) | 0] : exitCell;
    const p = cellCenter(c);
    game.sentinels.push({
      x: p.x, y: p.y, r: game.cell * 0.32, path: [], pathI: 0,
      mode: 'patrol', loseTimer: 0, repath: rng() * 0.5, phase: rng() * 6.28,
      speed: cfg.sentinelSpeed * (0.92 + rng() * 0.16),
    });
  }
  renderStaticLayer(rng);
  updateHud();
}

// Pre-render floor + walls once per level; per-frame work stays cheap even
// on the biggest maze.
function renderStaticLayer(rng) {
  const c = game.staticLayer;
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(W / 2, H / 2, 80, W / 2, H / 2, W * 0.72);
  grad.addColorStop(0, '#232a52'); grad.addColorStop(1, '#11152f');
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  const { cols, rows, cell, ox, oy, maze } = game;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const px = ox + x * cell, py = oy + y * cell;
    g.fillStyle = (x + y) % 2 ? 'rgba(255,235,190,0.045)' : 'rgba(0,0,0,0.10)';
    g.fillRect(px, py, cell, cell);
    if (rng() < 0.10) {  // worn flagstone speckle
      g.fillStyle = 'rgba(190,200,255,0.10)';
      g.beginPath();
      g.arc(px + cell * (0.25 + rng() * 0.5), py + cell * (0.25 + rng() * 0.5), 1.6, 0, 6.29);
      g.fill();
    }
  }
  // Entrance marker.
  const sc = cellCenter(0);
  g.strokeStyle = 'rgba(142,242,226,0.55)'; g.lineWidth = 2;
  g.beginPath(); g.arc(sc.x, sc.y, cell * 0.34, 0, 6.29); g.stroke();
  // Walls: a dark body pass, then a lit top edge, so corridors read as
  // raised stone rather than lines on paper.
  const t = Math.max(5, cell * 0.20);
  const drawWalls = (style, width, dy) => {
    g.strokeStyle = style; g.lineWidth = width; g.lineCap = 'round';
    g.beginPath();
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const m = maze[y * cols + x];
      const px = ox + x * cell, py = oy + y * cell;
      if (m & 1) { g.moveTo(px, py + dy); g.lineTo(px + cell, py + dy); }
      if (m & 8) { g.moveTo(px, py + dy); g.lineTo(px, py + cell + dy); }
      if (y === rows - 1 && (m & 4)) { g.moveTo(px, py + cell + dy); g.lineTo(px + cell, py + cell + dy); }
      if (x === cols - 1 && (m & 2)) { g.moveTo(px + cell, py + dy); g.lineTo(px + cell, py + cell + dy); }
    }
    g.stroke();
  };
  drawWalls('rgba(0,0,0,0.45)', t + 4, 3);
  drawWalls('#4d548f', t, 0);
  drawWalls('#7880bd', Math.max(2, t * 0.38), -t * 0.24);
}

// ------------------------------------------------------------------ input --
const keys = {};
let touchDir = null;
addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  keys[k] = true;
  AudioBox.init();
  if (k === 'p' || k === 'escape') togglePause();
  if (k === 'm') toggleSound();
  if (k === 'h') useHint();
  if (k === 'r' && (game.state === 'playing' || game.state === 'paused')) restartMaze();
  if (k === 'enter' && game.state !== 'playing') els.start.click();
});
addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });

function inputVector() {
  let x = 0, y = 0;
  if (keys['a'] || keys['arrowleft']) x -= 1;
  if (keys['d'] || keys['arrowright']) x += 1;
  if (keys['w'] || keys['arrowup']) y -= 1;
  if (keys['s'] || keys['arrowdown']) y += 1;
  if (touchDir) { x = touchDir.x; y = touchDir.y; }
  const len = Math.hypot(x, y);
  return len ? { x: x / len, y: y / len } : { x: 0, y: 0 };
}
document.querySelectorAll('#dpad button').forEach((b) => {
  const dirs = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
  const on = (e) => { e.preventDefault(); AudioBox.init(); touchDir = dirs[b.dataset.dir]; };
  const off = () => { touchDir = null; };
  b.addEventListener('pointerdown', on);
  b.addEventListener('pointerup', off);
  b.addEventListener('pointerleave', off);
});
let swipeStart = null;
canvas.addEventListener('pointerdown', (e) => { AudioBox.init(); swipeStart = { x: e.clientX, y: e.clientY }; });
canvas.addEventListener('pointermove', (e) => {
  if (!swipeStart) return;
  const dx = e.clientX - swipeStart.x, dy = e.clientY - swipeStart.y;
  if (Math.hypot(dx, dy) < 18) return;
  touchDir = Math.abs(dx) > Math.abs(dy) ? { x: Math.sign(dx), y: 0 } : { x: 0, y: Math.sign(dy) };
});
canvas.addEventListener('pointerup', () => { swipeStart = null; touchDir = null; });

// ---------------------------------------------------------------- physics --
// Circle vs the wall segments of the cells around a point. Walls are thick
// strokes in the render, so collision uses the same half-thickness.
function collides(x, y, r) {
  const { cols, rows, cell, ox, oy, maze } = game;
  const half = Math.max(5, cell * 0.20) / 2;
  const cx = clamp(((x - ox) / cell) | 0, 0, cols - 1);
  const cy = clamp(((y - oy) / cell) | 0, 0, rows - 1);
  for (let yy = Math.max(0, cy - 1); yy <= Math.min(rows - 1, cy + 1); yy++) {
    for (let xx = Math.max(0, cx - 1); xx <= Math.min(cols - 1, cx + 1); xx++) {
      const m = maze[yy * cols + xx];
      const px = ox + xx * cell, py = oy + yy * cell;
      const segs = [];
      if (m & 1) segs.push([px, py, px + cell, py]);
      if (m & 4) segs.push([px, py + cell, px + cell, py + cell]);
      if (m & 8) segs.push([px, py, px, py + cell]);
      if (m & 2) segs.push([px + cell, py, px + cell, py + cell]);
      for (const [x1, y1, x2, y2] of segs) {
        const t = clamp(((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / (cell * cell), 0, 1);
        const qx = x1 + (x2 - x1) * t, qy = y1 + (y2 - y1) * t;
        if (dist2(x, y, qx, qy) < (r + half) * (r + half)) return true;
      }
    }
  }
  return x - r < ox || y - r < oy || x + r > ox + cols * cell || y + r > oy + rows * cell;
}

function moveActor(a, vx, vy, dt) {
  const nx = a.x + vx * dt;
  if (!collides(nx, a.y, a.r)) a.x = nx;
  const ny = a.y + vy * dt;
  if (!collides(a.x, ny, a.r)) a.y = ny;
}

// Line of sight down a shared row/column: a sentinel sees your lantern
// only if no wall stands between you. This is the stealth rule of the game.
function seesPlayer(s) {
  const pc = cellAt(game.player.x, game.player.y);
  const sc = cellAt(s.x, s.y);
  const px = pc % game.cols, py = (pc / game.cols) | 0;
  const sx = sc % game.cols, sy = (sc / game.cols) | 0;
  const cellDist = Math.hypot(px - sx, py - sy);
  if (cellDist < 1.7) return true;
  if (cellDist > 6.5) return false;
  if (px !== sx && py !== sy) return false;
  let x = sx, y = sy;
  while (x !== px || y !== py) {
    const d = DIRS.find((dd) => dd.dx === Math.sign(px - x) && dd.dy === Math.sign(py - y));
    if (game.maze[y * game.cols + x] & d.bit) return false;
    x += d.dx; y += d.dy;
  }
  return true;
}

function sentinelPath(s, targetCell) {
  const { prev } = bfs(game.maze, game.cols, game.rows, cellAt(s.x, s.y));
  s.path = pathTo(prev, targetCell).slice(1);
  s.pathI = 0;
}

function burst(x, y, color, n, speed) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * 6.283, v = (0.3 + Math.random() * 0.7) * (speed || 130);
    game.particles.push({
      x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 30,
      life: 0.5 + Math.random() * 0.6, t: 0, color, r: 1.5 + Math.random() * 2.6,
    });
  }
}
function floater(x, y, text, color) {
  game.floaters.push({ x, y, text, color: color || '#ffe9b8', t: 0 });
}
let toastTimer = 0;
function toast(text) {
  els.toast.textContent = text;
  els.toast.classList.remove('gone');
  els.toast.style.opacity = '1';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.style.opacity = '0'; }, 1700);
}

function update(dt) {
  const p = game.player;
  game.elapsed += dt;
  game.timeLeft -= dt;
  if (game.timeLeft <= 10.05 && game.timeLeft + dt > 10.05) AudioBox.tick();
  if (game.timeLeft <= 0) return loseLife('THE CLOCK DIED');
  p.invuln = Math.max(0, p.invuln - dt);
  game.shake = Math.max(0, game.shake - dt * 26);
  game.flash = Math.max(0, game.flash - dt * 2.4);

  // Player movement, with a stamina-fed sprint.
  const v = inputVector();
  const wantSprint = (keys['shift'] || keys[' ']) && p.stamina > 0.02;
  const sprinting = wantSprint && (v.x || v.y);
  p.stamina = clamp(p.stamina + (sprinting ? -dt * 0.42 : dt * 0.30), 0, 1);
  const speed = game.cell * (sprinting ? 6.3 : 4.25);
  p.moving = !!(v.x || v.y);
  if (p.moving) {
    moveActor(p, v.x * speed, v.y * speed, dt);
    if (v.x) p.face = Math.sign(v.x);
    p.bob += dt * (sprinting ? 15 : 10);
    p.stepTimer -= dt;
    if (p.stepTimer <= 0) { AudioBox.step(); p.stepTimer = sprinting ? 0.24 : 0.34; }
    if (Math.random() < dt * 22) {
      game.particles.push({ x: p.x, y: p.y + p.r * 0.8, vx: -v.x * 24, vy: 12,
        life: 0.45, t: 0, color: 'rgba(255,205,120,0.8)', r: 1.8 });
    }
  }

  // Shards and the portal.
  for (const sh of game.shards) {
    if (sh.got) continue;
    if (dist2(p.x, p.y, sh.x, sh.y) < (p.r + game.cell * 0.30) ** 2) {
      sh.got = true;
      const got = game.shards.filter((s) => s.got).length;
      game.score += 100;
      burst(sh.x, sh.y, '#8ef2e2', 26, 150);
      floater(sh.x, sh.y - 14, '+100');
      AudioBox.shard(got);
      if (got === game.shards.length) {
        game.exit.open = true;
        toast('✦ THE PORTAL WAKES ✦');
        burst(game.exit.x, game.exit.y, '#ffd98a', 44, 190);
        AudioBox.unlock();
      } else {
        toast(`◆ ${got} / ${game.shards.length} SUN-SHARDS`);
      }
      updateHud();
    }
  }
  if (game.exit.open && dist2(p.x, p.y, game.exit.x, game.exit.y) < (game.cell * 0.42) ** 2) {
    return levelClear();
  }

  // Sentinels: patrol, hunt on sight, lose you when the light breaks.
  for (const s of game.sentinels) {
    const sees = seesPlayer(s);
    if (sees && s.mode !== 'hunt') {
      s.mode = 'hunt'; s.loseTimer = 0; s.repath = 0;
      AudioBox.growl();
      floater(s.x, s.y - s.r - 8, '!', '#ff8fa3');
    } else if (sees) {
      s.loseTimer = 0;
    } else if (s.mode === 'hunt') {
      s.loseTimer += dt;
      if (s.loseTimer > 3.5) { s.mode = 'patrol'; s.path = []; }
    }
    s.repath -= dt;
    if (s.mode === 'hunt' && s.repath <= 0) {
      sentinelPath(s, cellAt(p.x, p.y));
      s.repath = 0.45;
    } else if (s.mode === 'patrol' && s.pathI >= s.path.length) {
      const target = (Math.random() * game.cols * game.rows) | 0;
      sentinelPath(s, target);
    }
    if (s.pathI < s.path.length) {
      const wp = cellCenter(s.path[s.pathI]);
      const dx = wp.x - s.x, dy = wp.y - s.y;
      const d = Math.hypot(dx, dy);
      const sp = game.cell * s.speed * (s.mode === 'hunt' ? 1.14 : 0.72);
      if (d < 3) s.pathI++;
      else moveActor(s, (dx / d) * sp, (dy / d) * sp, dt);
    }
    if (s.mode === 'hunt' && Math.random() < dt * 9) {
      game.particles.push({ x: s.x, y: s.y, vx: (Math.random() - 0.5) * 40,
        vy: -26 - Math.random() * 30, life: 0.6, t: 0, color: 'rgba(255,90,120,0.85)', r: 2.2 });
    }
    if (p.invuln <= 0 && dist2(p.x, p.y, s.x, s.y) < (p.r + s.r * 0.82) ** 2) {
      return loseLife('CAUGHT BY A SENTINEL');
    }
  }

  for (const pt of game.particles) {
    pt.t += dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt;
    pt.vy += 190 * dt; pt.vx *= (1 - dt * 1.6);
  }
  game.particles = game.particles.filter((pt) => pt.t < pt.life);
  for (const f of game.floaters) { f.t += dt; f.y -= dt * 34; }
  game.floaters = game.floaters.filter((f) => f.t < 1.25);
  updateHud();
}

// ------------------------------------------------------------------- flow --
function fmtTime(s) {
  s = Math.max(0, Math.ceil(s));
  return String((s / 60) | 0).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function updateHud() {
  els.level.textContent = 'LEVEL ' + game.level;
  const got = game.shards.filter((s) => s.got).length;
  els.shards.textContent = `◆ ${got}/${game.shards.length}`;
  els.lives.textContent = '♥'.repeat(Math.max(0, game.lives)) || '—';
  els.time.textContent = fmtTime(game.timeLeft);
  els.time.classList.toggle('warn', game.timeLeft <= 10 && game.state === 'playing');
  els.score.textContent = 'SCORE ' + game.score;
  els.hint.textContent = 'HINT ×' + game.hints;
  els.best.textContent = game.best ? 'best score ' + game.best : '';
}
function showOverlay(title, text, stats, button) {
  els.ovTitle.textContent = title;
  els.ovText.innerHTML = text;
  els.ovStats.textContent = stats || '';
  els.start.textContent = button;
  els.ovSeed.textContent = 'labyrinth seed ' + game.seed + ' · level ' + game.level;
  els.overlay.classList.add('show');
}
function hideOverlay() { els.overlay.classList.remove('show'); }

function startRun() {
  game.level = 1; game.score = 0; game.lives = 3; game.hints = 3;
  game.seed = (Math.random() * 1e9) | 0;
  buildLevel(1);
  game.state = 'playing';
  hideOverlay();
  toast('LEVEL 1 — FIND THE SUN-SHARDS');
}
function restartMaze() {
  buildLevel(game.level);
  game.state = 'playing';
  hideOverlay();
  toast('THE MAZE RESETS');
}
function levelClear() {
  const bonus = 500 + Math.ceil(game.timeLeft) * 10 + game.lives * 100;
  game.score += bonus;
  game.hints += 1;
  burst(game.exit.x, game.exit.y, '#ffe9b8', 70, 230);
  AudioBox.clear();
  game.state = 'clear';
  showOverlay('LEVEL ' + game.level + ' CLEAR',
    'The portal folds shut behind you. Deeper down, the corridors are ' +
    'longer, your lantern burns smaller, and more sentinels are listening.',
    `escape bonus  +${bonus}\ntime to spare  ${fmtTime(game.timeLeft)}\nscore  ${game.score}   lives  ${'♥'.repeat(game.lives)}   hints  ×${game.hints}`,
    'DESCEND TO LEVEL ' + (game.level + 1));
  updateHud();
}
function loseLife(why) {
  game.lives -= 1;
  game.shake = 13; game.flash = 1;
  burst(game.player.x, game.player.y, '#ff8fa3', 40, 200);
  AudioBox.caught();
  if (game.lives <= 0) {
    game.state = 'over';
    if (game.score > game.best) {
      game.best = game.score;
      localStorage.setItem('lanternfall-best', String(game.best));
    }
    AudioBox.over();
    showOverlay('THE LIGHT GOES OUT',
      why + '. The labyrinth keeps your lantern, as it keeps all of them. ' +
      'But every maze it builds can be beaten — the next one is already shifting.',
      `reached level  ${game.level}\nfinal score  ${game.score}\nbest score  ${game.best}`,
      'TRY A NEW LABYRINTH');
  } else {
    toast(why + ' — ' + game.lives + (game.lives === 1 ? ' LIFE' : ' LIVES') + ' LEFT');
    const sc = cellCenter(0);
    game.player.x = sc.x; game.player.y = sc.y;
    game.player.invuln = 2.2;
    game.timeLeft = Math.max(game.timeLeft, 30);
    for (const s of game.sentinels) { s.mode = 'patrol'; s.path = []; s.pathI = 0; }
  }
  updateHud();
}
function useHint() {
  if (game.state !== 'playing' || game.hints <= 0) return;
  game.hints -= 1;
  const target = game.shards.find((s) => !s.got);
  const goal = target ? target.cell : game.exit.cell;
  const { prev } = bfs(game.maze, game.cols, game.rows, cellAt(game.player.x, game.player.y));
  game.hintPath = pathTo(prev, goal);
  game.hintUntil = game.elapsed + 3;
  AudioBox.tone(880, 0.3, 'sine', 0.1, 1320);
  toast(target ? 'THE PATH TO A SUN-SHARD GLOWS' : 'THE PATH TO THE PORTAL GLOWS');
  updateHud();
}
function togglePause() {
  if (game.state === 'playing') {
    game.state = 'paused';
    els.pause.textContent = 'RESUME';
    showOverlay('PAUSED', 'The sentinels hold their breath. So should you.',
      `level ${game.level} · score ${game.score} · ${fmtTime(game.timeLeft)} left`, 'RESUME');
  } else if (game.state === 'paused') {
    game.state = 'playing';
    els.pause.textContent = 'PAUSE';
    hideOverlay();
  }
}
function toggleSound() {
  AudioBox.init();
  AudioBox.muted = !AudioBox.muted;
  els.sound.textContent = AudioBox.muted ? 'SOUND OFF' : 'SOUND ON';
}
els.start.addEventListener('click', () => {
  AudioBox.init();
  if (game.state === 'clear') {
    game.level += 1;
    buildLevel(game.level);
    game.state = 'playing';
    hideOverlay();
    toast('LEVEL ' + game.level + ' — THE DARK DEEPENS');
  } else if (game.state === 'paused') {
    togglePause();
  } else {
    startRun();
  }
});
els.how.addEventListener('click', () => els.ovHow.classList.toggle('gone'));
els.pause.addEventListener('click', togglePause);
els.sound.addEventListener('click', toggleSound);
els.hint.addEventListener('click', () => { AudioBox.init(); useHint(); });

// ----------------------------------------------------------------- render --
function drawShard(sh, now) {
  const bob = Math.sin(now * 2.4 + sh.phase) * game.cell * 0.07;
  const r = game.cell * 0.30;
  const glow = ctx.createRadialGradient(sh.x, sh.y + bob, 2, sh.x, sh.y + bob, r * 2.6);
  glow.addColorStop(0, 'rgba(142,242,226,0.55)');
  glow.addColorStop(1, 'rgba(142,242,226,0)');
  ctx.fillStyle = glow;
  ctx.beginPath(); ctx.arc(sh.x, sh.y + bob, r * 2.6, 0, 6.29); ctx.fill();
  ctx.save();
  ctx.translate(sh.x, sh.y + bob);
  ctx.rotate(Math.sin(now * 1.6 + sh.phase) * 0.35);
  ctx.fillStyle = '#a7f7e9';
  ctx.strokeStyle = '#1f7a6d'; ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, -r); ctx.lineTo(r * 0.72, 0); ctx.lineTo(0, r); ctx.lineTo(-r * 0.72, 0);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.55); ctx.lineTo(r * 0.34, 0); ctx.lineTo(0, r * 0.55); ctx.lineTo(-r * 0.34, 0);
  ctx.closePath(); ctx.fill();
  ctx.restore();
}

function drawPortal(now) {
  const e = game.exit, r = game.cell * 0.42;
  const pulse = 1 + Math.sin(now * 3) * 0.07;
  if (e.open) {
    const glow = ctx.createRadialGradient(e.x, e.y, 2, e.x, e.y, r * 3.2);
    glow.addColorStop(0, 'rgba(255,217,138,0.65)');
    glow.addColorStop(1, 'rgba(255,217,138,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(e.x, e.y, r * 3.2, 0, 6.29); ctx.fill();
  }
  for (let i = 0; i < 3; i++) {
    ctx.save();
    ctx.translate(e.x, e.y);
    ctx.rotate(now * (e.open ? 1.5 : 0.25) * (i % 2 ? -1 : 1) + i * 1.05);
    ctx.strokeStyle = e.open ? ['#ffd98a', '#ffb84d', '#fff3c4'][i] : ['#565e96', '#454c7e', '#6a72a8'][i];
    ctx.lineWidth = 3.4 - i * 0.7;
    ctx.setLineDash([r * 0.85, r * 0.5]);
    ctx.beginPath(); ctx.arc(0, 0, r * pulse * (1 - i * 0.22), 0, 6.29); ctx.stroke();
    ctx.restore();
  }
  ctx.fillStyle = e.open ? '#fff6dd' : '#39406e';
  ctx.beginPath(); ctx.arc(e.x, e.y, r * 0.30, 0, 6.29); ctx.fill();
  if (!e.open) {
    ctx.fillStyle = '#aab2e0';
    ctx.font = `bold ${Math.max(11, game.cell * 0.42)}px Georgia, serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('🔒', e.x, e.y - r - 9);
  }
}

function drawSentinel(s, now) {
  const hunting = s.mode === 'hunt';
  const hover = Math.sin(now * 3.1 + s.phase) * 2.4;
  ctx.save();
  ctx.translate(s.x, s.y + hover);
  // Tattered cloak.
  const grad = ctx.createLinearGradient(0, -s.r, 0, s.r * 1.25);
  grad.addColorStop(0, hunting ? '#5c1630' : '#2c2150');
  grad.addColorStop(1, 'rgba(18,12,40,0.92)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, -s.r * 1.12);
  ctx.quadraticCurveTo(s.r * 1.05, -s.r * 0.55, s.r * 0.82, s.r * 0.95);
  for (let i = 0; i < 4; i++) {
    const x = s.r * (0.82 - i * 0.55);
    ctx.lineTo(x - s.r * 0.27, s.r * (0.72 + ((i + ((now * 6 + s.phase) | 0)) % 2) * 0.30));
    ctx.lineTo(x - s.r * 0.55, s.r * 0.98);
  }
  ctx.quadraticCurveTo(-s.r * 1.05, -s.r * 0.55, 0, -s.r * 1.12);
  ctx.fill();
  ctx.strokeStyle = hunting ? 'rgba(255,110,140,0.75)' : 'rgba(140,130,220,0.5)';
  ctx.lineWidth = 1.8; ctx.stroke();
  // Hood shadow and eyes. Eyes flare red the moment it has your scent.
  ctx.fillStyle = '#0a0618';
  ctx.beginPath(); ctx.arc(0, -s.r * 0.34, s.r * 0.58, 0, 6.29); ctx.fill();
  const eye = hunting ? '#ff465e' : '#c9b8ff';
  ctx.fillStyle = eye;
  ctx.shadowColor = eye; ctx.shadowBlur = hunting ? 13 : 7;
  for (const dx of [-0.24, 0.24]) {
    ctx.beginPath();
    ctx.ellipse(dx * s.r, -s.r * 0.36, s.r * 0.11, s.r * (hunting ? 0.17 : 0.13), 0, 0, 6.29);
    ctx.fill();
  }
  ctx.restore();
}

function drawPlayer(now) {
  const p = game.player;
  if (p.invuln > 0 && ((now * 9) | 0) % 2 === 0) ctx.globalAlpha = 0.38;
  const bob = p.moving ? Math.abs(Math.sin(p.bob)) * 2.6 : Math.sin(now * 2.2) * 1.1;
  ctx.save();
  ctx.translate(p.x, p.y - bob);
  // Shadow.
  ctx.fillStyle = 'rgba(0,0,0,0.42)';
  ctx.beginPath(); ctx.ellipse(0, p.r * 1.02 + bob, p.r * 0.85, p.r * 0.30, 0, 0, 6.29); ctx.fill();
  // Cloak body.
  const grad = ctx.createLinearGradient(0, -p.r, 0, p.r * 1.15);
  grad.addColorStop(0, '#2e7d74'); grad.addColorStop(1, '#14453f');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, -p.r * 1.05);
  ctx.quadraticCurveTo(p.r * 0.95, -p.r * 0.4, p.r * 0.78, p.r * 1.05);
  ctx.quadraticCurveTo(0, p.r * 0.82, -p.r * 0.78, p.r * 1.05);
  ctx.quadraticCurveTo(-p.r * 0.95, -p.r * 0.4, 0, -p.r * 1.05);
  ctx.fill();
  ctx.strokeStyle = 'rgba(142,242,226,0.65)'; ctx.lineWidth = 1.8; ctx.stroke();
  // Hood and face.
  ctx.fillStyle = '#1d5a52';
  ctx.beginPath(); ctx.arc(0, -p.r * 0.48, p.r * 0.60, 0, 6.29); ctx.fill();
  ctx.fillStyle = '#f2c99a';
  ctx.beginPath(); ctx.arc(p.face * p.r * 0.10, -p.r * 0.42, p.r * 0.42, 0, 6.29); ctx.fill();
  ctx.fillStyle = '#26304a';
  for (const dx of [-0.15, 0.15]) {
    ctx.beginPath(); ctx.arc(p.face * p.r * 0.10 + dx * p.r, -p.r * 0.46, p.r * 0.075, 0, 6.29); ctx.fill();
  }
  // The lantern, swung ahead of the hand that carries it.
  const lx = p.face * p.r * 1.05, ly = p.r * 0.18 + Math.sin(now * 4.2) * 1.6;
  ctx.strokeStyle = '#8a6a2f'; ctx.lineWidth = 2.4;
  ctx.beginPath(); ctx.moveTo(p.face * p.r * 0.55, p.r * 0.05); ctx.lineTo(lx, ly - p.r * 0.42); ctx.stroke();
  const lg = ctx.createRadialGradient(lx, ly, 1, lx, ly, p.r * 1.5);
  lg.addColorStop(0, 'rgba(255,243,196,0.95)');
  lg.addColorStop(0.35, 'rgba(255,196,77,0.55)');
  lg.addColorStop(1, 'rgba(255,150,30,0)');
  ctx.fillStyle = lg;
  ctx.beginPath(); ctx.arc(lx, ly, p.r * 1.5, 0, 6.29); ctx.fill();
  ctx.fillStyle = '#3a2c12';
  ctx.fillRect(lx - p.r * 0.26, ly - p.r * 0.42, p.r * 0.52, p.r * 0.14);
  ctx.fillRect(lx - p.r * 0.26, ly + p.r * 0.30, p.r * 0.52, p.r * 0.14);
  ctx.fillStyle = '#fff3c4';
  ctx.beginPath(); ctx.ellipse(lx, ly, p.r * 0.20, p.r * 0.30, 0, 0, 6.29); ctx.fill();
  ctx.restore();
  ctx.globalAlpha = 1;
  // Stamina ring.
  if (p.stamina < 0.999) {
    ctx.strokeStyle = 'rgba(10,12,30,0.65)'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r + 7, 0, 6.29); ctx.stroke();
    ctx.strokeStyle = p.stamina > 0.25 ? '#ffd98a' : '#ff8fa3';
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r + 7, -Math.PI / 2, -Math.PI / 2 + p.stamina * 6.283); ctx.stroke();
  }
}

function drawFog(now) {
  const p = game.player;
  const g = game.fogLayer.getContext('2d');
  g.clearRect(0, 0, W, H);
  const flicker = 1 + Math.sin(now * 11) * 0.018 + Math.sin(now * 23.7) * 0.014;
  const radius = game.cell * game.cfg.lantern * flicker;
  g.fillStyle = 'rgba(4,5,16,0.78)';
  g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'destination-out';
  const cut = g.createRadialGradient(p.x, p.y, radius * 0.18, p.x, p.y, radius);
  cut.addColorStop(0, 'rgba(0,0,0,1)');
  cut.addColorStop(0.62, 'rgba(0,0,0,0.88)');
  cut.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = cut;
  g.fillRect(0, 0, W, H);
  // Shards and an open portal shine through the dark a little — enough to
  // steer by, never enough to navigate by.
  const glimmer = (x, y, r, a) => {
    const gr = g.createRadialGradient(x, y, 1, x, y, r);
    gr.addColorStop(0, `rgba(0,0,0,${a})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y, r, 0, 6.29); g.fill();
  };
  for (const sh of game.shards) if (!sh.got) glimmer(sh.x, sh.y, game.cell * 1.15, 0.5);
  if (game.exit.open) glimmer(game.exit.x, game.exit.y, game.cell * 1.7, 0.65);
  g.globalCompositeOperation = 'source-over';
  ctx.drawImage(game.fogLayer, 0, 0);
  // Warm tint inside the lantern's reach.
  const warm = ctx.createRadialGradient(p.x, p.y, 4, p.x, p.y, radius);
  warm.addColorStop(0, 'rgba(255,196,77,0.20)');
  warm.addColorStop(1, 'rgba(255,150,30,0)');
  ctx.fillStyle = warm;
  ctx.fillRect(0, 0, W, H);
}

function drawMinimap() {
  const mw = 148, mh = mw * game.rows / game.cols;
  const mx = W - mw - 14, my = 14;
  ctx.save();
  ctx.fillStyle = 'rgba(8,10,26,0.78)';
  ctx.strokeStyle = 'rgba(138,122,69,0.8)'; ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.roundRect(mx - 6, my - 6, mw + 12, mh + 12, 8); ctx.fill(); ctx.stroke();
  const sx = mw / game.cols, sy = mh / game.rows;
  ctx.strokeStyle = 'rgba(150,160,225,0.75)'; ctx.lineWidth = 1;
  ctx.beginPath();
  for (let y = 0; y < game.rows; y++) for (let x = 0; x < game.cols; x++) {
    const m = game.maze[y * game.cols + x];
    if (m & 1) { ctx.moveTo(mx + x * sx, my + y * sy); ctx.lineTo(mx + (x + 1) * sx, my + y * sy); }
    if (m & 8) { ctx.moveTo(mx + x * sx, my + y * sy); ctx.lineTo(mx + x * sx, my + (y + 1) * sy); }
  }
  ctx.stroke();
  const dot = (cell, color, r) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(mx + (cell % game.cols + 0.5) * sx, my + (((cell / game.cols) | 0) + 0.5) * sy, r, 0, 6.29);
    ctx.fill();
  };
  for (const sh of game.shards) if (!sh.got) dot(sh.cell, '#8ef2e2', 3);
  dot(game.exit.cell, game.exit.open ? '#ffd98a' : '#7c84b8', 3.6);
  for (const s of game.sentinels) if (s.mode === 'hunt') dot(cellAt(s.x, s.y), '#ff465e', 3);
  dot(cellAt(game.player.x, game.player.y), '#ffffff', 3.4);
  ctx.restore();
}

function render(now) {
  ctx.save();
  if (game.shake > 0) {
    ctx.translate((Math.random() - 0.5) * game.shake, (Math.random() - 0.5) * game.shake);
  }
  ctx.drawImage(game.staticLayer, 0, 0);
  // Hint path: a trail of fading gold motes along the true route.
  if (game.elapsed < game.hintUntil && game.hintPath.length > 1) {
    const fade = clamp((game.hintUntil - game.elapsed) / 0.8, 0, 1);
    ctx.save();
    ctx.strokeStyle = `rgba(255,217,138,${0.75 * fade})`;
    ctx.lineWidth = Math.max(3, game.cell * 0.14);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.setLineDash([2, game.cell * 0.42]);
    ctx.lineDashOffset = -now * 46;
    ctx.beginPath();
    game.hintPath.forEach((c, i) => {
      const p = cellCenter(c);
      if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();
    ctx.restore();
  }
  drawPortal(now);
  for (const sh of game.shards) if (!sh.got) drawShard(sh, now);
  for (const s of game.sentinels) drawSentinel(s, now);
  drawPlayer(now);
  for (const pt of game.particles) {
    ctx.globalAlpha = 1 - pt.t / pt.life;
    ctx.fillStyle = pt.color;
    ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.r, 0, 6.29); ctx.fill();
  }
  ctx.globalAlpha = 1;
  drawFog(now);
  for (const f of game.floaters) {
    ctx.globalAlpha = 1 - f.t / 1.25;
    ctx.font = 'bold 17px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = f.color;
    ctx.shadowColor = 'rgba(0,0,0,0.8)'; ctx.shadowBlur = 5;
    ctx.fillText(f.text, f.x, f.y);
    ctx.shadowBlur = 0;
  }
  ctx.globalAlpha = 1;
  if (game.state !== 'menu') drawMinimap();
  if (game.flash > 0) {
    ctx.fillStyle = `rgba(255,60,90,${game.flash * 0.30})`;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();
}

// ------------------------------------------------------------- main loop --
let lastT = performance.now();
function frame(t) {
  const dt = Math.min(0.05, (t - lastT) / 1000);
  lastT = t;
  if (game.state === 'playing' && !SHOT) update(dt);
  else if (game.state === 'playing' && SHOT) { /* staged capture: hold still */ }
  else {
    for (const pt of game.particles) { pt.t += dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 190 * dt; }
    game.particles = game.particles.filter((pt) => pt.t < pt.life);
  }
  render(t / 1000);
  requestAnimationFrame(frame);
}

// A lit maze behind the menu, so the first thing seen is the game itself.
game.seed = 20261212;
buildLevel(1);
game.level = 1;
updateHud();
els.ovSeed.textContent = 'labyrinth seed ' + game.seed + ' · a new maze every run';
if (game.best) els.best.textContent = 'best score ' + game.best;

// Staged scenes for screenshots: ?shot=menu|play|hunt|clear renders a real
// game state (same code paths, fixed seed) and holds it still for capture.
if (SHOT) {
  game.seed = 20261212;
  if (SHOT === 'play' || SHOT === 'hunt') {
    game.level = 3; game.score = SHOT === 'play' ? 700 : 1250;
    game.lives = 3; game.hints = 2;
    buildLevel(3);
    game.state = 'playing';
    hideOverlay();
    // Walk the player deep into the maze along the true path, collect the
    // shards behind them, and light a hint — a moment mid-run.
    const { prev, dist } = bfs(game.maze, game.cols, game.rows, 0);
    let deepCell = 0;
    for (let i = 0; i < dist.length; i++) if (dist[i] > dist[deepCell] * 0.62 && dist[i] < dist[deepCell]) deepCell = i;
    const route = pathTo(prev, game.exit.cell);
    const at = route[Math.floor(route.length * (SHOT === 'play' ? 0.42 : 0.58))];
    const pp = cellCenter(at);
    game.player.x = pp.x; game.player.y = pp.y; game.player.face = 1;
    game.shards.forEach((sh, i) => { sh.got = i < 2; });
    game.timeLeft = SHOT === 'play' ? 74 : 41;
    game.hints = 3;
    useHint();
    if (SHOT === 'hunt') {
      const s = game.sentinels[0];
      const near = route[Math.min(route.length - 1, Math.floor(route.length * 0.58) + 3)];
      const sp = cellCenter(near);
      s.x = sp.x; s.y = sp.y; s.mode = 'hunt';
      toast('A SENTINEL HAS YOUR SCENT');
      burst(s.x, s.y, '#ff8fa3', 18, 120);
    } else {
      toast('◆ 2 / ' + game.shards.length + ' SUN-SHARDS');
    }
    updateHud();
  } else if (SHOT === 'clear') {
    game.level = 3; game.score = 2400; game.lives = 2; game.hints = 3;
    buildLevel(3);
    game.shards.forEach((sh) => { sh.got = true; });
    game.exit.open = true;
    game.player.x = game.exit.x; game.player.y = game.exit.y;
    game.timeLeft = 38;
    game.state = 'clear';
    burst(game.exit.x, game.exit.y, '#ffe9b8', 60, 220);
    showOverlay('LEVEL 3 CLEAR',
      'The portal folds shut behind you. Deeper down, the corridors are ' +
      'longer, your lantern burns smaller, and more sentinels are listening.',
      'escape bonus  +1080\ntime to spare  00:38\nscore  2400   lives  ♥♥   hints  ×3',
      'DESCEND TO LEVEL 4');
    updateHud();
  }
}
requestAnimationFrame(frame);
