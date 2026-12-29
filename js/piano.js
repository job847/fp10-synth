/* Piano Speaker Mode: plays the FP-10's own GM2 sounds on MIDI channel 1. */
(function () {
  'use strict';
  const CH = 0;        // channel 1
  const TONE_CH = 3;   // channel 4 = the tone selected on the piano

  // Checked against Roland's MIDI Implementation v1.03 (LX/HP/KF-10/GP/DP/RP102/FP-10).
  // pc is the raw 0-127 value sent; Roland's printed list counts from 1.
  // The same document lists Local On/Off as "not recognized", and gives
  // 100 as the initial value of channel volume.
  const TONES = [
    { id: 'brass', name: 'Synth Brass', msb: 121, lsb: 0, pc: 62 },
    { id: 'pad', name: 'Warm Pad', msb: 121, lsb: 0, pc: 89 },
    { id: 'strings', name: 'Strings', msb: 121, lsb: 0, pc: 48 },
    { id: 'ep', name: 'Electric Piano', msb: 121, lsb: 0, pc: 4 },
    { id: 'lead', name: 'Synth Lead', msb: 121, lsb: 0, pc: 81 }
  ];

  class PianoOut {
    constructor(send) { this.send = send; this.on = new Set(); this.tone = TONES[0]; this.volume = 100; }
    cc(ch, num, val) { return this.send([0xb0 | ch, num, val]); }
    select(tone) {
      this.tone = tone;
      this.release();
      this.cc(CH, 0, tone.msb);
      this.cc(CH, 32, tone.lsb);
      const ok = this.send([0xc0 | CH, tone.pc]);
      this.cc(CH, 7, this.volume);
      return ok;
    }
    setVolume(v) { this.volume = v; this.cc(CH, 7, v); }
    noteOn(n, v) {
      if (this.on.has(n)) this.send([0x80 | CH, n, 64]);
      this.on.add(n); this.send([0x90 | CH, n, v]);
    }
    noteOff(n) { if (this.on.delete(n)) this.send([0x80 | CH, n, 64]); }
    pedal(v) { this.cc(CH, 64, v); }
    release() {
      this.on.forEach((n) => this.send([0x80 | CH, n, 64]));
      this.on.clear();
      this.cc(CH, 64, 0);
    }
    panic() {
      this.release();
      for (const ch of [CH, TONE_CH]) { this.cc(ch, 64, 0); this.cc(ch, 123, 0); this.cc(ch, 120, 0); }
    }
    localControl(on) {
      let ok = true;
      for (let ch = 0; ch < 16; ch++) ok = this.cc(ch, 122, on ? 127 : 0) && ok;
      return ok;
    }
    // Changes the tone the keys themselves play, if the piano accepts it.
    selectOwnTone(tone) {
      this.tone = tone; this.ownToneChanged = true;
      this.cc(TONE_CH, 0, tone.msb); this.cc(TONE_CH, 32, tone.lsb);
      return this.send([0xc0 | TONE_CH, tone.pc]);
    }
    toneVolume(v) { return this.cc(TONE_CH, 7, v); }
    restore() {
      this.panic();
      const a = this.localControl(true);
      if (this.ownToneChanged) { // back to the FP-10's Grand Piano 1
        this.cc(TONE_CH, 0, 0); this.cc(TONE_CH, 32, 68); this.send([0xc0 | TONE_CH, 0]);
        this.ownToneChanged = false;
      }
      return this.toneVolume(100) && a;
    }
  }
  PianoOut.TONES = TONES;

  /* Tells real key presses from the piano echoing back what we just sent. */
  class LoopGuard {
    constructor() { this.held = new Map(); this.last = new Map(); this.recent = []; }
    reset() { this.held.clear(); this.last.clear(); this.recent = []; }
    // returns 'ok', 'echo' or 'loop'
    noteOn(note, vel, now) {
      const since = this.held.get(note);
      // A key already down cannot be struck again; after 0.5 s assume a lost note-off.
      if (since !== undefined && now - since < 500) return 'echo';
      const l = this.last.get(note);
      if (l && l.vel === vel && now - l.t < 80) return 'echo';
      this.recent = this.recent.filter((r) => now - r.t < 2000);
      this.recent.push({ note, vel, t: now });
      this.held.set(note, now); this.last.set(note, { vel, t: now });
      if (this.recent.filter((r) => r.note === note && r.vel === vel).length >= 9) return 'loop';
      return 'ok';
    }
    noteOff(note) { return this.held.delete(note); }
  }
  window.PianoOut = PianoOut;
  window.LoopGuard = LoopGuard;
})();
