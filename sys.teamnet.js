/**
 * Module: sys.teamnet
 * Responsibility: Team Net v2 — encrypted status reports shared with allies
 *   through public memory segment 91 (ChaCha20 + HMAC-SHA256).
 *   Key is read from Memory.tnKey (set once via console, never in source).
 *   Compatible with allies' Team Net v2 implementations.
 */

const TN_SEGMENT   = 91;
const TN_OLD_SEGMENT = 90;
const TN_EVERY     = 25;
const TN_SAMPLE    = 4;
const TN_WINDOW    = 500;
const TN_STUCK     = 50;
const TN_STATIONARY = ['miner', 'rminer', 'filler', 'upgrader', 'reserver', 'sentinel', 'guard', 'picket', 'claimer'];
const TN_MAX_BYTES = 60000;

let _teamCache = null, _teamTick = -1;
function getTnTeam() {
    if (typeof Game !== 'undefined' && _teamTick === Game.time) return _teamCache;
    const me = (Object.values(Game.spawns)[0] || {}).owner;
    const myName = me ? me.username : null;
    const team = (Memory.allies || []).slice();
    if (myName && !team.includes(myName)) team.push(myName);
    _teamCache = team;
    if (typeof Game !== 'undefined') _teamTick = Game.time;
    return team;
}

/* ---- 1. CRYPTO ---------------------------------------------------------------- */
function tnRotl(v, c) { return ((v << c) | (v >>> (32 - c))) >>> 0; }
function tnHexBytes(h) { const b = new Uint8Array(h.length / 2); for (let i = 0; i < b.length; i++) b[i] = parseInt(h.substr(i * 2, 2), 16); return b; }
function tnUtf8(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xD800 && c < 0xDC00 && i + 1 < s.length) { const d = s.charCodeAt(i + 1); if (d >= 0xDC00 && d < 0xE000) { c = 0x10000 + ((c - 0xD800) << 10) + (d - 0xDC00); i++; } }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}
function tnUtf8Dec(b) {
  let s = '';
  for (let i = 0; i < b.length;) {
    const c = b[i++];
    let cp;
    if (c < 0x80) cp = c;
    else if (c < 0xE0) cp = ((c & 31) << 6) | (b[i++] & 63);
    else if (c < 0xF0) { cp = ((c & 15) << 12) | ((b[i++] & 63) << 6); cp |= b[i++] & 63; }
    else { cp = ((c & 7) << 18) | ((b[i++] & 63) << 12); cp |= (b[i++] & 63) << 6; cp |= b[i++] & 63; }
    if (cp >= 0x10000) { cp -= 0x10000; s += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 1023)); }
    else s += String.fromCharCode(cp);
  }
  return s;
}
const TN_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function tnB64(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] || 0) << 8) | (b[i + 2] || 0);
    s += TN_B64[n >> 18] + TN_B64[(n >> 12) & 63] + (i + 1 < b.length ? TN_B64[(n >> 6) & 63] : '=') + (i + 2 < b.length ? TN_B64[n & 63] : '=');
  }
  return s;
}
function tnB64Dec(s) {
  const clean = s.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor(clean.length * 3 / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = TN_B64.indexOf(clean[i]), b = TN_B64.indexOf(clean[i + 1]);
    const c = i + 2 < clean.length ? TN_B64.indexOf(clean[i + 2]) : 0, d = i + 3 < clean.length ? TN_B64.indexOf(clean[i + 3]) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) throw new Error('bad base64');
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < out.length) out[o++] = n >> 16;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

