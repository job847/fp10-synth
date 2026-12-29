# FP-10 Synth

A phone synth for the Roland FP-10, played over Bluetooth MIDI in the MIDIWeb Browser app.
Static site: open `index.html` over HTTPS. No build step.

- `js/synth.js` phone sound engine (all sounds generated, no samples yet)
- `js/midi.js` connection and dropout handling
- `js/piano.js` Piano Speaker Mode and echo guard
- `js/app.js` screen and controls

Tone numbers come from Roland's MIDI Implementation v1.03 (20 Sep 2019), which covers the FP-10.
