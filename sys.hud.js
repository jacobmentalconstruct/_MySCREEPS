const config = require('config');
const sysEpoch = require('sys.epoch');

const PANEL_BG = '#000000';
const PANEL_OPACITY = 0.55;
const PANEL_BORDER = '#00ff88';
const BORDER_OPACITY = 0.3;
const PAD = 0.3;
const LINE_H = 0.7;
const FONT = '0.55 monospace';

const S = { align: 'left', font: FONT, color: '#00ff88', opacity: 0.85 };
const WARN = { align: 'left', font: FONT, color: '#ff4444', opacity: 0.9 };
const ALLY = { align: 'left', font: FONT, color: '#38bdf8', opacity: 0.85 };
const DIM = { align: 'left', font: FONT, color: '#8888aa', opacity: 0.7 };
const HEAD = { align: 'left', font: '0.6 monospace', color: '#f0e040', opacity: 0.9 };

function drawPanel(vis, x, y, w, lines) {
    const h = PAD * 2 + lines * LINE_H + 0.1;
    vis.rect(x, y - PAD - 0.15, w, h, { fill: PANEL_BG, opacity: PANEL_OPACITY, stroke: PANEL_BORDER, strokeWidth: 0.03, lineStyle: undefined });
    return y;
}

function drawText(vis, x, y, text, style) {
    vis.text(text, x, y, style || S);
    return y + LINE_H;
}

module.exports = {
    run(room) {
        const vis = room.visual;
        const ctrl = room.controller;
        if (!ctrl) return;

        const epoch = room.memory.epoch || '?';
        const policy = sysEpoch.getPolicy(room);
        const creeps = Object.values(Game.creeps);
        const counts = {};
        for (const c of creeps) { const r = c.memory.role || '?'; counts[r] = (counts[r] || 0) + 1; }

        const px = 0.5;
        const pw = 12;
        let cy = 1;

        // ── STATUS ──
        const statusLines = [];
        statusLines.push({ t: '── STATUS ──', s: HEAD });
        const pct = ctrl.progressTotal ? Math.floor(ctrl.progress / ctrl.progressTotal * 100) : 0;
        statusLines.push({ t: `RCL ${ctrl.level}  ${ctrl.progress}/${ctrl.progressTotal}  (${pct}%)`, s: S });
        statusLines.push({ t: `Epoch: ${epoch}`, s: S });
        statusLines.push({ t: `Energy: ${room.energyAvailable}/${room.energyCapacityAvailable}`, s: S });
        statusLines.push({ t: `Downgrade: ${ctrl.ticksToDowngrade}`, s: ctrl.ticksToDowngrade < 4000 ? WARN : DIM });
        if (ctrl.safeMode) statusLines.push({ t: `SAFE MODE: ${ctrl.safeMode} ticks`, s: WARN });
        statusLines.push({ t: `CPU: ${Math.round(Game.cpu.getUsed() * 10) / 10}/${Game.cpu.limit}  B:${Game.cpu.bucket}`, s: DIM });

        drawPanel(vis, px, cy, pw, statusLines.length);
        for (const l of statusLines) cy = drawText(vis, px + PAD, cy, l.t, l.s);
        cy += 0.4;

        // ── CREEPS ──
        const roleOrder = ['miner', 'hauler', 'upgrader', 'builder', 'repairer', 'helper', 'pioneer'];
        const roleParts = [];
        for (const r of roleOrder) { if (counts[r]) roleParts.push(`${r}:${counts[r]}`); }

        const creepLines = 2;
        drawPanel(vis, px, cy, pw, creepLines);
        cy = drawText(vis, px + PAD, cy, '── CREEPS ──', HEAD);
        cy = drawText(vis, px + PAD, cy, roleParts.join('  ') || 'none', S);
        cy += 0.4;

        // ── INTEL ──
        const foreignCreeps = room.find(FIND_HOSTILE_CREEPS);
        const hostiles = foreignCreeps.filter(c => !config.allies.includes(c.owner.username));
        const allies = foreignCreeps.filter(c => config.allies.includes(c.owner.username));
        const intelLines = [];
        intelLines.push({ t: '── INTEL ──', s: HEAD });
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

        drawPanel(vis, px, cy, pw, intelLines.length);
        for (const l of intelLines) cy = drawText(vis, px + PAD, cy, l.t, l.s);
        cy += 0.4;

        // ── TEAM NET ──
        const partners = (Memory.teamNet) || {};
        const partnerNames = Object.keys(partners);
        const tnLines = [];
        tnLines.push({ t: '── TEAM NET ──', s: HEAD });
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

        drawPanel(vis, px, cy, pw, tnLines.length);
        for (const l of tnLines) cy = drawText(vis, px + PAD, cy, l.t, l.s);

        cy += 0.4;

        // ── OPS ──
        const opsLines = [];
        opsLines.push({ t: '── OPS ──', s: HEAD });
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

        drawPanel(vis, px, cy, pw, opsLines.length);
        for (const l of opsLines) cy = drawText(vis, px + PAD, cy, l.t, l.s);

        // ── Creep labels ──
        for (const c of creeps) {
            if (c.room.name !== room.name) continue;
            vis.text(c.memory.role || '?', c.pos.x, c.pos.y - 0.5, {
                font: '0.4 monospace', color: '#aaaaaa', opacity: 0.5
            });
        }
    }
};
