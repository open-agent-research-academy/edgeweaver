// worklet.js - the page's ONE clock. The face stream is a timeline of video frames; frame k owns
// audio samples [k*spf, (k+1)*spf). This processor plays whatever audio it holds for the frame
// its position is in (silence otherwise) and reports its position; the page draws the frame
// that position falls in. Picture follows sound, so they cannot drift apart.
class FaceAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.pos = null;      // sample position on the stream timeline; null until the page starts it
    this.spf = 1000;      // samples per video frame
    this.chunks = new Map();
    this.curK = -1; this.cur = null; this.n = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.t === "cfg") this.spf = m.spf;
      else if (m.t === "pcm") { this.chunks.set(m.k, m.f); if (m.k === this.curK) this.cur = m.f; }
      else if (m.t === "drop") { this.chunks.delete(m.k); if (m.k === this.curK) this.cur = null; }
      else if (m.t === "start") { this.pos = m.pos; this.curK = -1; this.chunks.clear(); }
      else if (m.t === "nudge") { this.pos += m.frames * this.spf; this.curK = -1; }
    };
  }
  process(inputs, outputs) {
    const out = outputs[0], ch0 = out[0];
    if (this.pos === null) return true;
    for (let i = 0; i < ch0.length; i++) {
      const p = this.pos + i;
      if (p < 0) { ch0[i] = 0; continue; }
      const k = Math.floor(p / this.spf);
      if (k !== this.curK) { this.curK = k; this.cur = this.chunks.get(k) || null; }
      ch0[i] = this.cur ? this.cur[p - k * this.spf] : 0;
    }
    for (let c = 1; c < out.length; c++) out[c].set(ch0);
    this.pos += ch0.length;
    if ((++this.n & 31) === 0) {
      const old = Math.floor(this.pos / this.spf) - 2;
      for (const key of this.chunks.keys()) if (key < old) this.chunks.delete(key);
    }
    this.port.postMessage({ pos: this.pos });
    return true;
  }
}
registerProcessor("face-audio", FaceAudio);
