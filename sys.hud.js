const config = require('config');
const sysEpoch = require('sys.epoch');

module.exports = {
    run(room) {
        const vis = room.visual;
        const ctrl = room.controller;
        if (!ctrl) return;

        const epoch = room.memory.epoch || '?';
        const policy = sysEpoch.getPolicy(room);

        const creeps = Object.values(Game.creeps);
        const counts = {};
        for (const c of creeps) {
            const r = c.memory.role || 'unknown';
            counts[r] = (counts[r] || 0) + 1;
        }

        const lines = [];
        lines.push(`RCL ${ctrl.level}  ${ctrl.progress}/${ctrl.progressTotal}  (${Math.floor(ctrl.progress / ctrl.progressTotal * 100)}%)`);
        lines.push(`Epoch: ${epoch}`);
        lines.push(`Energy: ${room.energyAvailable}/${room.energyCapacityAvailable}`);
        lines.push(`Downgrade: ${ctrl.ticksToDowngrade}`);
        if (ctrl.safeMode) lines.push(`SAFE MODE: ${ctrl.safeMode} ticks`);

        const roleOrder = ['miner', 'hauler', 'upgrader', 'builder', 'repairer', 'helper', 'pioneer'];
        const parts = [];
        for (const r of roleOrder) {
            if (counts[r]) parts.push(`${r}:${counts[r]}`);
        }
        lines.push(parts.join(' '));

        const foreignCreeps = room.find(FIND_HOSTILE_CREEPS);
        const hostiles = foreignCreeps.filter(c => !config.allies.includes(c.owner.username));
        const allies = foreignCreeps.filter(c => config.allies.includes(c.owner.username));
        if (hostiles.length > 0) {
            const users = [...new Set(hostiles.map(h => h.owner.username))];
            lines.push(`THREATS: ${hostiles.length} (${users.join(', ')})`);
        }
        if (allies.length > 0) {
            const users = [...new Set(allies.map(a => a.owner.username))];
            lines.push(`ALLIES: ${allies.length} (${users.join(', ')})`);
        }

        const x = 1;
        let y = 1;
        const style = { align: 'left', font: '0.6 monospace', color: '#00ff88', opacity: 0.8 };
        const warnStyle = { align: 'left', font: '0.6 monospace', color: '#ff4444', opacity: 0.9 };
        const allyStyle = { align: 'left', font: '0.6 monospace', color: '#38bdf8', opacity: 0.8 };

        for (const line of lines) {
            const isWarn = line.startsWith('THREATS') || line.startsWith('SAFE MODE');
            const isAlly = line.startsWith('ALLIES');
            vis.text(line, x, y, isWarn ? warnStyle : isAlly ? allyStyle : style);
            y += 0.8;
        }

        for (const c of creeps) {
            if (c.room.name !== room.name) continue;
            vis.text(c.memory.role || '?', c.pos.x, c.pos.y - 0.5, {
                font: '0.4 monospace', color: '#aaaaaa', opacity: 0.6
            });
        }
    }
};
