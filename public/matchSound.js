// "Match found" sound: two swords clashing, about 0.75s, made with Web Audio
// (no sound file to load or license).
//
// Browsers only allow sound after the person has tapped the page, and iOS needs
// the audio unlocked inside that tap. So unlock() is called from the Play tap,
// and play() can then run later when the match arrives.
(() => {
  const DURATION_MS = 750;
  let ctx = null;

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

  function noiseBuffer(seconds) {
    let buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
    let data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  // Blade sliding along blade: filtered noise sweeping upwards
  function scrape(out, t, dur) {
    let src = ctx.createBufferSource();
    src.buffer = noiseBuffer(dur);
    let band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 6;
    band.frequency.setValueAtTime(2500, t);
    band.frequency.exponentialRampToValueAtTime(7500, t + dur);
    let gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.25, t + dur * 0.7);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(band).connect(gain).connect(out);
    src.start(t);
    src.stop(t + dur);
  }

  // One strike: a sharp noise click for the impact, then inharmonic partials
  // (what makes it sound like metal rather than a note) ringing out
  function clang(out, t, pitch, loudness, ring) {
    let click = ctx.createBufferSource();
    click.buffer = noiseBuffer(0.04);
    let high = ctx.createBiquadFilter();
    high.type = 'highpass';
    high.frequency.value = 3000;
    let clickGain = ctx.createGain();
    clickGain.gain.setValueAtTime(0.6 * loudness, t);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
    click.connect(high).connect(clickGain).connect(out);
    click.start(t);

    const partials = [1, 1.47, 2.09, 2.56, 3.39, 4.17, 5.43];
    partials.forEach((ratio, i) => {
      let osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = pitch * ratio * (1 + (Math.random() - 0.5) * 0.004);
      let gain = ctx.createGain();
      let peak = (0.22 / (i + 1)) * loudness;
      let decay = ring / (1 + i * 0.45); // higher partials die first
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(peak, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + decay);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + decay + 0.02);
    });
  }

  // Plays the clash and returns how long it lasts in ms (0 if sound isn't available)
  function play() {
    if (!ctx || ctx.state !== 'running') return 0;
    try {
      let out = ctx.createGain();
      out.gain.value = 0.7;
      let limiter = ctx.createDynamicsCompressor();
      out.connect(limiter).connect(ctx.destination);

      let t = ctx.currentTime + 0.02;
      scrape(out, t, 0.11);
      clang(out, t + 0.1, 880, 1, 0.6);     // the big hit
      clang(out, t + 0.3, 1040, 0.6, 0.42); // the parry
      return DURATION_MS;
    } catch (err) {
      return 0;
    }
  }

  window.matchSound = { unlock, play };
})();
