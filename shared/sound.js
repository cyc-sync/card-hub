((root, factory) => {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CardHubSound = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const SHARED_SOUND_KEY = 'card_hub_sound_v1';
  let ctx = null;
  let enabled = (() => {
    try { return localStorage.getItem(SHARED_SOUND_KEY) !== '0'; } catch (e) { return true; }
  })();

  function ensure() {
    if (!enabled) return null;
    if (!ctx && typeof window !== 'undefined') {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) ctx = new AC();
    }
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function tone(freq, dur, type = 'sine', gainVal = 0.08, delay = 0) {
    const c = ensure();
    if (!c) return;
    const t = c.currentTime + delay;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gainVal, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  return {
    SHARED_SOUND_KEY,
    setEnabled(v) {
      enabled = !!v;
      try { localStorage.setItem(SHARED_SOUND_KEY, enabled ? '1' : '0'); } catch (e) {}
      if (!enabled && ctx && ctx.state === 'running') ctx.suspend().catch(() => {});
    },
    syncFromStorage() {
      try { enabled = localStorage.getItem(SHARED_SOUND_KEY) !== '0'; } catch (e) {}
      return enabled;
    },
    suspend() {
      if (ctx && ctx.state === 'running') ctx.suspend().catch(() => {});
    },
    isEnabled() {
      return enabled;
    },
    select() { tone(520, 0.045, 'triangle', 0.05); },
    turn() {
      tone(620, 0.06, 'sine', 0.045, 0);
      tone(784, 0.08, 'sine', 0.045, 0.065);
    },
    play() {
      tone(290, 0.06, 'triangle', 0.085, 0);
      tone(430, 0.05, 'sine', 0.058, 0.03);
    },
    pass() { tone(190, 0.08, 'sine', 0.05); },
    bomb() {
      tone(110, 0.28, 'sawtooth', 0.14, 0);
      tone(75, 0.35, 'square', 0.12, 0.06);
      tone(520, 0.18, 'triangle', 0.08, 0.12);
    },
    bid() {
      tone(523, 0.08, 'triangle', 0.09, 0);
      tone(659, 0.12, 'triangle', 0.09, 0.07);
    },
    ruff() {
      tone(130, 0.22, 'sawtooth', 0.11, 0);
      tone(480, 0.16, 'triangle', 0.08, 0.06);
    },
    score() {
      tone(660, 0.09, 'sine', 0.08, 0);
      tone(880, 0.12, 'triangle', 0.08, 0.06);
    },
    error() { tone(180, 0.12, 'sawtooth', 0.07, 0); },
    win() {
      [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, 'triangle', 0.09, i * 0.09));
    },
    lose() {
      [392, 349, 311, 261].forEach((f, i) => tone(f, 0.22, 'sine', 0.07, i * 0.1));
    }
  };
});
