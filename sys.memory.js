/**
 * Module: sys.memory
 * Responsibility: Purges stale memory entries for creeps that no longer exist.
 * How to use: Call run() once at the start of every tick in main.
 */
const KNOWN_KEYS = new Set([
    'creeps', 'rooms', 'spawns', 'flags', 'powerCreeps',
    'claimerTarget', 'claimerQuota',
    'raidTarget', 'raidQuota',
    'remoteRoom', 'remoteMiners', 'remoteHaulers',
    'maintainRoom',
    'settlerRoom', 'settlerQuota',
    'player', 'protege',
    'helpAlly',
    '_telemetryRequest', 'telemetry',
    'intel',
    'allies', 'allyRooms', 'allyRoom',
    'respawnBoost',
    '_spawnStats',
    '_remoteDelivered',
    '_e6Active',
    'scoutLog'
]);

module.exports = {
    run() {
        for (const name in Memory.creeps) {
            if (!Game.creeps[name]) {
                delete Memory.creeps[name];
            }
        }

        // Purge unknown top-level keys every 100 ticks
        if (Game.time % 100 === 0) {
            for (const key in Memory) {
                if (!KNOWN_KEYS.has(key)) {
                    console.log(`[sys.memory] Purging unknown Memory key: ${key}`);
                    delete Memory[key];
                }
            }
        }
    }
};