function tnChacha(key, nonce, counter, data) {
  const k = [], n = [];
  for (let i = 0; i < 8; i++) k.push((key[i * 4] | (key[i * 4 + 1] << 8) | (key[i * 4 + 2] << 16) | (key[i * 4 + 3] << 24)) >>> 0);
  for (let i = 0; i < 3; i++) n.push((nonce[i * 4] | (nonce[i * 4 + 1] << 8) | (nonce[i * 4 + 2] << 16) | (nonce[i * 4 + 3] << 24)) >>> 0);
  const out = new Uint8Array(data.length);
  const x = new Array(16);
  for (let pos = 0, blk = counter; pos < data.length; pos += 64, blk++) {
    const st = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574, k[0], k[1], k[2], k[3], k[4], k[5], k[6], k[7], blk >>> 0, n[0], n[1], n[2]];
    for (let i = 0; i < 16; i++) x[i] = st[i];
    const qr = (a, b, c, d) => {
      x[a] = (x[a] + x[b]) >>> 0; x[d] = tnRotl(x[d] ^ x[a], 16);
      x[c] = (x[c] + x[d]) >>> 0; x[b] = tnRotl(x[b] ^ x[c], 12);
      x[a] = (x[a] + x[b]) >>> 0; x[d] = tnRotl(x[d] ^ x[a], 8);
      x[c] = (x[c] + x[d]) >>> 0; x[b] = tnRotl(x[b] ^ x[c], 7);
    };
    for (let r = 0; r < 10; r++) {
      qr(0, 4, 8, 12); qr(1, 5, 9, 13); qr(2, 6, 10, 14); qr(3, 7, 11, 15);
      qr(0, 5, 10, 15); qr(1, 6, 11, 12); qr(2, 7, 8, 13); qr(3, 4, 9, 14);
    }
    for (let i = 0; i < 16 && pos + i * 4 < data.length; i++) {
      const w = (x[i] + st[i]) >>> 0;
      for (let j = 0; j < 4 && pos + i * 4 + j < data.length; j++) out[pos + i * 4 + j] = data[pos + i * 4 + j] ^ ((w >>> (8 * j)) & 255);
    }
  }
  return out;
}

const TN_K256 = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
function tnSha256(msg) {
  const len = msg.length, total = ((len + 9 + 63) >> 6) << 6;
  const m = new Uint8Array(total);
  m.set(msg); m[len] = 0x80;
  const bits = len * 8;
  m[total - 4] = (bits >>> 24) & 255; m[total - 3] = (bits >>> 16) & 255; m[total - 2] = (bits >>> 8) & 255; m[total - 1] = bits & 255;
  m[total - 5] = Math.floor(bits / 4294967296) & 255;
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Array(64);
  const rr = (v, c) => ((v >>> c) | (v << (32 - c))) >>> 0;
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = ((m[off + i * 4] << 24) | (m[off + i * 4 + 1] << 16) | (m[off + i * 4 + 2] << 8) | m[off + i * 4 + 3]) >>> 0;
    for (let i = 16; i < 64; i++) {
      const s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + TN_K256[i] + w[i]) >>> 0;
      const t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) { out[i * 4] = h[i] >>> 24; out[i * 4 + 1] = (h[i] >>> 16) & 255; out[i * 4 + 2] = (h[i] >>> 8) & 255; out[i * 4 + 3] = h[i] & 255; }
  return out;
}
function tnCat(a, b) { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }
function tnHmac(key, msg) {
  if (key.length > 64) key = tnSha256(key);
  const ip = new Uint8Array(64), op = new Uint8Array(64);
  for (let i = 0; i < 64; i++) { ip[i] = (key[i] || 0) ^ 0x36; op[i] = (key[i] || 0) ^ 0x5c; }
  return tnSha256(tnCat(op, tnSha256(tnCat(ip, msg))));
}

let TN_KEYS_CACHE = null, TN_KEYS_FOR = null;
function tnKeys() {
  const hex = typeof Memory.tnKey === 'string' ? Memory.tnKey.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  if (hex !== TN_KEYS_FOR) {
    const k = tnHexBytes(hex);
    TN_KEYS_CACHE = { enc: tnHmac(k, tnUtf8('CK2 encrypt')), mac: tnHmac(k, tnUtf8('CK2 seal')) };
    TN_KEYS_FOR = hex;
  }
  return TN_KEYS_CACHE;
}
const TN_TAG = tnUtf8('CK2');

