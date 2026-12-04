/**
 * Module: audio.bank
 * Responsibility: Declarative sound patch table tuned to a pentatonic harmonic palette with stereo instance separation.
 * How to use: Edit values freely and commit; sys.audio automatically hot-reloads changes into the browser client.
 */
module.exports = {
    masterVolume: 0.05,
    filterCutoff: 1100,
    staggerMs: 80,

    sounds: {
        harvest: {
            enabled: true,
            notes: [[220.00, 293.66, 0.090]],
            wave: 'sine',
            gain: 0.30,
            pitchJitter: 0.06,
            maxVoices: 2,
            instanceDetune: 0.20
        },
        build: {
            enabled: true,
            notes: [
                [329.63, 392.00, 0.055],
                [493.88, 523.25, 0.080]
            ],
            wave: 'sine',
            gain: 0.32,
            pitchJitter: 0.04,
            maxVoices: 2,
            instanceDetune: 0.18
        },
        upgrade: {
            enabled: true,
            notes: [
                [440.00, 440.00, 0.070],
                [523.25, 523.25, 0.070],
                [659.25, 659.25, 0.080],
                [783.99, 800.00, 0.180]
            ],
            wave: 'sine',
            gain: 0.40,
            pitchJitter: 0.02,
            maxVoices: 1,
            instanceDetune: 0.00
        },
        spawn: {
            enabled: true,
            notes: [
                [261.63, 261.63, 0.090],
                [392.00, 392.00, 0.100],
                [523.25, 532.00, 0.220]
            ],
            wave: 'sine',
            gain: 0.50,
            pitchJitter: 0.00,
            maxVoices: 1,
            instanceDetune: 0.00
        },
        alert: {
            enabled: true,
            notes: [
                [174.61, 123.47, 0.160],
                [164.81, 110.00, 0.200]
            ],
            wave: 'sawtooth',
            gain: 0.45,
            pitchJitter: 0.00,
            maxVoices: 1,
            instanceDetune: 0.00
        }
    }
};