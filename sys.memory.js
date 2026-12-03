/**
 * Module: sys.memory
 * Responsibility: Purges stale memory entries for creeps that no longer exist.
 * How to use: Call run() once at the start of every tick in main.
 */
module.exports = {
    run() {
        for (const name in Memory.creeps) {
            if (!Game.creeps[name]) {
                delete Memory.creeps[name];
            }
        }
    }
};