function tnEncrypt(obj) {
  const plain = tnUtf8(JSON.stringify(obj));
  const nonce = new Uint8Array(12);
  const t = Game.time >>> 0;
  nonce[0] = t & 255; nonce[1] = (t >>> 8) & 255; nonce[2] = (t >>> 16) & 255; nonce[3] = (t >>> 24) & 255;
  for (let i = 4; i < 12; i++) nonce[i] = Math.floor(Math.random() * 256);
  const ct = tnChacha(tnKeys().enc, nonce, 1, plain);
  const tag = tnHmac(tnKeys().mac, tnCat(tnCat(TN_TAG, nonce), ct)).subarray(0, 16);
  return 'CK2:' + tnB64(tnCat(tnCat(nonce, tag), ct));
}
function tnDecrypt(str) {
  if (typeof str !== 'string' || str.slice(0, 4) !== 'CK2:') return null;
  const raw = tnB64Dec(str.slice(4));
  if (raw.length < 29) return null;
  const nonce = raw.subarray(0, 12), tag = raw.subarray(12, 28), ct = raw.subarray(28);
  const good = tnHmac(tnKeys().mac, tnCat(tnCat(TN_TAG, nonce), ct));
  let diff = 0;
  for (let i = 0; i < 16; i++) diff |= good[i] ^ tag[i];
  if (diff) return null;
  return JSON.parse(tnUtf8Dec(tnChacha(tnKeys().enc, nonce, 1, ct)));
}

/* ---- 2. MEASURE ---------------------------------------------------------------- */
const TNH = global._tnh || (global._tnh = { creeps: {}, spawnT: {}, since: typeof Game !== 'undefined' ? Game.time : 0 });
function tnMem() {
  const m = Memory.tn || (Memory.tn = {});
  if (!m.win) m.win = { t: Game.time, inc: {}, up: 0, bld: 0, rep: 0, spawn: 0, busy: 0, wait: 0, idle: 0, n: 0 };
  if (!m.last) m.last = null;
  if (!m.deaths) m.deaths = { old: 0, killed: 0, other: 0, list: [] };
  if (!m.err) m.err = { n: 0, list: [] };
  if (!m.enemies) m.enemies = {};
  if (!m.sight) m.sight = [];
  if (!m.intel) m.intel = {};
  if (!m.req) m.req = {};
  return m;
}
function tnError(where, e) {
  const m = tnMem();
  m.err.n++;
  m.err.list.push({ t: Game.time, w: String(where).slice(0, 30), m: String((e && e.stack) || e).split('\n')[0].slice(0, 160) });
  while (m.err.list.length > 5) m.err.list.shift();
}
const tnIsTeam = name => getTnTeam().includes(name);
function tnBody(c) { const o = {}; for (const p of c.body) o[p.type] = (o[p.type] || 0) + 1; return o; }

