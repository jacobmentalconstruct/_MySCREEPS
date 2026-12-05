/**
 * Module: sys.audio
 * Responsibility: Counts game action events per tick up to patch voice limits and drives the hot-reloadable browser Web Audio synth.
 * How to use: Call queue(event) during the tick, flush() at the end of main.loop(), and toggle() (or global sfx()) to mute.
 */
const bank = require('audio.bank');

const SYNTH_BOOTSTRAP = `
<script>
(function() {
    if (document.body && !document.getElementById('screeps-sfx-toggle')) {
        const btn = document.createElement('button');
        btn.id = 'screeps-sfx-toggle';
        btn.textContent = 'SFX: ON';
        btn.style.cssText = 'position:fixed;bottom:48px;left:72px;z-index:99999;background:#1E1E2F;color:#5eead4;border:1px solid #5eead4;border-radius:0;padding:4px 8px;font:11px monospace;cursor:pointer;opacity:0.9;';
        btn.onclick = function() { if (window.screepsSfx) window.screepsSfx.toggle(); };
        document.body.appendChild(btn);
        document.addEventListener('click', function prime() {
            if (window.screepsSfx && !window.screepsSfx.muted) {
                window.screepsSfx.toggle();
                window.screepsSfx.toggle();
            }
            document.removeEventListener('click', prime);
        }, { once: true });
    }

    if (window.screepsSfx && window.screepsSfx.version === 2) return;

    const AC = window.AudioContext || window.webkitAudioContext;
    let ctx;
    let masterFilter;

    window.screepsSfx = {
        version: 2,
        muted: false,
        cfg: null,

        configure(cfg) {
            this.cfg = cfg;
            if (masterFilter && cfg && cfg.filterCutoff) {
                masterFilter.frequency.value = cfg.filterCutoff;
            }
        },

        toggle() {
            this.muted = !this.muted;
            if (!this.muted && AC) {
                if (!ctx) {
                    ctx = new AC();
                    masterFilter = ctx.createBiquadFilter();
                    masterFilter.type = 'lowpass';
                    masterFilter.frequency.value = (this.cfg && this.cfg.filterCutoff) || 1200;
                    masterFilter.Q.value = 0.7;
                    masterFilter.connect(ctx.destination);
                }
                if (ctx.state === 'suspended') {
                    ctx.resume().catch(() => {});
                }
            }
            const btn = document.getElementById('screeps-sfx-toggle');
            if (btn) {
                btn.textContent = this.muted ? 'SFX: OFF' : 'SFX: ON';
                btn.style.color = this.muted ? '#888' : '#5eead4';
                btn.style.borderColor = this.muted ? '#555' : '#5eead4';
            }
        },

        playVoice(k, voiceIndex) {
            if (this.muted || !this.cfg || !AC) return;
            const patch = this.cfg.sounds && this.cfg.sounds[k];
            if (!patch || !patch.enabled || !patch.notes) return;

            if (!ctx) {
                ctx = new AC();
                masterFilter = ctx.createBiquadFilter();
                masterFilter.type = 'lowpass';
                masterFilter.frequency.value = this.cfg.filterCutoff || 1200;
                masterFilter.Q.value = 0.7;
                masterFilter.connect(ctx.destination);
            }

            if (ctx.state === 'suspended') {
                ctx.resume().catch(() => {});
            }

            const jitter = patch.pitchJitter || 0;
            const randDrift = jitter > 0 ? 1 + (Math.random() * 2 - 1) * jitter : 1;

            // Alternate pitch up/down and stereo pan left/right for concurrent instances
            const sign = voiceIndex === 0 ? 0 : (voiceIndex % 2 === 1 ? 1 : -1);
            const tier = Math.ceil(voiceIndex / 2);
            const instanceShift = 1 + sign * tier * (patch.instanceDetune || 0);
            const pitchMult = randDrift * instanceShift;

            const masterVol = this.cfg.masterVolume !== undefined ? this.cfg.masterVolume : 0.06;
            const peak = Math.max(0.001, masterVol * (patch.gain || 0.5));

            let panner = null;
            if (ctx.createStereoPanner && voiceIndex > 0) {
                panner = ctx.createStereoPanner();
                panner.pan.value = Math.max(-0.7, Math.min(0.7, sign * 0.35 * tier));
                panner.connect(masterFilter);
            }
            const dest = panner || masterFilter;

            let offset = 0;
            patch.notes.forEach(([f1, f2, dur]) => {
                const o = ctx.createOscillator();
                const g = ctx.createGain();
                const t = ctx.currentTime + offset;

                o.type = patch.wave || 'sine';
                o.frequency.setValueAtTime(Math.max(20, f1 * pitchMult), t);
                o.frequency.exponentialRampToValueAtTime(Math.max(20, f2 * pitchMult), t + dur);

                const attack = Math.min(0.008, dur * 0.25);
                g.gain.setValueAtTime(0.0001, t);
                g.gain.linearRampToValueAtTime(peak, t + attack);
                g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

                o.connect(g);
                g.connect(dest);

                o.start(t);
                o.stop(t + dur + 0.005);

                offset += dur * 0.92;
            });
        },

        playBatch(entries) {
            const stagger = (this.cfg && this.cfg.staggerMs) || 50;
            let slot = 0;
            entries.forEach(([k, count]) => {
                for (let v = 0; v < count; v++) {
                    const delay = slot * stagger;
                    slot++;
                    setTimeout(() => this.playVoice(k, v), delay);
                }
            });
        }
    };
})();
</script>
`.replace(/\r?\n/g, '');

const tickCounts = new Map();
let lastCfgJson = null;

function isEnabled() {
    return Memory.audio !== false;
}

module.exports = {
    toggle() {
        Memory.audio = !isEnabled();
        if (!Memory.audio) {
            tickCounts.clear();
        }
        console.log('[sys.audio] ' + (Memory.audio ? 'ON' : 'OFF'));
        return Memory.audio;
    },

    queue(event) {
        if (!isEnabled()) return;
        const patch = bank.sounds && bank.sounds[event];
        if (!patch || !patch.enabled) return;

        const max = patch.maxVoices || 1;
        const current = tickCounts.get(event) || 0;
        if (current < max) {
            tickCounts.set(event, current + 1);
        }
    },

    flush() {
        if (!isEnabled() || tickCounts.size === 0) return;

        const payload = JSON.stringify(Array.from(tickCounts.entries()));
        const cfgPayload = JSON.stringify(bank);
        tickCounts.clear();

        if (typeof console.logUnsafe !== 'function') {
            if (Game.time % 100 === 0) {
                console.log('[sys.audio] logUnsafe unavailable.');
            }
            return;
        }

        let cfgScript = '';
        if (cfgPayload !== lastCfgJson) {
            lastCfgJson = cfgPayload;
            cfgScript = 'window.screepsSfx.configure(' + cfgPayload + ');';
        }

        console.logUnsafe(
            SYNTH_BOOTSTRAP +
            '<script>if(window.screepsSfx){' +
            cfgScript +
            'window.screepsSfx.playBatch(' +
            payload +
            ');}</script>'
        );
    }
};