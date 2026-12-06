const config = require('config');

const PANEL_BG = '#0b0e13';
const PANEL_OPACITY = 0.62;
const PANEL_BORDER = '#00ff88';
const PAD = 0.32;
const LINE_H = 0.7;
const GAP = 0.4; // vertical gap between stacked panels

const FONT_SIZE = 0.55;
const HEAD_FONT_SIZE = 0.6;
const FONT = `${FONT_SIZE} monospace`;
const HEAD_FONT = `${HEAD_FONT_SIZE} monospace`;

// RoomVisual has no text-measurement API, so panel width is estimated from
// character count. A monospace font's glyph width is a near-fixed fraction
// of its font size; 0.62 is a close empirical match for the Screeps
// client's monospace rendering at these sizes, not an engine-reported
// value -- if the client's font ever changes, this is the one number to
// retune.
const CHAR_W_RATIO = 0.62;
const MIN_PANEL_W = 9;
const MAX_PANEL_W = 17;

const S = { align: 'left', font: FONT, color: '#00ff88', opacity: 0.85 };
const WARN = { align: 'left', font: FONT, color: '#ff4444', opacity: 0.9 };
const ALLY = { align: 'left', font: FONT, color: '#38bdf8', opacity: 0.85 };
const DIM = { align: 'left', font: FONT, color: '#8888aa', opacity: 0.7 };
const HEAD = { align: 'left', font: HEAD_FONT, color: '#f0e040', opacity: 0.95 };

function textWidth(text, fontSize) {
    return text.length * fontSize * CHAR_W_RATIO;
}

// The single panel width shared by every stacked section, so the HUD reads
// as one consistent column instead of a ragged stack of differently-sized
// boxes -- sized to the longest line across *all* sections this tick,
// clamped so one long ally/threat-name list can't blow the whole HUD out
// toward room width (this was the original bug: a fixed width that didn't
// account for content at all).
function computeGroupWidth(allLines) {
    let maxW = 0;
    for (const l of allLines) {
        const fontSize = l.s === HEAD ? HEAD_FONT_SIZE : FONT_SIZE;
        maxW = Math.max(maxW, textWidth(l.t, fontSize));
    }
    return Math.max(MIN_PANEL_W, Math.min(MAX_PANEL_W, maxW + PAD * 2));
}

// Defensive truncation for any single line that still can't fit the
// (clamped) panel width -- cuts characters and appends an ellipsis rather
// than letting it overflow the drawn panel background the way the old
// fixed-width panel did.
function truncateToWidth(text, fontSize, maxWidth) {
    if (textWidth(text, fontSize) <= maxWidth) return text;
    const maxChars = Math.max(1, Math.floor(maxWidth / (fontSize * CHAR_W_RATIO)) - 1);
    return text.slice(0, maxChars) + '…';
}

function drawPanel(vis, x, y, w, lineCount) {
    const h = PAD * 2 + lineCount * LINE_H + 0.1;
    vis.rect(x, y - PAD - 0.15, w, h,
        { fill: PANEL_BG, opacity: PANEL_OPACITY, stroke: PANEL_BORDER, strokeWidth: 0.03 });
    return y;
}

// Draws one section: its header (plain title, no ASCII-dash decoration,
// with a thin accent-colored rule underneath instead) followed by its body
// lines, each truncated to fit the shared panel width.
function drawSection(vis, x, y, w, lines) {
    drawPanel(vis, x, y, w, lines.length);
    for (const l of lines) {
        const fontSize = l.s === HEAD ? HEAD_FONT_SIZE : FONT_SIZE;
        const fitted = truncateToWidth(l.t, fontSize, w - PAD * 2);
        vis.text(fitted, x + PAD, y, l.s);
        if (l.s === HEAD) {
            vis.line(x + PAD, y + 0.14, x + w - PAD, y + 0.14,
                { color: PANEL_BORDER, width: 0.04, opacity: 0.5 });
        }
        y += LINE_H;
    }
    return y + GAP;
}