function tnTick(hooks) {
  const m = tnMem(), w = m.win;
  const seen = {};
  for (const c of Object.values(Game.creeps)) {
    seen[c.name] = true;
    const h = TNH.creeps[c.name];
    const pos = c.pos.roomName + c.pos.x + ',' + c.pos.y;
    if (!h) {
      TNH.creeps[c.name] = { p: pos, s: Game.time, r: c.memory.role, ttl: c.ticksToLive, hit: c.hits < c.hitsMax, rm: c.pos.roomName };
      if (TNH.ready) w.spawn += _.sum(c.body, p => BODYPART_COST[p.type]);
    }
    else {
      if (h.p !== pos) { h.p = pos; h.s = Game.time; }
      h.ttl = c.ticksToLive; h.hit = c.hits < c.hitsMax; h.rm = c.pos.roomName; h.r = c.memory.role;
    }
  }
  for (const name in TNH.creeps) {
    if (seen[name]) continue;
    const h = TNH.creeps[name];
    delete TNH.creeps[name];
    if (h.ttl === undefined) continue;
    const why = h.ttl <= 3 ? 'old' : h.hit ? 'killed' : 'other';
    m.deaths[why]++;
    if (why !== 'old') {
      m.deaths.list.push({ t: Game.time, n: name, r: h.r, why: why, rm: h.rm, ttl: h.ttl });
      while (m.deaths.list.length > 8) m.deaths.list.shift();
    }
  }
  for (const s of Object.values(Game.spawns)) {
    w.n++;
    if (s.spawning) w.busy++;
    else if (s.room.energyAvailable < s.room.energyCapacityAvailable) w.wait++;
    else w.idle++;
  }
  TNH.ready = true;
  if (Game.time % TN_SAMPLE === 0) {
    for (const room of Object.values(Game.rooms)) {
      if (typeof room.getEventLog !== 'function') continue;
      const mine = room.controller && room.controller.my;
      if (!mine && !room.find(FIND_MY_CREEPS).length) continue;
      for (const ev of room.getEventLog()) {
        if (ev.event === EVENT_HARVEST) {
          const c = Game.getObjectById(ev.objectId);
          const src = Game.getObjectById(ev.data.targetId);
          if (c && c.my && src && src.energyCapacity !== undefined)
            w.inc[room.name] = (w.inc[room.name] || 0) + ev.data.amount * TN_SAMPLE;
        } else if (ev.event === EVENT_UPGRADE_CONTROLLER) {
          if (mine) w.up += (ev.data.energySpent || ev.data.amount || 0) * TN_SAMPLE;
        } else if (ev.event === EVENT_BUILD) {
          const c = Game.getObjectById(ev.objectId);
          if (c && c.my) w.bld += (ev.data.energySpent || ev.data.amount || 0) * TN_SAMPLE;
        } else if (ev.event === EVENT_REPAIR) {
          const c = Game.getObjectById(ev.objectId);
          if (c && c.my) w.rep += (ev.data.energySpent || (ev.data.amount || 0) / REPAIR_POWER) * TN_SAMPLE;
        }
      }
    }
  }
  if (Game.time - w.t >= TN_WINDOW) {
    const span = Math.max(1, Game.time - w.t), r = v => Math.round(10 * v / span) / 10;
    const inc = {};
    for (const k in w.inc) inc[k] = r(w.inc[k]);
    const tithe = hooks && hooks.titheTotal ? hooks.titheTotal() : 0;
    m.last = {
      t: Game.time, span: span, income: inc, incomeTotal: r(_.sum(Object.values(w.inc))),
      spend: { upgrade: r(w.up), build: r(w.bld), repair: r(w.rep), spawn: r(w.spawn),
               tithe: m.titheMark === undefined ? 0 : r(tithe - m.titheMark) },
      spawnUse: { busy: Math.round(100 * w.busy / Math.max(1, w.n)), waitEnergy: Math.round(100 * w.wait / Math.max(1, w.n)),
                  idle: Math.round(100 * w.idle / Math.max(1, w.n)) }
    };
    m.titheMark = tithe;
    m.win = { t: Game.time, inc: {}, up: 0, bld: 0, rep: 0, spawn: 0, busy: 0, wait: 0, idle: 0, n: 0 };
  }
  if (Game.time % 20 === 0) tnLook(m);
  const used = Game.cpu.getUsed();
  TNH.cpu = TNH.cpu === undefined ? used : TNH.cpu * 0.98 + used * 0.02;
}

function tnLook(m) {
  for (const room of Object.values(Game.rooms)) {
    const c = room.controller;
    const hostile = room.find(FIND_HOSTILE_CREEPS, { filter: h => !tnIsTeam(h.owner.username) });
    for (const h of hostile) {
      const b = tnBody(h);
      const armed = b.attack || b.ranged_attack || b.work || b.claim;
      if (!armed && h.owner.username !== 'Invader') continue;
      if (m.sight.some(s => s.id === h.id)) continue;
      m.sight.push({ id: h.id, t: Game.time, rm: room.name, o: h.owner.username, b: b,
                     boost: h.body.filter(p => p.boost).length, x: h.pos.x, y: h.pos.y });
      while (m.sight.length > 15) m.sight.shift();
    }
    for (const o of _.uniq(hostile.map(h => h.owner.username))) {
      if (o === 'Invader' || o === 'Source Keeper') continue;
      const e = m.enemies[o] || (m.enemies[o] = { first: Game.time, n: 0, rooms: [] });
      e.last = Game.time; e.n++;
      if (!e.rooms.includes(room.name)) { e.rooms.push(room.name); if (e.rooms.length > 6) e.rooms.shift(); }
    }
    if (c && c.my) continue;
    const towers = room.find(FIND_HOSTILE_STRUCTURES, { filter: s => s.structureType === STRUCTURE_TOWER });
    const walls = room.find(FIND_STRUCTURES, { filter: s => s.structureType === STRUCTURE_RAMPART || s.structureType === STRUCTURE_WALL });
    const core = room.find(FIND_HOSTILE_STRUCTURES, { filter: s => s.structureType === (typeof STRUCTURE_INVADER_CORE !== 'undefined' ? STRUCTURE_INVADER_CORE : 'invaderCore') }).length > 0;
    const keeper = room.find(FIND_HOSTILE_STRUCTURES, { filter: s => s.structureType === STRUCTURE_KEEPER_LAIR }).length > 0;
    const mineral = room.find(FIND_MINERALS)[0];
    const owner = c && c.owner ? c.owner.username : null;
    const towerE = _.sum(towers, t => t.store[RESOURCE_ENERGY]);
    m.intel[room.name] = {
      t: Game.time, owner: owner, rcl: (c && c.level) || 0,
      res: c && c.reservation ? c.reservation.username : null,
      src: room.find(FIND_SOURCES).length, min: mineral ? mineral.mineralType : null,
      towers: towers.length, towerE: towerE,
      walls: walls.length, wallMin: walls.length ? _.min(walls.map(s => s.hits)) : 0,
      safe: c && c.safeMode ? c.safeMode : 0, core: core, keeper: keeper,
      weak: !!(owner && !tnIsTeam(owner) && !(c && c.safeMode) && towerE < 200 * Math.max(1, towers.length))
    };
    if (owner && !tnIsTeam(owner)) {
      const e = m.enemies[owner] || (m.enemies[owner] = { first: Game.time, n: 0, rooms: [] });
      e.rcl = Math.max(e.rcl || 0, c.level); e.home = room.name; e.last = Game.time;
    }
  }
  const keys = Object.keys(m.intel);
  if (keys.length > 30) { keys.sort((a, b) => m.intel[a].t - m.intel[b].t); for (const k of keys.slice(0, keys.length - 30)) delete m.intel[k]; }
  const en = Object.keys(m.enemies);
  if (en.length > 20) { en.sort((a, b) => m.enemies[a].last - m.enemies[b].last); for (const k of en.slice(0, en.length - 20)) delete m.enemies[k]; }
}

