/**
 * Module: audio.bank
 * Responsibility: Declarative sound patch table controlling volume, filter warmth, multi-note motifs, and per-instance variance.
 * How to use: Edit values freely and commit; sys.audio automatically hot-reloads changes into the browser client.
 */
module.exports = {
    masterVolume: 0.1,
    filterCutoff: 1200, // Low-pass filter in Hz (lower = warmer/softer, higher = brighter)
    staggerMs: 52,      // Delay between concurrent voices on the same tick

    sounds: {
        step: {
            enabled: true,
            notes: [[105, 48, 0.032]],
            wave: 'sine',
            gain: 0.28,
            pitchJitter: 0.16,
            maxVoices: 3,
            instanceDetune: 0.08
        },
        harvest: {
            enabled: true,
            notes: [[240, 320, 0.055]],
            wave: 'sine',
            gain: 0.42,
            pitchJitter: 0.07,
            maxVoices: 2,
            instanceDetune: 0.12 // Two miners harmonize a ~whole-step apart when striking together
        },
        build: {
            enabled: true,
            notes: [
                [360, 440, 0.045],
                [480, 560, 0.055]
            ],
            wave: 'triangle',
            gain: 0.45,
            pitchJitter: 0.05,
            maxVoices: 2,
            instanceDetune: 0.06
        },
        upgrade: {
            enabled: true,
            notes: [
                [330, 330, 0.065],
                [440, 440, 0.065],
                [659, 698, 0.140]
            ],
            wave: 'sine',
            gain: 0.65,
            pitchJitter: 0.02,
            maxVoices: 1,
            instanceDetune: 0.00
        },
        spawn: {
            enabled: true,
            notes: [
                [392, 392, 0.080],
                [587, 659, 0.160]
            ],
            wave: 'triangle',
            gain: 0.75,
            pitchJitter: 0.00,
            maxVoices: 1,
            instanceDetune: 0.00
        },
        alert: {
            enabled: true,
            notes: [
                [210, 140, 0.130],
                [195, 125, 0.170]
            ],
            wave: 'triangle',
            gain: 0.90,
            pitchJitter: 0.00,
            maxVoices: 1,
            instanceDetune: 0.00
        }
    }
};