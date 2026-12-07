// "Match found" sound, about 2s, made with Web Audio (no sound file to load or license):
//   swords: a soft blade scrape, a clang and a parry (up front)
//   fanfare: a short brass call rising into a held chord (behind the swords)
//   crowd: scattered clapping that swells and dies away (under the fanfare)
//
// Browsers only allow sound after the person has tapped the page, and iOS needs
// the audio unlocked inside that tap. So unlock() is called from the Play tap,
// and play() can then run later when the match arrives.
(() => {
  const DURATION_MS = 2000;
  let ctx = null;
  let noise = null; // one shared second of white noise, read from random offsets

  function unlock() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      if (!ctx) ctx = new AudioCtx();
      if (ctx.state === 'suspended') ctx.resume();
      // iOS: playing a silent buffer during the tap is what actually unlocks it
      let src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, 22050);
      src.connect(ctx.destination);
      src.start(0);
    } catch (err) {
      ctx = null; // no sound, the game works the same
    }
  }

  function getNoise() {
    if (noise) return noise;
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    let data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return noise;
  }

  // A burst of noise through a filter, with a quick attack and exponential decay
  function noiseHit(out, t, { type, freq, q = 1, peak, attack = 0.002, decay }) {
    let src = ctx.createBufferSource();
    src.buffer = getNoise();
    let filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    let gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    src.connect(filter).connect(gain).connect(out);
    src.start(t, Math.random() * 0.5);
    src.stop(t + attack + decay + 0.02);
  }

  // ---------- Swords ----------

  // Blade sliding along blade: a narrow band of noise sweeping up, kept quiet
  function scrape(out, t, dur) {
    let src = ctx.createBufferSource();
    src.buffer = getNoise();
    let band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 14; // narrow: more "shiing", less hiss
    band.frequency.setValueAtTime(2200, t);
    band.frequency.exponentialRampToValueAtTime(6000, t + dur);
    let gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.12, t + dur * 0.7);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(band).connect(gain).connect(out);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur);
  }

  // One strike: a soft impact tick, then inharmonic partials (what makes it
  // sound like metal rather than a note) ringing out
  function clang(out, t, pitch, loudness, ring) {
    noiseHit(out, t, { type: 'bandpass', freq: 4000, q: 0.8, peak: 0.18 * loudness, decay: 0.025 });

    const partials = [1, 1.47, 2.09, 2.56, 3.39, 4.17];
    partials.forEach((ratio, i) => {
      let osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = pitch * ratio * (1 + (Math.random() - 0.5) * 0.004);
      let gain = ctx.createGain();
      let peak = (0.2 / (i + 1)) * loudness;
      let decay = ring / (1 + i * 0.5); // higher partials die first
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(peak, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + decay);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + decay + 0.02);
    });
  }

  // ---------- Fanfare ----------

  // A brass-ish voice: two slightly detuned sawtooths through a lowpass that
  // opens on the attack (the "blat" of a horn), with a touch of vibrato
  function horn(out, t, freq, dur, vol) {
    let filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 1.5;
    filter.frequency.setValueAtTime(freq * 1.5, t);
    filter.frequency.exponentialRampToValueAtTime(freq * 5, t + 0.05);
    filter.frequency.exponentialRampToValueAtTime(freq * 3, t + dur);

    let gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.03);
    gain.gain.setValueAtTime(vol * 0.85, t + Math.max(0.06, dur - 0.08));
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.12);

    let vibrato = ctx.createOscillator();
    vibrato.frequency.value = 5.5;
    let depth = ctx.createGain();
    depth.gain.value = freq * 0.006;
    vibrato.connect(depth);

    [1, 1.005].forEach(detune => {
      let osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = freq * detune;
      depth.connect(osc.frequency);
      osc.connect(filter);
      osc.start(t);
      osc.stop(t + dur + 0.15);
    });
    vibrato.start(t);
    vibrato.stop(t + dur + 0.15);
    filter.connect(gain).connect(out);
  }

  // G - C - E pickup, then a held C major chord topped by G
  function fanfare(out, t) {
    const G4 = 392, C5 = 523.25, E5 = 659.25, G5 = 783.99;
    horn(out, t,        G4, 0.11, 0.07);
    horn(out, t + 0.14, C5, 0.11, 0.07);
    horn(out, t + 0.28, E5, 0.11, 0.07);
    horn(out, t + 0.42, G5, 1.2,  0.08);
    horn(out, t + 0.42, E5, 1.2,  0.05);
    horn(out, t + 0.42, C5, 1.2,  0.05);
  }

  // ---------- Crowd ----------

  // A few people clapping at their own pace: each clap a short band of noise,
  // panned a little, getting louder then dying away
  function claps(out, start, end) {
    const clappers = 6;
    for (let p = 0; p < clappers; p++) {
      let panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      let dest = out;
      if (panner) {
        panner.pan.value = (p / (clappers - 1)) * 1.4 - 0.7;
        panner.connect(out);
        dest = panner;
      }
      let t = start + Math.random() * 0.15;
      let rate = 0.13 + Math.random() * 0.06; // seconds between claps
      while (t < end) {
        let progress = (t - start) / (end - start);
        let swell = Math.sin(Math.PI * Math.min(1, progress * 1.2)); // up, then fade
        noiseHit(dest, t, {
          type: 'bandpass',
          freq: 1100 + Math.random() * 900,
          q: 1.2,
          peak: Math.max(0.001, 0.06 * swell * (0.7 + Math.random() * 0.3)),
          decay: 0.03 + Math.random() * 0.02,
        });
        t += rate * (0.85 + Math.random() * 0.3);
      }
    }
  }

  // Plays it and returns how long it lasts in ms (0 if sound isn't available)
  function play() {
    if (!ctx || ctx.state !== 'running') return 0;
    try {
      let out = ctx.createGain();
      out.gain.value = 0.8;
      let limiter = ctx.createDynamicsCompressor();
      out.connect(limiter).connect(ctx.destination);

      let t = ctx.currentTime + 0.02;
      scrape(out, t, 0.11);
      clang(out, t + 0.1, 880, 1, 0.6);      // the hit
      clang(out, t + 0.3, 1040, 0.6, 0.42);  // the parry
      fanfare(out, t + 0.2);
      claps(out, t + 0.5, t + 1.9);
      return DURATION_MS;
    } catch (err) {
      return 0;
    }
  }

  window.matchSound = { unlock, play };
})();