/* ---- 3. BUILD THE REPORT ------------------------------------------------------- */
function tnRoomReport(room) {
  const c = room.controller, rcl = c.level;
  const s = room.find(FIND_STRUCTURES);
  const count = t => s.filter(x => x.structureType === t && (x.my || x.structureType === STRUCTURE_CONTAINER)).length;
  const allow = t => (CONTROLLER_STRUCTURES[t] || {})[rcl] || 0;
  const built = {};
  for (const t of [STRUCTURE_SPAWN, STRUCTURE_EXTENSION, STRUCTURE_TOWER, STRUCTURE_STORAGE, STRUCTURE_LINK, STRUCTURE_TERMINAL, STRUCTURE_EXTRACTOR, STRUCTURE_LAB, STRUCTURE_CONTAINER]) {
    const a = allow(t), h = count(t);
    if (a || h) built[t] = [h, a];
  }
  const sites = room.find(FIND_MY_CONSTRUCTION_SITES);
  const byType = _.countBy(sites, x => x.structureType);
  const cont = s.filter(x => x.structureType === STRUCTURE_CONTAINER);
  const towers = s.filter(x => x.structureType === STRUCTURE_TOWER && x.my);
  const ramps = s.filter(x => x.structureType === STRUCTURE_RAMPART && x.my);
  const ground = _.sum(room.find(FIND_DROPPED_RESOURCES, { filter: r => r.resourceType === RESOURCE_ENERGY }), r => r.amount);
  const mineral = room.find(FIND_MINERALS)[0];
  const k = 'r' + room.name;
  const prev = TNH[k];
  let rate = prev ? prev.rate : 0;
  if (prev && c.progress >= prev.p && Game.time - prev.t >= 100) rate = (c.progress - prev.p) / (Game.time - prev.t);
  if (!prev || Game.time - prev.t >= 100 || c.progress < prev.p) TNH[k] = { t: Game.time, p: c.progress, rate: rate };
  return {
    rcl: rcl, prog: c.progress || 0, total: c.progressTotal || 0, rate: Math.round(rate * 10) / 10,
    eta: rate > 0 ? Math.round((c.progressTotal - c.progress) / rate) : null,
    downgrade: c.ticksToDowngrade,
    energy: room.energyAvailable, cap: room.energyCapacityAvailable,
    storage: room.storage ? room.storage.store[RESOURCE_ENERGY] : null,
    terminal: room.terminal ? room.terminal.store[RESOURCE_ENERGY] : null,
    containers: _.sum(cont, x => x.store[RESOURCE_ENERGY]), ground: ground,
    built: built,
    sites: { n: sites.length, left: _.sum(sites, x => x.progressTotal - x.progress), types: byType },
    safe: { left: c.safeMode || 0, saved: c.safeModeAvailable, cooldown: c.safeModeCooldown || 0 },
    towers: towers.map(t => t.store[RESOURCE_ENERGY]),
    weakRampart: ramps.length ? _.min(ramps.map(r => r.hits)) : null,
    mineral: mineral ? { type: mineral.mineralType, left: mineral.mineralAmount, extractor: count(STRUCTURE_EXTRACTOR) > 0 } : null,
    hostiles: room.find(FIND_HOSTILE_CREEPS, { filter: h => !tnIsTeam(h.owner.username) }).length
  };
}

