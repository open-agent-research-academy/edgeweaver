// mic-worklet.js - the audio-thread half of mic.js: the microphone at 16 kHz, in 32 ms Int16 frames.

// Changes a stream's rate by the exact ratio, so nothing drifts: a windowed-sinc low-pass with one row
// of taps for every place an output sample can fall between two input samples. player-worklet.js uses it too.
export class Resampler {
  constructor(from, to) {
    const gcd = (a, b) => (b ? gcd(b, a % b) : a), g = gcd(from, to);
    this.step = from / g;                      // an output sample comes step / phases input samples after the last
    this.phases = to / g;
    const narrow = Math.min(1, to / from);     // going down, everything above the lower rate's limit has to go first
    this.half = Math.ceil(32 / narrow);
    const taps = this.taps = 2 * this.half, cut = 0.92 * narrow;
    const bessel = (x) => { let sum = 1, term = 1; for (let k = 1; term > 1e-9 * sum; k++) sum += term *= (x / (2 * k)) ** 2; return sum; };
    this.bank = new Float32Array(this.phases * taps);
    for (let p = 0; p < this.phases; p++) {
      const row = this.bank.subarray(p * taps, (p + 1) * taps);
      let sum = 0;
      for (let i = 0; i < taps; i++) {
        const x = i - this.half + 1 - p / this.phases;                   // input samples away from the output's moment
        const kaiser = bessel(8 * Math.sqrt(Math.max(0, 1 - (x / this.half) ** 2)));
        sum += row[i] = kaiser * (x ? Math.sin(Math.PI * cut * x) / x : Math.PI * cut);
      }
      for (let i = 0; i < taps; i++) row[i] /= sum;
    }
    this.line = new Float32Array(2 * taps);
    this.at = 0;
  }
  push(x) { // kept twice, so the newest `taps` samples always lie in one piece
    this.line[this.at] = this.line[this.at + this.taps] = x;
    this.at = (this.at + 1) % this.taps;
  }
  read(phase) {
    const { line, bank, taps, at } = this;
    let sum = 0;
    for (let i = 0, b = phase * taps; i < taps; i++) sum += line[at + i] * bank[b + i];
    return sum;
  }
}

const FRAME = 512; // 32 ms at 16 kHz

registerProcessor("mic", class extends AudioWorkletProcessor {
  resampler = new Resampler(sampleRate, 16000);
  pos = this.resampler.phases; // where the next output sample falls after the newest input, in 1/phases of an input sample
  frame = new Int16Array(FRAME);
  filled = 0;

  process([[input]], [[output]]) {
    const { resampler } = this;
    for (let i = 0; i < output.length; i++) {
      resampler.push(input ? input[i] : 0); // a device that gives nothing still makes frames: silence keeps the line open
      for (this.pos -= resampler.phases; this.pos < resampler.phases; this.pos += resampler.step) {
        this.frame[this.filled++] = Math.max(-32768, Math.min(32767, Math.round(resampler.read(this.pos) * 32768)));
        if (this.filled < FRAME) continue;
        this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
        this.frame = new Int16Array(FRAME); this.filled = 0;
      }
    }
    return true;
  }
});
