/* Phone synth: native Web Audio nodes, capped voices, limiter. */
(function () {
  'use strict';
  const MAX_VOICES = 32;
  const MAX_HOLD_SECONDS = 90; // safety net if a note-off never arrives

  // Envelope whose current value is computed here, so it can be interrupted
  // without clicks in every browser (no cancelAndHoldAtTime needed).
  class Env {
    constructor(param, t, start, peak, sustain, attack, decayTau) {
      Object.assign(this, { param, t, start, peak, sustain, attack, decayTau });
      param.setValueAtTime(start, t);
      param.linearRampToValueAtTime(peak, t + attack);
      param.setTargetAtTime(sustain, t + attack, decayTau);
    }
    valueAt(now) {
      const x = now - this.t;
      if (this.rel) return this.rel.to + (this.rel.from - this.rel.to) * Math.exp(-(now - this.rel.t) / this.rel.tau);
      if (x <= 0) return this.start;
      if (x < this.attack) return this.start + (this.peak - this.start) * (x / this.attack);
      return this.sustain + (this.peak - this.sustain) * Math.exp(-(x - this.attack) / this.decayTau);
    }
    glideTo(to, now, tau) {
      const from = this.valueAt(now);
      this.param.cancelScheduledValues(now);
      this.param.setValueAtTime(from, now);
      this.param.setTargetAtTime(to, now, tau);
      this.rel = { from, to, t: now, tau };
    }
  }

  class Synth {
    constructor(ctx) {
      this.ctx = ctx;
      this.voices = new Set();
      this.pedal = false;

      this.bus = ctx.createGain();
      this.bus.gain.value = 0.2;
      // Built-in ensemble effect belonging to this one sound.
      const mix = ctx.createGain();
      const dry = ctx.createGain(); dry.gain.value = 0.75;
      this.bus.connect(dry).connect(mix);
      [[-0.8, 0.011, 0.53], [0.8, 0.016, 0.71]].forEach(([pan, delay, rate]) => {
        const d = ctx.createDelay(0.05); d.delayTime.value = delay;
        const lfo = ctx.createOscillator(); lfo.frequency.value = rate;
        const depth = ctx.createGain(); depth.gain.value = 0.0022;
        lfo.connect(depth).connect(d.delayTime); lfo.start();
        const wet = ctx.createGain(); wet.gain.value = 0.45;
        this.bus.connect(d).connect(wet);
        if (ctx.createStereoPanner) {
          const p = ctx.createStereoPanner(); p.pan.value = pan;
          wet.connect(p).connect(mix);
        } else wet.connect(mix);
      });

      this.master = ctx.createGain();
      this.mute = ctx.createGain();
      const lim = ctx.createDynamicsCompressor();
      lim.threshold.value = -8; lim.knee.value = 4; lim.ratio.value = 20;
      lim.attack.value = 0.002; lim.release.value = 0.18;
      // Catches the few peaks the limiter is too slow for.
      const clip = ctx.createWaveShaper();
      const curve = new Float32Array(2049);
      for (let i = 0; i < curve.length; i++) {
        const x = (i / 1024) - 1, a = Math.abs(x);
        curve[i] = Math.sign(x) * (a < 0.7 ? a : 0.7 + 0.25 * Math.tanh((a - 0.7) / 0.25));
      }
      clip.curve = curve;
      mix.connect(this.master).connect(lim).connect(clip).connect(this.mute).connect(ctx.destination);
      this.setVolume(0.8);
    }

    setVolume(v) { this.master.gain.setTargetAtTime(v * v * 1.4, this.ctx.currentTime, 0.02); }
    setMuted(m) { this.mute.gain.setTargetAtTime(m ? 0 : 1, this.ctx.currentTime, 0.01); }

    noteOn(note, velocity) {
      const ctx = this.ctx, t = ctx.currentTime;
      for (const v of this.voices) if (v.note === note && !v.dying) this.kill(v, 0.02);
      this.makeRoom();

      const vel = Math.max(1, velocity) / 127;
      const freq = 440 * Math.pow(2, (note - 69) / 12);
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass'; filter.Q.value = 1.5;
      const amp = ctx.createGain();
      filter.connect(amp).connect(this.bus);

      const oscs = [['sawtooth', 1, -7, 0.5], ['sawtooth', 1, 7, 0.5], ['triangle', 0.5, 0, 0.35]]
        .map(([type, ratio, cents, level]) => {
          const o = ctx.createOscillator(); o.type = type;
          o.frequency.value = freq * ratio; o.detune.value = cents;
          const g = ctx.createGain(); g.gain.value = level;
          o.connect(g).connect(filter); o.start(t);
          return o;
        });

      const top = ctx.sampleRate * 0.42;
      const cut = (m) => Math.min(top, freq * m + 150);
      const level = (0.12 + 0.88 * Math.pow(vel, 1.6)) * (note > 84 ? 0.7 : 1);
      const voice = {
        note, oscs, filter, amp, t, held: true, dying: false,
        aEnv: new Env(amp.gain, t, 0, level, level * 0.62, 0.006, 0.7),
        fEnv: new Env(filter.frequency, t, cut(1 + 1.5 * vel), cut(2 + 11 * vel), cut(1.6 + 3 * vel), 0.035, 0.35)
      };
      oscs[0].onended = () => {
        oscs.forEach((o) => o.disconnect()); filter.disconnect(); amp.disconnect();
        this.voices.delete(voice);
      };
      this.voices.add(voice);
    }

    noteOff(note) {
      for (const v of this.voices) {
        if (v.note !== note || !v.held) continue;
        v.held = false;
        if (!this.pedal) this.kill(v, 0.09);
      }
    }

    setPedal(down) {
      this.pedal = down;
      if (!down) for (const v of this.voices) if (!v.held && !v.dying) this.kill(v, 0.09);
    }

    allOff() {
      this.pedal = false;
      for (const v of this.voices) { v.held = false; this.kill(v, 0.012); }
    }

    sweep() {
      const now = this.ctx.currentTime;
      for (const v of this.voices) if (!v.dying && now - v.t > MAX_HOLD_SECONDS) this.kill(v, 0.3);
    }

    kill(v, tau) {
      const now = this.ctx.currentTime;
      if (v.dying && v.tau <= tau) return;
      v.dying = true; v.held = false; v.tau = tau;
      v.aEnv.glideTo(0, now, tau);
      const end = now + tau * 8;
      v.oscs.forEach((o) => { try { o.stop(end); } catch (e) { /* already ended */ } });
    }

    // Steal quietest candidates first: fading, then pedal-held, then oldest key.
    makeRoom() {
      const live = [...this.voices].filter((v) => !(v.dying && v.tau <= 0.02));
      if (live.length < MAX_VOICES) return;
      const rank = (v) => (v.dying ? 0 : v.held ? 2 : 1);
      live.sort((a, b) => rank(a) - rank(b) || a.t - b.t);
      this.kill(live[0], 0.004);
    }
  }
  window.Synth = Synth;
  window.Synth.MAX_VOICES = MAX_VOICES;
})();