function tnStock(rooms) {
  const out = {};
  for (const r of rooms) for (const st of [r.storage, r.terminal]) {
    if (!st) continue;
    for (const res in st.store) if (res !== RESOURCE_ENERGY && st.store[res] > 0) out[res] = (out[res] || 0) + st.store[res];
  }
  return out;
}

function tnBuild(hooks) {
  const m = tnMem();
  const mine = Object.values(Game.rooms).filter(r => r.controller && r.controller.my);
  const me = (Object.values(Game.spawns)[0] || {}).owner;
  const old = hooks.oldNote ? hooks.oldNote() : {};
  const rooms = {};
  for (const r of mine) rooms[r.name] = tnRoomReport(r);
  const counts = _.countBy(Game.creeps, c => c.memory.role);
  const wants = hooks.wants ? hooks.wants() : {};
  const roles = {};
  for (const r of _.uniq(Object.keys(counts).concat(Object.keys(wants)))) roles[r] = [counts[r] || 0, wants[r] === undefined ? null : wants[r]];
  const stuck = [];
  for (const name in TNH.creeps) {
    const h = TNH.creeps[name];
    if (TN_STATIONARY.includes(h.r) || Game.time - h.s < TN_STUCK) continue;
    stuck.push({ n: name, r: h.r, at: h.p, ticks: Game.time - h.s });
  }
  if (Game.time % 500 === 0 || TNH.memKB === undefined) TNH.memKB = Math.round(RawMemory.get().length / 1024);
  const stock = tnStock(mine);
  const R = m.req;
  const quiet = R.quiet && R.quiet.until > Game.time ? R.quiet : null;
  const surplus = [], need = [];
  for (const res in stock) if (stock[res] > 10000) surplus.push(res);
  for (const r of mine) if (r.storage && r.storage.store[RESOURCE_ENERGY] > 150000) surplus.push('energy');
  for (const res in (R.need || {})) need.push(res);
  if (old.needEnergy || R.energy) need.push('energy');
  const avoid = Object.keys(m.intel).filter(r => { const i = m.intel[r]; return i.core || i.keeper || (i.towers && i.owner && !tnIsTeam(i.owner)); });
  const note = Object.assign({}, old, {
    v2: true, who: me ? me.username : '?', t: Game.time,
    health: { t: Game.time, cpu: Math.round((TNH.cpu || 0) * 10) / 10, limit: Game.cpu.limit, bucket: Game.cpu.bucket,
              memKB: TNH.memKB, errors: m.err.n, lastErrors: m.err.list,
              upSince: TNH.since, extra: hooks.health ? hooks.health() : undefined },
    roomsInfo: rooms,
    economy: m.last,
    creeps: { total: Object.keys(Game.creeps).length, roles: roles, deaths: { old: m.deaths.old, killed: m.deaths.killed, other: m.deaths.other, recent: m.deaths.list },
              stuck: stuck.slice(0, 8) },
    defense: { warlog: (Memory.warlog || []).slice(-5).map(f => ({ room: f.room, start: f.start, end: f.end || f.last,
      who: _.uniq(Object.keys(f.enemies || {}).map(n => f.enemies[n].o)), enemies: Object.keys(f.enemies || {}).length,
      boosted: Object.keys(f.enemies || {}).some(n => f.enemies[n].boosted > 0), dealt: f.dealt, took: f.taken,
      killed: f.killed, lost: f.lost, structuresLost: f.structuresLost, safeMode: f.safeMode ? f.safeMode.why : null })) },
    intel: m.intel, avoid: avoid,
    enemies: m.enemies, sightings: m.sight.map(s => ({ t: s.t, rm: s.rm, o: s.o, b: s.b, boost: s.boost })),
    trade: { minerals: mine.map(r => { const x = r.find(FIND_MINERALS)[0]; return x ? x.mineralType : null; }).filter(Boolean),
             stock: stock, surplus: _.uniq(surplus), need: _.uniq(need),
             credits: Game.market ? Math.round(Game.market.credits) : 0,
             pixels: Game.resources ? (Game.resources.pixel || Game.resources[typeof PIXEL !== 'undefined' ? PIXEL : 'pixel'] || 0) : 0 },
    requests: {
      energy: !!(R.energy || old.needEnergy), defend: _.uniq((R.defend ? [R.defend] : []).concat(old.underAttack || [])),
      claim: R.claim || [], attack: R.attack || null, duty: R.duty || [], quiet: quiet, need: R.need || {}
    },
    partner: hooks.partner ? hooks.partner() : undefined,
    bot: hooks.extra ? hooks.extra() : undefined
  });
  let js = JSON.stringify(note);
  for (const cut of ['intel', 'sightings', 'enemies', 'defense']) {
    if (js.length <= TN_MAX_BYTES) break;
    note[cut] = '(cut: note too big)'; js = JSON.stringify(note);
  }
  return note;
}

