// player-worklet.js - the audio-thread half of player.js. Queued utterances are read as one unbroken 24 kHz
// stream, so there is no seam between chunks or sentences. Every start, break and end is reported with the
// moment it reaches the context's output, which is how the page knows what is being heard.
import { Resampler } from "./mic-worklet.js"; // registers "mic" here as well, which does no harm

const RATE = 24000;
const HOLD = 0.08 * RATE;                // audio in hand before a voice starts, or starts again after a late chunk
const EDGE = 0.005 * RATE;               // fade wherever sound would otherwise begin or break off sharply
const TURN = 0.4 / (0.12 * sampleRate); // volume change per output sample: quieter in 120 ms, as a person does it

registerProcessor("player", class extends AudioWorkletProcessor {
  resampler = new Resampler(RATE, sampleRate);
  pos = this.resampler.phases;           // where the next output sample falls after the newest input, in 1/phases
  queue = [];                            // utterances: { utt, chunks, at, left, played, live, ended, fedAt }
  waiting = null;                        // what comes after a stop, while the stopped voice is still fading out
  run = 0;                               // samples that can play on without a break
  fade = 0;
  sink = 0;                              // fade lost per sample while stopping
  volume = 1; ducked = false; gain = 1;
  frame = 0;                             // the output sample being made, on the context's clock
  sinceTick = 0;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => this[data.do](data);
  }

  // ---- what the page asks for ----
  add({ utt, pcm }) { const u = this.find(utt); if (u.shortened) return; if (pcm.length) u.chunks.push(pcm); u.left += pcm.length; u.fedAt = currentTime; }
  end({ utt }) { this.find(utt).ended = true; }
  // this utterance ends at `ms` of its own sound, and the next one follows it at once
  trim({ utt, ms }) {
    const u = (this.waiting || this.queue).find((u) => u.utt === utt); if (!u) return;
    let left = Math.max(0, Math.min(u.left, Math.round(ms * RATE / 1000) - u.played)), room = left + u.at; const kept = [];
    for (const c of u.chunks) { if (room <= 0) break; kept.push(room < c.length ? c.subarray(0, room) : c); room -= c.length; }
    if (!left) { kept.length = 0; u.at = 0; }
    Object.assign(u, { chunks: kept, left, ended: true, shortened: true });
  }
  setVolume({ v }) { this.volume = v; }
  duck({ on }) { this.ducked = on; }
  stop({ fadeMs }) { // ends the ducking too: whatever is said next was not what was being talked over
    if (this.fade) { this.waiting = []; this.sink ||= 1000 / (Math.max(1, fadeMs) * RATE); }
    else { this.queue = []; this.ducked = false; }
  }

  find(utt) {
    const line = this.waiting || this.queue;
    let u = line.find((u) => u.utt === utt);
    if (!u) line.push(u = { utt, chunks: [], at: 0, left: 0, played: 0, live: false, ended: false, fedAt: currentTime });
    return u;
  }

  // ---- the stream ----
  runway() {
    let n = 0;
    for (const u of this.queue) {
      if (!u.live && !u.ended && u.left < HOLD) break;
      n += u.left;
      if (!u.ended) break;
    }
    return n;
  }

  // the next sample of the stream, silent when there is nothing to say
  next() {
    this.fade = Math.min(1, this.fade + (this.sink ? -this.sink : 1 / EDGE), this.run / EDGE);
    const u = this.queue[0];
    if (this.fade > 0) {
      if (!u.live) { u.live = true; this.report("on", u); }
      const x = u.chunks[0][u.at] / 32768;
      if (++u.at === u.chunks[0].length) { u.chunks.shift(); u.at = 0; }
      u.played++; u.left--; this.run--;
      this.finish(1);
      return x * this.fade;
    }
    this.fade = 0;
    if (u?.live) { u.live = false; this.report("off", u); }
    if (this.waiting) { this.queue = this.waiting; this.waiting = null; this.sink = 0; this.run = 0; this.ducked = false; }
    return 0;
  }

  finish(ahead) { while (this.queue[0]?.ended && !this.queue[0].left) this.report("done", this.queue.shift(), ahead); }

  // The newest input sample (or the one after it: ahead = 1) sounds when it reaches the middle of the low-pass.
  report(what, u, ahead = 0) {
    const { half, phases, step } = this.resampler;
    this.port.postMessage({ what, utt: u.utt, ms: u.played * 1000 / RATE, at: (this.frame + ((half + ahead) * phases - this.pos) / step) / sampleRate });
  }

  process(_, [[out]]) {
    const { resampler } = this, target = this.volume * (this.ducked ? 0.6 : 1);
    this.frame = currentFrame;
    // an utterance whose end was never announced (the voice service failed) must not hold up the next one
    const [u, following] = this.queue;
    if (following && !u.live && currentTime - u.fedAt > 1) u.ended = true;
    this.finish(0);
    this.run = this.runway();
    for (let i = 0; i < out.length; i++, this.frame++, this.pos += resampler.step) {
      while (this.pos >= resampler.phases) { this.pos -= resampler.phases; resampler.push(this.next()); }
      this.gain += Math.max(-TURN, Math.min(TURN, target - this.gain));
      out[i] = resampler.read(this.pos) * this.gain;
    }
    // a steady tick for the page to report from: page timers slow to a crawl when the tab is hidden
    if ((this.sinceTick += out.length) >= sampleRate / 40) { this.sinceTick = 0; this.port.postMessage(null); }
    return true;
  }
});