function run(room) {
    const vis = room.visual;
    const ctrl = room.controller;
    if (!ctrl) return;

    const epoch = room.memory.epoch || '?';
    const creeps = Object.values(Game.creeps);
    const counts = {};
    for (const c of creeps) { const r = c.memory.role || '?'; counts[r] = (counts[r] || 0) + 1; }

    const px = 0.5;

    // ── STATUS ──
    const statusLines = [];
    statusLines.push({ t: 'STATUS', s: HEAD });
    const pct = ctrl.progressTotal ? Math.floor(ctrl.progress / ctrl.progressTotal * 100) : 0;
    statusLines.push({ t: `RCL ${ctrl.level}  ${ctrl.progress}/${ctrl.progressTotal}  (${pct}%)`, s: S });
    statusLines.push({ t: `Epoch: ${epoch}`, s: S });
    statusLines.push({ t: `Energy: ${room.energyAvailable}/${room.energyCapacityAvailable}`, s: S });
    statusLines.push({ t: `Downgrade: ${ctrl.ticksToDowngrade}`, s: ctrl.ticksToDowngrade < 4000 ? WARN : DIM });
    if (ctrl.safeMode) statusLines.push({ t: `SAFE MODE: ${ctrl.safeMode} ticks`, s: WARN });
    statusLines.push({ t: `CPU: ${Math.round(Game.cpu.getUsed() * 10) / 10}/${Game.cpu.limit}  B:${Game.cpu.bucket}`, s: DIM });

    // ── CREEPS ──
    const roleOrder = ['miner', 'hauler', 'upgrader', 'builder', 'repairer', 'helper', 'pioneer'];
    const roleParts = [];
    for (const r of roleOrder) { if (counts[r]) roleParts.push(`${r}:${counts[r]}`); }
    const creepLines = [
        { t: 'CREEPS', s: HEAD },
        { t: roleParts.join('  ') || 'none', s: S },
    ];

    // ── INTEL ──
    const foreignCreeps = room.find(FIND_HOSTILE_CREEPS);
    const hostiles = foreignCreeps.filter(c => !config.allies.includes(c.owner.username));
    const allies = foreignCreeps.filter(c => config.allies.includes(c.owner.username));
    const intelLines = [{ t: 'INTEL', s: HEAD }];
    if (hostiles.length > 0) {
        const users = [...new Set(hostiles.map(h => h.owner.username))];
        intelLines.push({ t: `THREATS: ${hostiles.length} (${users.join(', ')})`, s: WARN });
    }
    if (allies.length > 0) {
        const users = [...new Set(allies.map(a => a.owner.username))];
        intelLines.push({ t: `Allies: ${allies.length} (${users.join(', ')})`, s: ALLY });
    }
    if (hostiles.length === 0 && allies.length === 0) {
        intelLines.push({ t: 'No foreign creeps', s: DIM });
    }

    // ── TEAM NET ──
    const partners = (Memory.teamNet) || {};
    const partnerNames = Object.keys(partners);
    const tnLines = [{ t: 'TEAM NET', s: HEAD }];
    if (!Memory.tnKey) {
        tnLines.push({ t: 'No key set (Memory.tnKey)', s: DIM });
    } else if (partnerNames.length === 0) {
        tnLines.push({ t: 'Waiting for partner data...', s: DIM });
    } else {
        for (const name of partnerNames) {
            const p = partners[name];
            const age = Game.time - (p.seen || p.t || 0);
            const stale = age > 200;
            const rooms = p.roomsInfo ? Object.keys(p.roomsInfo) : [];
            const rInfo = rooms.length ? p.roomsInfo[rooms[0]] : null;
            const rclStr = rInfo ? `RCL${rInfo.rcl}` : '?';
            const eStr = rInfo ? `${rInfo.energy}/${rInfo.cap}` : '?';
            const hostile = rInfo && rInfo.hostiles ? rInfo.hostiles : 0;
            const line = `${name}: ${rclStr} ${eStr}${hostile ? ' !' + hostile : ''} (${age}t)`;
            tnLines.push({ t: line, s: stale ? DIM : ALLY });
        }
    }
    const reqE = Memory.tn && Memory.tn.reqEnergy;
    if (reqE) tnLines.push({ t: 'REQ: energy help', s: WARN });

    // ── OPS ──
    const opsLines = [{ t: 'OPS', s: HEAD }];
    if (Memory.raidTarget) {
        const raiders = Object.values(Game.creeps).filter(c => c.memory.role === 'raider' && c.memory.targetRoom === Memory.raidTarget);
        opsLines.push({ t: `RAID → ${Memory.raidTarget}  x${raiders.length}/${Memory.raidQuota || 2}`, s: WARN });
    }
    if (Memory.claimerTarget) {
        const claimers = Object.values(Game.creeps).filter(c => c.memory.role === 'claimer');
        const ttl = claimers.length ? claimers[0].ticksToLive : 0;
        const ctrl2 = Game.rooms[Memory.claimerTarget] ? Game.rooms[Memory.claimerTarget].controller : null;
        const drain = ctrl2 ? `RCL${ctrl2.level} t-${ctrl2.ticksToDowngrade}` : 'no vision';
        opsLines.push({ t: `CLAIM → ${Memory.claimerTarget}  ttl:${ttl}  ${drain}`, s: ALLY });
    }
    if (!Memory.raidTarget && !Memory.claimerTarget) {
        opsLines.push({ t: 'No ops active', s: DIM });
    }

    // One shared width for the whole stacked group, computed from every
    // line across every section -- see computeGroupWidth's own comment.
    const allLines = [...statusLines, ...creepLines, ...intelLines, ...tnLines, ...opsLines];
    const pw = computeGroupWidth(allLines);

    let cy = 1;
    cy = drawSection(vis, px, cy, pw, statusLines);
    cy = drawSection(vis, px, cy, pw, creepLines);
    cy = drawSection(vis, px, cy, pw, intelLines);
    cy = drawSection(vis, px, cy, pw, tnLines);
    drawSection(vis, px, cy, pw, opsLines);

    // ── Creep labels ──
    for (const c of creeps) {
        if (c.room.name !== room.name) continue;
        vis.text(c.memory.role || '?', c.pos.x, c.pos.y - 0.5, {
            font: '0.4 monospace', color: '#aaaaaa', opacity: 0.5
        });
    }
}

module.exports = { run, textWidth, computeGroupWidth, truncateToWidth };