/* ---- 4. PUBLISH + READ --------------------------------------------------------- */
function tnSegments(hooks) {
  if (typeof RawMemory === 'undefined' || typeof RawMemory.setPublicSegments !== 'function') return;
  if (!tnKeys()) {
    if (Game.time % 500 === 0) console.log("[team net] off: set the key once with Memory.tnKey = '<64 hex>'");
    return;
  }
  const me = (Object.values(Game.spawns)[0] || {}).owner;
  const myName = me ? me.username : null;
  const fs = RawMemory.foreignSegment;
  if (fs && tnIsTeam(fs.username) && fs.username !== myName) {
    const R = Memory.tnRead || (Memory.tnRead = {});
    const st = R[fs.username] || (R[fs.username] = {});
    if (fs.id === TN_SEGMENT) st.got = Game.time;
    if (fs.id === TN_SEGMENT && typeof fs.data === 'string' && fs.data.slice(0, 60) === st.head) {
      // same note as last time: skip decrypt
    } else if (fs.id === TN_SEGMENT) {
      if (typeof fs.data === 'string') st.head = fs.data.slice(0, 60);
      let note = null;
      try { note = typeof fs.data === 'string' && fs.data.length ? tnDecrypt(fs.data) : null; } catch (e) { note = null; }
      if (note && note.who === fs.username && (note.t || 0) >= (st.t || 0)) {
        st.t = note.t; st.v2 = Game.time; st.bad = 0;
        note.seen = Game.time;
        if (!Memory.teamNet) Memory.teamNet = {};
        Memory.teamNet[fs.username] = note;
        if (hooks.onRead) hooks.onRead(fs.username, note);
      } else if (typeof fs.data === 'string' && fs.data.length) {
        st.bad = (st.bad || 0) + 1;
        if (st.bad >= 2) { st.none = Game.time; st.bad = 0; }
      } else st.none = Game.time;
    } else if (fs.id === TN_OLD_SEGMENT && hooks.onOld) hooks.onOld(fs.username, fs.data);
  }
  const others = getTnTeam().filter(p => p !== myName);
  if (others.length && Game.time % 5 === 0) {
    const RR = Memory.tnRead || (Memory.tnRead = {});
    RR._i = ((RR._i || 0) + 1) % others.length;
    const p = others[RR._i];
    const st = RR[p] || (RR[p] = {});
    if (st.ask91 && !(st.got >= st.ask91)) { st.miss = (st.miss || 0) + 1; if (st.miss >= 2) { st.none = Game.time; st.miss = 0; } }
    const useOld = st.none && Game.time - st.none < 500 && !(st.v2 && st.v2 > st.none);
    RawMemory.setActiveForeignSegment(p, useOld ? TN_OLD_SEGMENT : TN_SEGMENT);
    st.ask91 = useOld ? 0 : Game.time;
    if (!useOld && st.got >= Game.time - 1) st.miss = 0;
  }
  if (Game.time % TN_EVERY === TN_EVERY - 1) RawMemory.setActiveSegments([TN_OLD_SEGMENT, TN_SEGMENT]);
  if (Game.time % TN_EVERY === 0) {
    RawMemory.setPublicSegments([TN_OLD_SEGMENT, TN_SEGMENT]);
    let ok = false;
    try { RawMemory.segments[TN_SEGMENT] = tnEncrypt(tnBuild(hooks)); ok = true; } catch (e) { tnError('teamnet', e); }
    if (hooks.writeOld) { try { hooks.writeOld(); } catch (e) { tnError('teamnet old', e); } }
    TNH.lastPub = ok ? Game.time : TNH.lastPub;
  }
}

