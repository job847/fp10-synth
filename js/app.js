(function () {
  'use strict';
  const VERSION = 'v1';
  const $ = (id) => document.getElementById(id);
  const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  const noteName = (n) => NAMES[n % 12] + (Math.floor(n / 12) - 1);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('fp10.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('fp10.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  };

  // mode: 'phone' = phone makes the sound, 'piano' = notes are sent back to the
  // piano, 'direct' = Test C, nothing is played or sent; the keys change tone.
  let ctx = null, synth = null, started = false, mode = 'phone', wake = null, pianoTouched = false;
  const log = [];
  function addLog(line) {
    log.push(new Date().toTimeString().slice(0, 8) + '  ' + line);
    if (log.length > 150) log.shift();
    if ($('diag').open) $('log').textContent = log.slice(-40).join('\n');
  }
  window.addEventListener('error', (e) => addLog('ERROR ' + e.message));
  window.addEventListener('unhandledrejection', (e) => addLog('ERROR ' + (e.reason && e.reason.message || e.reason)));

  const hex = (b) => Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join(' ');
  const piano = new PianoOut((bytes) => {
    const ok = link.send(bytes);
    addLog((ok ? 'OUT ' : 'OUT failed ') + hex(bytes));
    return ok;
  });
  const guard = new LoopGuard();
  const link = new MidiLink({ onMessage, onState, onLost });

  /* ---------- notes ---------- */
  function play(note, vel) {
    if (mode === 'piano') piano.noteOn(note, vel);
    else if (mode === 'phone' && synth) synth.noteOn(note, vel);
  }
  function stop(note) {
    if (mode === 'piano') piano.noteOff(note);
    else if (synth) synth.noteOff(note);
  }
  function pedal(value) {
    if (mode === 'piano') piano.pedal(value);
    else if (mode === 'phone' && synth) synth.setPedal(value >= 64);
    $('pedal').classList.toggle('on', value >= 64);
  }
  function onMessage([status, a, b]) {
    const type = status & 0xf0, ch = (status & 0x0f) + 1;
    addLog('IN  ' + hex([status, a, b]));
    if (type === 0x90 && b > 0) {
      const verdict = guard.noteOn(a, b, performance.now());
      if (verdict === 'echo') { addLog('ignored echo of ' + noteName(a)); return; }
      if (verdict === 'loop' && mode === 'piano') {
        setMode('phone');
        say('A feedback loop was detected, so I switched back to Phone mode.', true);
        return;
      }
      showNote(a, b, ch); play(a, b);
    } else if (type === 0x80 || type === 0x90) {
      if (guard.noteOff(a)) stop(a);
    } else if (type === 0xb0 && a === 64) {
      if (b !== lastPedal) { lastPedal = b; pedal(b); }
    }
  }
  let lastPedal = 0;
  function showNote(n, vel, src) {
    $('note').textContent = noteName(n);
    $('noteInfo').textContent = typeof src === 'number'
      ? 'Piano key, velocity ' + vel + ', channel ' + src
      : 'On-screen key, velocity ' + vel;
    $('velBar').style.transform = 'scaleX(' + vel / 127 + ')';
  }
  function stopAll() {
    if (synth) synth.allOff();
    guard.reset(); lastPedal = 0;
    $('pedal').classList.remove('on');
    document.querySelectorAll('.key.down').forEach((k) => k.classList.remove('down'));
    pointers.clear();
    if (mode === 'piano' || pianoTouched) piano.panic();
  }
  function onLost() {
    stopAll();
    addLog('piano connection lost, notes stopped');
    say('Lost the piano, so all notes were stopped. Check Bluetooth, then tap Reconnect.', true);
  }

  /* ---------- connection ---------- */
  let hadPiano = false;
  function onState(changed) {
    const i = link.input, o = link.output;
    if (changed) {
      addLog('ports in=[' + link.list('inputs').map((p) => p.name).join(', ') + '] out=[' + link.list('outputs').map((p) => p.name).join(', ') + ']');
      if (o) {
        // Clears notes left ringing in the piano if Bluetooth dropped mid-chord.
        if (mode === 'piano') { piano.panic(); piano.select(piano.tone); }
      }
      if (i && hadPiano === false) say(''); 
      hadPiano = !!i;
      fillPorts();
    }
    $('conn').textContent = i ? 'Connected' : 'No piano found';
    $('connLamp').className = 'lamp ' + (i ? 'good' : 'bad');
    $('connInfo').textContent = i
      ? (i.name || 'MIDI device') + (o ? '' : ' (can receive notes, but cannot send to it)')
      : 'Connect the FP-10 in this app’s Bluetooth MIDI settings, then tap Reconnect.';
  }
  function fillPorts() {
    [['inputs', 'inSel', link.input], ['outputs', 'outSel', link.output]].forEach(([kind, id, cur]) => {
      const sel = $(id); sel.textContent = '';
      const ports = link.list(kind);
      if (!ports.length) sel.add(new Option('None found', ''));
      ports.forEach((p) => sel.add(new Option(p.name || p.id, p.id, false, p === cur)));
    });
  }
  async function connect() {
    $('conn').textContent = 'Connecting…'; $('connLamp').className = 'lamp wait';
    try { await link.connect(); } catch (e) {
      addLog('MIDI error: ' + e.message);
      $('connLamp').className = 'lamp bad';
      if (e.message === 'NO_WEB_MIDI') {
        $('conn').textContent = 'No MIDI in this browser';
        $('connInfo').textContent = 'Open this page in the MIDIWeb Browser app. The on-screen keys still work here.';
      } else {
        $('conn').textContent = 'MIDI not allowed';
        $('connInfo').textContent = 'Tap Reconnect and choose Allow. (' + e.message + ')';
      }
    }
  }

  /* ---------- start, audio, screen ---------- */
  function unlockAudio() {
    if (!ctx) {
      // Play through the speaker even when the iPhone's silent switch is on.
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* optional */ }
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = new AC({ latencyHint: 'interactive' });
      synth = new Synth(ctx);
      synth.setVolume($('vol').value / 100);
      synth.setMuted(mode !== 'phone');
      ctx.onstatechange = showAudio;
    }
    if (ctx.state !== 'running') ctx.resume().then(showAudio, () => {});
    showAudio();
  }
  function showAudio() {
    const on = ctx.state === 'running';
    $('audioLamp').className = 'lamp ' + (on ? 'good' : 'wait');
    $('audio').textContent = on ? 'Audio on' : 'Audio paused, tap anywhere';
  }
  async function keepAwake() {
    if (!navigator.wakeLock) { $('wake').textContent = 'Screen may sleep'; return; }
    try {
      wake = await navigator.wakeLock.request('screen');
      $('wake').textContent = 'Screen stays on'; $('wakeLamp').className = 'lamp good';
      wake.addEventListener('release', () => { $('wake').textContent = 'Screen may sleep'; $('wakeLamp').className = 'lamp'; });
    } catch (e) { $('wake').textContent = 'Screen may sleep'; }
  }
  $('start').addEventListener('click', () => {
    unlockAudio(); // must happen directly inside the tap
    started = true;
    document.body.classList.add('started');
    addLog(VERSION + ' started, rate ' + ctx.sampleRate + ', latency ' + Math.round((ctx.baseLatency || 0) * 1000) + ' ms, ' + navigator.userAgent);
    keepAwake(); connect();
  });
  document.addEventListener('pointerup', () => { if (started && ctx.state !== 'running') unlockAudio(); });
  document.addEventListener('visibilitychange', () => {
    if (!started) return;
    if (document.hidden) stopAll();
    else { unlockAudio(); keepAwake(); link.watch(); }
  });
  window.addEventListener('pagehide', () => {
    if (!started) return;
    stopAll();
    if (pianoTouched) piano.restore(); // never leave the piano silent
  });
  setInterval(() => { if (started) { link.watch(); synth.sweep(); } }, 1000);

  /* ---------- output mode ---------- */
  function setMode(m) {
    stopAll();
    if (mode === 'direct' && m !== 'direct') piano.restore();
    mode = m;
    if (synth) synth.setMuted(m !== 'phone');
    document.body.dataset.mode = m === 'phone' ? 'phone' : 'piano';
    $('mPhone').setAttribute('aria-pressed', m === 'phone');
    $('mPiano').setAttribute('aria-pressed', m === 'piano');
    if (m === 'piano') {
      pianoTouched = true;
      const ok = piano.select(piano.tone);
      say(ok ? '' : 'I cannot send to the piano yet. Check the connection above.', !ok);
    } else say('');
  }
  $('mPhone').onclick = () => setMode('phone');
  $('mPiano').onclick = () => setMode('piano');

  PianoOut.TONES.forEach((t) => {
    const b = document.createElement('button');
    b.className = 'tone'; b.textContent = t.name;
    b.setAttribute('aria-pressed', t === piano.tone);
    b.onclick = () => {
      stopAll();
      const ok = mode === 'direct' ? piano.selectOwnTone(t) : piano.select(t);
      document.querySelectorAll('.tone').forEach((x) => x.setAttribute('aria-pressed', x === b));
      say(ok ? '' : 'I cannot send to the piano yet. Check the connection above.', !ok);
    };
    $('tones').append(b);
  });

  /* ---------- silence the piano's own tone ---------- */
  function test(fn, done) {
    return () => {
      const ok = fn();
      if (ok) pianoTouched = true;
      $('testMsg').textContent = ok ? done : 'Not sent: the piano is not connected for sending.';
    };
  }
  $('tLocal').onclick = test(() => piano.localControl(false), 'Test A sent. Play a key: is the normal piano tone gone?');
  $('tVol').onclick = test(() => piano.toneVolume(0), 'Test B sent. Play a key: is the normal piano tone gone?');
  $('tOwn').onclick = test(() => {
    if (!link.output) return false;
    setMode('direct');
    return piano.selectOwnTone(piano.tone);
  }, 'Test C sent. Play a key: do the keys themselves now play the chosen sound? You can pick other sounds above.');
  $('tRestore').onclick = test(() => {
    stopAll();
    if (mode === 'direct') setMode('phone');
    return piano.restore();
  }, 'Normal settings sent. The piano should sound as usual.');

  /* ---------- controls ---------- */
  function slider(id, out, key, def, apply) {
    const el = $(id); el.value = store.get(key, def); $(out).textContent = el.value;
    el.addEventListener('input', () => { $(out).textContent = el.value; apply(+el.value); store.set(key, +el.value); });
  }
  slider('vol', 'volOut', 'phoneVol', 80, (v) => synth && synth.setVolume(v / 100));
  slider('pvol', 'pvolOut', 'pianoVol', 100, (v) => piano.setVolume(v));
  piano.volume = +$('pvol').value;
  $('reconnect').onclick = () => { stopAll(); connect(); };
  $('panic').onclick = () => { stopAll(); say('All notes stopped.'); };
  $('inSel').onchange = (e) => { link.wantIn = e.target.value; link.refresh(); };
  $('outSel').onchange = (e) => { link.wantOut = e.target.value; link.refresh(); };
  let sayTimer;
  function say(text, bad) {
    clearTimeout(sayTimer);
    $('msg').textContent = text; $('msg').className = bad ? 'msg bad' : 'msg';
    if (text && !bad) sayTimer = setTimeout(() => { $('msg').textContent = ''; }, 2500);
  }
  $('diag').addEventListener('toggle', () => { $('log').textContent = log.slice(-40).join('\n'); });
  $('copy').onclick = async () => {
    const text = log.join('\n');
    try { await navigator.clipboard.writeText(text); $('copy').textContent = 'Copied'; }
    catch (e) {
      const r = document.createRange(); r.selectNodeContents($('log'));
      getSelection().removeAllRanges(); getSelection().addRange(r);
      $('copy').textContent = 'Text selected: press and hold, then Copy';
    }
    setTimeout(() => { $('copy').textContent = 'Copy report'; }, 3000);
  };

  /* ---------- on-screen keys ---------- */
  const pointers = new Map();
  let base = 60;
  function buildKeys() {
    const box = $('keys'); box.textContent = '';
    const whites = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16];
    whites.forEach((s, i) => {
      const k = document.createElement('div'); k.className = 'key white'; k.dataset.note = base + s;
      k.style.left = i * 10 + '%';
      if (s % 12 === 0) k.textContent = noteName(base + s);
      box.append(k);
      if (![4, 11, 16].includes(s)) {
        const b = document.createElement('div'); b.className = 'key black'; b.dataset.note = base + s + 1;
        b.style.left = (i + 1) * 10 - 3.2 + '%'; box.append(b);
      }
    });
    $('octave').textContent = noteName(base);
  }
  function keyAt(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    return el && el.classList.contains('key') ? el : null;
  }
  function press(e, key) {
    pointers.set(e.pointerId, key);
    if (!key) return;
    const r = key.getBoundingClientRect();
    const vel = Math.round(35 + 85 * Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)));
    key.classList.add('down');
    showNote(+key.dataset.note, vel, 'screen'); play(+key.dataset.note, vel);
  }
  function lift(id) {
    const key = pointers.get(id); pointers.delete(id);
    if (key && ![...pointers.values()].includes(key)) { key.classList.remove('down'); stop(+key.dataset.note); }
  }
  $('keys').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (e.target.hasPointerCapture && e.target.hasPointerCapture(e.pointerId)) e.target.releasePointerCapture(e.pointerId);
    press(e, keyAt(e));
  });
  window.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const k = keyAt(e);
    if (k !== pointers.get(e.pointerId)) { lift(e.pointerId); press(e, k); }
  });
  ['pointerup', 'pointercancel'].forEach((t) => window.addEventListener(t, (e) => { if (pointers.has(e.pointerId)) lift(e.pointerId); }));
  $('keys').addEventListener('contextmenu', (e) => e.preventDefault());
  $('keys').addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  const shift = (d) => () => { [...pointers.keys()].forEach(lift); base = Math.min(96, Math.max(24, base + d)); buildKeys(); };
  $('octDn').onclick = shift(-12); $('octUp').onclick = shift(12);
  $('pedal').onclick = () => pedal($('pedal').classList.contains('on') ? 0 : 127);

  buildKeys();
  $('version').textContent = VERSION;
  window.__app = { get synth() { return synth; }, get ctx() { return ctx; }, link, guard, log };
})();
