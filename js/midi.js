/* MIDI connection: finds the piano, parses messages, notices dropouts. */
(function () {
  'use strict';
  const PIANO = /fp[\s-]?\d+|roland/i;
  const IGNORE = /session|network|typing|virtual|through/i;

  class MidiLink {
    constructor(handlers) {
      this.h = handlers; // onMessage(data), onState(), onLost()
      this.access = null; this.input = null; this.output = null;
      this.wantIn = ''; this.wantOut = '';
      this.lastAlive = 0; this.aliveCount = 0;
      this.busy = null;
    }
    list(kind) {
      if (!this.access) return [];
      const out = [];
      this.access[kind].forEach((p) => { if (p.state !== 'disconnected') out.push(p); });
      return out;
    }
    choose(ports, wanted) {
      return ports.find((p) => p.id === wanted)
        || ports.find((p) => PIANO.test((p.name || '') + ' ' + (p.manufacturer || '')))
        || ports.find((p) => !IGNORE.test(p.name || '')) || null;
    }
    connect() {
      if (!this.busy) this.busy = this._connect().finally(() => { this.busy = null; });
      return this.busy;
    }
    async _connect() {
      if (!navigator.requestMIDIAccess) throw new Error('NO_WEB_MIDI');
      if (this.access) this.access.onstatechange = null;
      this.detach();
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      this.access.onstatechange = () => this.refresh();
      this.refresh();
    }
    detach() {
      if (this.input) this.input.onmidimessage = null;
      this.input = null; this.aliveCount = 0;
    }
    refresh() {
      const nextIn = this.choose(this.list('inputs'), this.wantIn);
      const nextOut = this.choose(this.list('outputs'), this.wantOut);
      const changed = nextIn !== this.input || nextOut !== this.output;
      if (nextIn !== this.input) {
        const had = !!this.input;
        this.detach();
        if (had) this.h.onLost();
        this.input = nextIn;
        if (nextIn) nextIn.onmidimessage = (e) => this.receive(e.data);
      }
      this.output = nextOut;
      this.h.onState(changed);
    }
    receive(data) {
      this.lastAlive = performance.now();
      // Normally one message per event; tolerate several packed together.
      for (let i = 0; i < data.length;) {
        const s = data[i];
        if (s < 0x80) { i++; continue; }
        if (s >= 0xf8) { if (s === 0xfe) this.aliveCount++; i++; continue; }
        if (s >= 0xf0) { i++; continue; }
        const len = (s & 0xe0) === 0xc0 ? 2 : 3;
        if (i + len <= data.length) this.h.onMessage([s, data[i + 1], len === 3 ? data[i + 2] : 0]);
        i += len;
      }
    }
    // Called every second. Some apps do not announce Bluetooth drops, so poll.
    // Active Sensing, when the piano sends it, reveals silent drops too.
    watch() {
      if (!this.access) return;
      const gone = this.input && this.input.state === 'disconnected';
      if (gone || !this.input || !this.output) this.refresh();
      if (this.aliveCount > 10 && performance.now() - this.lastAlive > 2500) {
        this.aliveCount = 0; this.h.onLost();
      }
    }
    send(bytes) {
      if (!this.output) return false;
      try { this.output.send(bytes); return true; } catch (e) { return false; }
    }
  }
  window.MidiLink = MidiLink;
})();