/* ---- 5. CONSOLE ---------------------------------------------------------------- */
global.team = function (name) {
  const N = Memory.teamNet || {};
  if (name) return JSON.stringify(N[name] || 'no report from ' + name + ' yet', null, 1);
  const lines = [];
  for (const p of getTnTeam()) {
    const n = N[p];
    if (!n) continue;
    const age = Game.time - (n.seen || 0);
    const r = n.roomsInfo ? Object.keys(n.roomsInfo).map(k => { const x = n.roomsInfo[k]; return k + ' RCL' + x.rcl + ' ' + Math.floor(100 * x.prog / Math.max(1, x.total)) + '% +' + x.rate + '/t'; }).join(', ') : '?';
    lines.push(p + ' (' + (n.v || '?') + ', ' + age + ' ticks old' + (age > 300 ? ' SILENT' : '') + '): ' + r +
      ' | creeps ' + (n.creeps ? n.creeps.total : '?') + ' | CPU ' + (n.health ? n.health.cpu + '/' + n.health.limit + ' bucket ' + n.health.bucket : '?') +
      ' | errors ' + (n.health ? n.health.errors : '?') + (n.economy ? ' | income ' + n.economy.incomeTotal + '/t, spawn busy ' + n.economy.spawnUse.busy + '%' : ''));
  }
  return lines.join('\n') || 'no partner reports yet';
};
global.teamReq = function (kind, a, b) {
  const R = tnMem().req;
  if (kind === 'clear') { tnMem().req = {}; return 'requests cleared'; }
  if (kind === 'energy') R.energy = a !== false;
  else if (kind === 'defend') R.defend = a || null;
  else if (kind === 'claim') { R.claim = _.uniq((R.claim || []).concat([a])); }
  else if (kind === 'unclaim') R.claim = (R.claim || []).filter(r => r !== a);
  else if (kind === 'attack') R.attack = a ? { room: a, meet: b || null, t: Game.time } : null;
  else if (kind === 'duty') R.duty = Array.isArray(a) ? a : (a ? [a] : []);
  else if (kind === 'quiet') R.quiet = a ? { why: String(a), until: Game.time + (b || 3000) } : null;
  else if (kind === 'need') { R.need = R.need || {}; if (b) R.need[a] = b; else delete R.need[a]; }
  else return 'kinds: energy defend claim unclaim attack duty quiet need clear';
  return 'requests ' + JSON.stringify(R);
};

function tnPartners() { return Memory.teamNet || {}; }

function tnTeamBlocked(roomName) {
  const N = Memory.teamNet || {};
  for (const p in N) {
    const n = N[p];
    if (n && n.requests && Array.isArray(n.requests.claim) && n.requests.claim.includes(roomName)) return p + ' claims it';
    if (n && Array.isArray(n.avoid) && n.avoid.includes(roomName)) return p + ' says avoid';
  }
  const own = (Memory.tn && Memory.tn.intel && Memory.tn.intel[roomName]) || null;
  if (own && (own.core || own.keeper)) return 'dangerous';
  return null;
}

function tnIncoming(homes, dist) {
  const out = [], N = Memory.teamNet || {};
  for (const p in N) {
    const n = N[p];
    if (!n || !Array.isArray(n.sightings) || Game.time - (n.seen || 0) > 300) continue;
    for (const s of n.sightings) {
      if (s.o === 'Invader' || Game.time - s.t > 100) continue;
      if (homes.some(h => Game.map.getRoomLinearDistance(h, s.rm) <= dist)) out.push({ by: s.o, room: s.rm, src: p, boost: s.boost });
    }
  }
  return _.uniq(out, x => x.by + x.room);
}

function tnSilent() {
  const out = [], N = Memory.teamNet || {};
  for (const p in N) { const age = Game.time - (N[p].seen || 0); if (age > 300) out.push({ who: p, age: age }); }
  return out;
}

module.exports = { tnSegments, tnTick, tnError, tnPartners, tnTeamBlocked, tnIncoming, tnSilent, tnEncrypt, tnDecrypt };
