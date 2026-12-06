/**
 * Module: sys.tower
 * Responsibility: Automates Tower defense, heals damaged creeps, repairs critical decay, and triggers Safe Mode against dangerous intruders.
 * How to use: Pass a Room object into run(room) each tick.
 */
const config = require('config');
const audio  = require('sys.audio');

module.exports = {
    run(room) {
        if (!room) return;

        const hostiles = room.find(FIND_HOSTILE_CREEPS, {
            filter: (c) => !config.allies.includes(c.owner.username)
        });

        const towers = room.find(FIND_MY_STRUCTURES, {
            filter: (s) => s.structureType === STRUCTURE_TOWER
        });

        const dangerousHostiles = hostiles.filter((c) =>
            c.body.some((p) =>
                p.type === ATTACK ||
                p.type === RANGED_ATTACK ||
                p.type === WORK ||
                p.type === CLAIM
            )
        );

        if (dangerousHostiles.length > 0 && room.controller && room.controller.my) {
            const CRITICAL_TYPES = [STRUCTURE_SPAWN, STRUCTURE_TOWER, STRUCTURE_EXTENSION];
            const criticalDamaged = room.find(FIND_MY_STRUCTURES, {
                filter: (s) => CRITICAL_TYPES.includes(s.structureType) && s.hits < s.hitsMax
            }).length > 0;

            const hasClaimThreat = dangerousHostiles.some(c =>
                c.body.some(p => p.hits > 0 && p.type === CLAIM)
            );

            if ((towers.length === 0 || criticalDamaged || hasClaimThreat) &&
                room.controller.safeModeAvailable > 0 &&
                !room.controller.safeMode &&
                !room.controller.safeModeCooldown &&
                !room.controller.upgradeBlocked) {
                if (room.controller.activateSafeMode() === OK) {
                    audio.queue('alert');
                }
            }
        }

        if (towers.length === 0) return;

        for (const tower of towers) {
            if (hostiles.length > 0) {
                const sorted = hostiles.slice().sort((a, b) => {
                    const aClaim = a.body.some(p => p.hits > 0 && p.type === CLAIM) ? 0 : 1;
                    const bClaim = b.body.some(p => p.hits > 0 && p.type === CLAIM) ? 0 : 1;
                    if (aClaim !== bClaim) return aClaim - bClaim;
                    const aHeal = a.body.some(p => p.hits > 0 && p.type === HEAL) ? 0 : 1;
                    const bHeal = b.body.some(p => p.hits > 0 && p.type === HEAL) ? 0 : 1;
                    if (aHeal !== bHeal) return aHeal - bHeal;
                    return tower.pos.getRangeTo(a) - tower.pos.getRangeTo(b);
                });
                // Walk the priority list; skip non-dangerous targets that
                // self-heal faster than all towers can damage them, but
                // continue to the next candidate rather than abandoning the
                // whole engagement.
                let target = null;
                for (const candidate of sorted) {
                    const isDangerous = candidate.body.some(p => p.hits > 0 &&
                        (p.type === ATTACK || p.type === RANGED_ATTACK || p.type === WORK || p.type === CLAIM));
                    if (isDangerous) { target = candidate; break; }
                    const healParts = candidate.body.filter(p => p.hits > 0 && p.type === HEAL).length;
                    const selfHeal = healParts * 12;
                    let totalDmg = 0;
                    for (const t of towers) {
                        const range = t.pos.getRangeTo(candidate);
                        totalDmg += range <= 5 ? 600 : range >= 20 ? 150 : 600 - 450 * (range - 5) / 15;
                    }
                    if (totalDmg > selfHeal) { target = candidate; break; }
                }
                if (!target) continue;
                if (tower.attack(target) === OK) {
                    audio.queue('alert');
                }
                continue;
            }

            const injured = tower.pos.findClosestByRange(FIND_CREEPS, {
                filter: (c) => (c.my || config.allies.includes(c.owner.username)) && c.hits < c.hitsMax
            });
            if (injured) {
                tower.heal(injured);
                continue;
            }

            if (tower.store[RESOURCE_ENERGY] > 500) {
                const critical = tower.pos.findClosestByRange(FIND_STRUCTURES, {
                    filter: (s) => (s.structureType === STRUCTURE_ROAD ||
                                    s.structureType === STRUCTURE_CONTAINER) &&
                                   s.hits < s.hitsMax * 0.5
                });
                if (critical) {
                    tower.repair(critical);
                }
            }
        }
    }
};