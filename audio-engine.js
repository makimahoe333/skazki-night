'use strict';

// One context per page. The voice and the ambience have separate signal paths.
class SleepAudioEngine {
  constructor() {
    this.ctx = null;
    this.volume = 0.25;
    this.mode = 'none';
    this.bus = null;
    this.sources = new Set();
    this.scale = [261.63, 293.66, 329.63, 392.00, 440.00, 523.25, 587.33, 659.25];
    this.note = 2;
    this.media = new Audio();
    this.media.crossOrigin = 'anonymous';
    this.media.preload = 'auto';
    this.media.playsInline = true;
  }

  async unlock() {
    if (!this.ctx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      const ctx = this.ctx = new AudioContextClass();
      this.level = ctx.createGain();
      this.level.gain.value = this.volume;
      this.background = ctx.createGain();
      this.voice = ctx.createGain();
      this.level.connect(this.background).connect(ctx.destination);
      this.voice.connect(ctx.destination);
      // Prime this specific media element within the original touch gesture.
      const bytes = new Uint8Array(204);
      const header = new DataView(bytes.buffer);
      for (const [offset, tag] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) {
        [...tag].forEach((c, i) => header.setUint8(offset+i, c.charCodeAt(0)));
      }
      for (const [offset, value] of [[4,196],[16,16],[24,8000],[28,8000],[40,160]]) header.setUint32(offset, value, true);
      for (const [offset, value] of [[20,1],[22,1],[32,1],[34,8]]) header.setUint16(offset, value, true);
      bytes.fill(128, 44);
      this.media.src = 'data:audio/wav;base64,' + btoa(String.fromCharCode(...bytes));
      this.media.play().catch(() => {});
    }
    await this.resume();
  }

  async resume() {
    if (this.ctx && ['suspended', 'interrupted'].includes(this.ctx.state)) await this.ctx.resume();
  }

  analyseVoice() {
    // Capture is irreversible for an element. Leave native playback alone if
    // the context did not resume during the touch, or analysis is unavailable.
    const ctx = this.ctx;
    if (this.input || ctx?.state !== 'running') return;
    try {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = .68;
      this.input = ctx.createMediaElementSource(this.media);
      this.input.connect(this.voice);
      // Tap the signal before the fade. Ambience never enters this branch.
      this.input.connect(analyser);
      this.analyser = analyser;
      this.bins = new Uint8Array(analyser.frequencyBinCount);
    } catch {
      // Analysis is optional. The voice is connected independently above.
    }
  }

  sampleVoice() {
    if (!this.analyser || this.ctx.state !== 'running') return null;
    try {
      this.analyser.getByteFrequencyData(this.bins);
      return this.bins;
    } catch { return null; }
  }

  ramp(param, target, duration) {
    const now = this.ctx.currentTime;
    if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(now);
    else {
      const value = param.value;
      param.cancelScheduledValues(now);
      param.setValueAtTime(value, now);
    }
    param.linearRampToValueAtTime(target, now + duration);
  }

  setVolume(value) {
    this.volume = Math.min(1, Math.max(0, value));
    if (this.level) this.ramp(this.level.gain, this.volume, .08);
  }

  // Ramps run on the audio clock even if JavaScript timers are throttled.
  setSleepFade(seconds) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const node of [this.voice, this.background]) {
      const param = node.gain;
      param.cancelScheduledValues(now);
      param.setValueAtTime(Math.min(1, seconds / 60), now);
      if (!Number.isFinite(seconds)) continue;
      if (seconds > 60) param.setValueAtTime(1, now + seconds - 60);
      if (seconds > 0) param.linearRampToValueAtTime(0, now + seconds);
    }
  }

  track(source) {
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
    };
    return source;
  }

  start(mode) {
    if (!this.ctx || mode === this.mode) return;
    this.stop();
    if (mode === 'none') return;
    this.mode = mode;
    this.bus = this.ctx.createGain();
    this.bus.gain.value = 0;
    this.bus.connect(this.level);
    this.ramp(this.bus.gain, 1, .65);
    if (mode === 'lullaby') this.startLullaby();
    else this.startRain();
  }

  startLullaby() {
    const ctx = this.ctx;
    const bell = () => {
      const now = ctx.currentTime;
      const steps = [-2, -1, -1, 0, 1, 1, 2];
      let next = this.note + steps[Math.floor(Math.random() * steps.length)];
      if (next < 0 || next >= this.scale.length) next = 3;
      this.note = next;
      for (const [type, ratio, peak] of [['sine', 1, .21], ['triangle', 2, .21 * .18]]) {
        const oscillator = this.track(ctx.createOscillator());
        const envelope = ctx.createGain();
        oscillator.type = type;
        oscillator.frequency.value = this.scale[next] * ratio;
        envelope.gain.setValueAtTime(0, now);
        envelope.gain.linearRampToValueAtTime(peak, now + .06);
        envelope.gain.exponentialRampToValueAtTime(.00001, now + 2.26);
        oscillator.connect(envelope).connect(this.bus);
        oscillator.start(now);
        oscillator.stop(now + 2.3);
      }
      this.noteTimer = setTimeout(bell, 1400 + Math.random() * 600);
    };
    bell();
  }

  startRain() {
    const ctx = this.ctx;
    if (!this.rain) {
      const length = ctx.sampleRate * 4;
      this.rain = ctx.createBuffer(1, length, ctx.sampleRate);
      const samples = this.rain.getChannelData(0);
      let last = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        last = Math.max(-1, Math.min(1, last * .986 + white * .045));
        samples[i] = last;
      }
      // Crossfade through a spare tail to remove the seam in the noise loop.
      const overlap = Math.floor(ctx.sampleRate * .06);
      for (let i = 0; i < overlap; i++) {
        last = .986 * last + (Math.random() * 2 - 1) * .045;
        const mix = i / overlap;
        samples[i] = samples[i] * mix + last * (1 - mix);
      }
    }
    const source = this.track(ctx.createBufferSource());
    source.buffer = this.rain;
    source.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    filter.Q.value = .7;
    source.connect(filter).connect(this.bus);
    source.start();
  }

  stop(immediate = false) {
    clearTimeout(this.noteTimer);
    this.mode = 'none';
    if (!this.bus) return;
    const bus = this.bus;
    const duration = immediate ? 0 : .32;
    if (duration) this.ramp(bus.gain, 0, duration);
    for (const node of this.sources) {
      try { node.stop(this.ctx.currentTime + duration); } catch {}
    }
    this.sources.clear();
    this.bus = null;
    if (immediate) bus.disconnect();
    else setTimeout(() => bus.disconnect(), 400);
  }
}
