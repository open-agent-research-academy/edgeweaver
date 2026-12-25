// lipsync.js - hears the speech before the speaker plays it, and decides how the mouth moves.
//
// Every 10 ms of audio becomes a few numbers that say what a mouth would be doing, those become targets,
// and the targets are smoothed evenly in both directions. Smoothing that can see ahead adds no delay:
// the mouth starts to move a touch before the sound, as a real one does. Everything is worked out when
// audio or word times arrive; at() only looks the answer up.

const RATE = 24000, HOP = 240, SIZE = 512, STEP = 10; // a 21 ms window every 10 ms
const LEAD = 1.5;     // steps read ahead on top of the smoothing's own run-up: about the frame it takes to reach the screen
const SHUT = -23;     // dB under the voice's loud vowels: below this, lips or tongue have closed the mouth
const SETTLE = 36;    // steps behind the newest audio that may still change
const BLEND = 8;      // steps over which a late correction is folded in

const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const ease = (x) => { const c = clamp(x); return c * c * (3 - 2 * c); };
const bell = (sigma, half) => { const g = Array.from({ length: 2 * half + 1 }, (_, i) => Math.exp(-((i - half) ** 2) / (2 * sigma * sigma))), s = g.reduce((a, b) => a + b); return g.map((v) => v / s); };
const OPEN = bell(2.3, 6), SHAPE = bell(2.5, 5), WIDE = bell(2.4, 6), PRESS = bell(2.2, 6), LIGHT = bell(3, 7);

// --- one FFT, tables built once ---
const win = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
const cos = Float64Array.from({ length: SIZE / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / SIZE));
const sin = Float64Array.from({ length: SIZE / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / SIZE));
const flip = Uint16Array.from({ length: SIZE }, (_, i) => { let r = 0; for (let b = 1; b < SIZE; b <<= 1) r = (r << 1) | (i & b ? 1 : 0); return r; });
const re = new Float64Array(SIZE), im = new Float64Array(SIZE), power = new Float64Array(SIZE / 2);

function spectrum(pcm, start) {
  for (let i = 0; i < SIZE; i++) { re[flip[i]] = ((pcm[start + i] || 0) / 32768) * win[i]; im[i] = 0; }
  for (let len = 2; len <= SIZE; len <<= 1) {
    const half = len >> 1, hop = SIZE / len;
    for (let i = 0; i < SIZE; i += len) for (let k = 0; k < half; k++) {
      const p = i + k, q = p + half, c = cos[k * hop], s = sin[k * hop], x = re[q] * c - im[q] * s, y = re[q] * s + im[q] * c;
      re[q] = re[p] - x; im[q] = im[p] - y; re[p] += x; im[p] += y;
    }
  }
  for (let i = 0; i < SIZE / 2; i++) power[i] = (re[i] ** 2 + im[i] ** 2) / (SIZE * SIZE * 0.1875);
}
const bin = (hz) => Math.round((hz * SIZE) / RATE);
const level = (lo, hi) => { let s = 1e-10; for (let i = bin(lo); i < bin(hi); i++) s += power[i]; return 10 * Math.log10(s); };
const centre = (lo, hi) => { let s = 1e-9, m = 0; for (let i = bin(lo); i < bin(hi); i++) { const w = Math.sqrt(power[i]); s += w; m += w * i; } return ((m / s) * RATE) / SIZE; };

// where in a word the lips meet (m, b, p), as fractions of its length, from rough letter lengths
function lipsIn(word) {
  const w = word.toLowerCase().replace(/[^\p{L}]/gu, "").replace(/ph/g, "f").replace(/mb(?=s?$)/, "m").replace(/(.)\1/g, "$1");
  const at = []; let t = 0;
  for (const c of w.match(/[aeiouy]+|./gu) || []) { const len = /[aeiouy]/.test(c) ? 1.7 : 1; if (/[mbp]/.test(c)) at.push(t + len / 2); t += len; }
  return at.map((x) => x / t);
}

export function createLipsync() {
  const utts = new Map();
  let ref = -20, heard = 0; // the voice's own loud-vowel level in dB, learned as it speaks

  const get = (utt) => {
    if (!utts.has(utt)) {
      utts.set(utt, { tail: new Int16Array(0), base: 0, f: [], out: [], words: [], pulses: [], asked: -Infinity });
      if (utts.size > 200) utts.delete(utts.keys().next().value); // in case nobody drops them
    }
    return utts.get(utt);
  };

  // step k of the finished track; past its end the mouth falls shut
  const read = (u, k) => {
    const last = u.out.length - 1;
    if (last < 0) return { open: 0, wide: 0, press: 0, glow: 0 };
    const i = clamp(Math.floor(k), 0, last), a = u.out[i], b = u.out[Math.min(last, i + 1)], x = clamp(k - i), fade = k > last ? Math.exp((last - k) / 4) : 1;
    const mix = (n) => (a[n] + (b[n] - a[n]) * x) * fade;
    return { open: mix("open"), wide: mix("wide"), press: mix("press"), glow: mix("glow") };
  };

  // one 10 ms step of sound -> what the mouth would be doing, before any smoothing. Levels are in dB against
  // the voice's loud vowels: `clear` collapses when lips or tongue shut the mouth, `hiss` is an s or a burst,
  // `low` is the hum that goes on behind an m. Below 1 kHz the energy sits high for "ah" and low for "ee" and
  // "oo" (jaw); above, it sits high for "ee" (spread) and thins out for "oo" (round).
  function hear() {
    const db = level(80, 3200);
    if (db > -50) { const step = Math.max(0.25, 3 / (1 + heard++ / 20)); ref += step * (db > ref ? 0.9 : -0.1); } // settles on the 90th percentile
    const clear = level(500, 3200) - ref, upper = level(1200, 3200) - ref, hiss = level(3500, 7000) - ref, front = centre(850, 3000);
    const noise = Math.max(hiss, upper), voiced = clamp((level(80, 1000) - ref - noise + 14) / 10); // "s" and "sh" are loud with the mouth nearly shut
    const parted = clamp((clear + 26) / 20) ** 0.7 * voiced, jaw = clamp((centre(200, 1000) - 330) / 220), breath = clamp((noise + 30) / 14) * (1 - parted);
    const spread = clamp((front - 1600) / 450) * (1 - 0.5 * jaw), round = clamp((db - ref - upper - 12) / 9) * (1 - spread);
    return {
      clear, upper, hiss, low: level(80, 400) - ref, voice: db - ref, weight: parted,
      open: Math.max(parted * (0.48 + 0.52 * jaw) * (1 - 0.2 * round), 0.16 * breath), // "ah" wide, "ee" and "oo" small, "s" a slit
      wide: spread - round, loud: Math.max(clamp((db - ref + 26) / 22), 0.7 * breath), press: 0, shape: 0,
    };
  }

  // how much a closure sounds like lips and not tongue: longer, muffled, no hiss on release (fitted on labelled speech)
  function lipScore(f, a, b) {
    let hiss = -99, tilt = 0; const len = b - a + 1;
    for (let k = a; k <= b; k++) { hiss = Math.max(hiss, f[k].hiss); tilt += (f[k].upper - f[k].low) / len; }
    const p = 1 / (1 + Math.exp(5.86 - 0.26 * len + 0.033 * hiss + 0.094 * tilt + 0.081 * (f[b].hiss - f[b].upper)));
    return clamp((p - 0.38) / 0.2);
  }

  // where the lips meet from step `from` on: the sound says when, the words (once known) say which
  function closures(u, from, n) {
    const { f, words } = u, runs = [];
    let a = from, hush = 0; // read on from the last real pause, so that no word or closure is judged by half of it
    while (a > 0 && hush < 16) hush = f[--a].clear < SHUT ? hush + 1 : 0;
    while (a > 0 && f[a - 1].clear < SHUT) a--;
    for (let k = from; k < n; k++) f[k].press = 0;
    const press = (first, to, v = 1) => { for (let k = Math.max(from, Math.round(first)); k <= Math.min(n - 1, to); k++) f[k].press = Math.max(f[k].press, v); };
    const peak = (i, j) => { let m = -99; for (let k = Math.max(0, i); k <= Math.min(n - 1, j); k++) m = Math.max(m, f[k].clear); return m; };
    const shut = (k) => f[k].clear < SHUT && f[k].hiss < -26;
    for (let k = a; k < n; k++) if (shut(k)) { const s = k; while (k + 1 < n && shut(k + 1)) k++; runs.push([s, k]); }
    const t0 = words.length ? words[0].s / STEP - 8 : Infinity, t1 = words.length ? words.at(-1).e / STEP + 4 : -Infinity;
    for (const [s, e] of runs) {
      if (e - s > 14) { // a pause: the lips may close it, or gather just before the next sound
        if ((s < t0 || s > t1) && f[s + 2].low > -22) press(s, s + 6, lipScore(f, s, s + 5));
        if ((e < t0 || e > t1) && e < n - 1) press(e - 6, e, lipScore(f, e - 5, e));
      } else if ((s + e) / 2 < t0 || (s + e) / 2 > t1) press(s, e, lipScore(f, s, e));
    }
    // a soft m between vowels only dips; without a word to name it, let the mouth half close
    for (let k = a + 4; k < n - 4; k++) if ((k < t0 || k > t1) && f[k].clear >= SHUT && f[k].low > -12 && f[k].hiss < -32 && f[k].upper - f[k].low < -14
      && f[k].clear <= Math.min(...f.slice(k - 4, k + 5).map((x) => x.clear)) && Math.min(peak(k - 9, k), peak(k, k + 9)) - f[k].clear > 8) press(k - 3, k + 3, 0.8);
    for (const w of words) {
      if (w.e < a * STEP || w.s > n * STEP) continue;
      const ws = w.s / STEP, we = w.e / STEP, near = runs.filter(([s, e]) => e >= ws - 4 && s <= we + 3);
      for (const x of w.lips) {
        const t = ws + x * (we - ws), off = ([s, e]) => Math.max(s - t, t - e, 0);
        if (t < a - 8) continue;
        const run = near.reduce((m, r) => (off(r) < off(m) ? r : m), [Infinity, Infinity]);
        let k = -1; // the quietest point near the letter: a soft b or m between vowels never shuts fully
        if (off(run) > 3) for (let i = Math.max(a, Math.ceil(t - 7)); i <= Math.min(n - 1, t + 7); i++) if (k < 0 || f[i].clear < f[k].clear) k = i;
        if (k >= 0 && Math.min(peak(k - 9, k), peak(k, k + 9)) - f[k].clear > 4) press(k - 3, k + 3);
        else if (off(run) <= Math.max(8, (we - ws) / 3)) { // a long gap is held only near the letter, up to the release if that is close
          const [s, e] = run, mid = clamp(t, Math.min(s + 4, (s + e) / 2), Math.max(e - 4, (s + e) / 2));
          press(Math.min(mid - 3, mid - 4 - s < 4 ? s : mid - 4), Math.max(mid + 3, e - mid - 4 < 4 ? e : mid + 4));
        }
      }
    }
    return t1;
  }

  // when light swells: at each word, brighter for a stressed one; without words, at each clear rise in the sound
  function pulses(u, a, n, known) {
    const { f } = u, at = (k) => f[clamp(k, 0, n - 1)];
    u.pulses = u.pulses.filter((p) => p.k < a && !p.word);
    const swell = (k, end, word, small) => {
      let top = -99, sum = 0; for (let i = k; i < Math.min(n, end); i++) { top = Math.max(top, at(i).clear); sum += at(i).weight; }
      const stress = clamp((top + 14) / 12) * clamp(sum / 16, 0.3) * (small ? 0.45 : 1);
      u.pulses.push({ k, word, amp: 0.5 + 0.5 * stress });
    };
    let last = u.pulses.at(-1)?.k ?? -99;
    for (let k = Math.max(a, Math.ceil(known)); k < n - 3; k++) {
      let dip = 99; for (let i = k - 5; i <= k; i++) dip = Math.min(dip, i < 0 ? -40 : f[i].clear);
      if (k - last >= 20 && f[k + 3].clear > -14 && f[k + 3].clear - dip > 9) { swell(k, k + 25, false, false); last = k; }
    }
    for (const w of u.words) { // vendors' word times wander, so take the steepest rise nearby
      let k = Math.round(w.s / STEP), best = 6; if (k >= n) break;
      const s = k; for (let i = s - 5; i <= s + 7; i++) { const rise = at(i + 2).voice - at(i - 1).voice - Math.abs(i - s) * 0.5; if (rise > best) { best = rise; k = i; } }
      swell(Math.max(0, k), w.e / STEP, true, w.w.length < 4);
    }
    u.pulses.sort((p, q) => p.k - q.k);
  }

  // rebuild the track from step `from` on, never touching what has already been shown
  function shape(u, from) {
    const { f, out } = u, n = f.length; if (!n) return;
    const a = clamp(Math.floor(from) - SETTLE, 0, n); // a word may be announced before its sound is here
    pulses(u, a, n, closures(u, a, n));
    const lo = Math.max(0, a - 8), shown = Math.ceil(u.asked), was = [];
    for (let k = lo; k <= shown + BLEND; k++) was[k] = read(u, k);
    const smooth = (k, g, pick) => { let s = 0; const h = g.length >> 1; for (let i = -h; i <= h; i++) if (k + i >= 0) s += g[i + h] * pick(f[Math.min(n - 1, k + i)]); return s; };
    for (let k = Math.max(0, lo - 4); k < n; k++) f[k].shape = smooth(k, SHAPE, (x) => x.wide * x.weight) / (smooth(k, SHAPE, (x) => x.weight) + 0.08); // lips keep their shape through a consonant
    let p = 0;
    for (let k = lo; k < n; k++) {
      while (p + 1 < u.pulses.length && u.pulses[p + 1].k - 5 <= k) p++;
      let swell = 0; for (let i = Math.max(0, p - 2); i <= p && i < u.pulses.length; i++) { const d = k - u.pulses[i].k; swell = Math.max(swell, u.pulses[i].amp * ease((d + 5) / 11) * Math.exp(-Math.max(0, d - 6) / 12)); }
      const m = {
        open: smooth(k, OPEN, (x) => x.open * (1 - x.press)),
        wide: smooth(k, WIDE, (x) => x.shape),
        press: clamp(smooth(k, PRESS, (x) => x.press) * 1.15),
        glow: clamp(smooth(k, LIGHT, (x) => x.loud) * 1.3) * (0.18 + 0.82 * swell),
      };
      const b = clamp((k - shown) / BLEND);
      if (b < 1) for (const c in m) m[c] = was[k][c] + (m[c] - was[k][c]) * b;
      out[k] = m;
    }
  }

  return {
    push(utt, pcm) {
      const u = get(utt), all = new Int16Array(u.tail.length + pcm.length), from = u.f.length;
      all.set(u.tail); all.set(pcm, u.tail.length);
      while (u.f.length * HOP + SIZE / 2 <= u.base + all.length) { spectrum(all, u.f.length * HOP - SIZE / 2 - u.base); u.f.push(hear()); }
      const keep = clamp(u.f.length * HOP - SIZE / 2 - u.base, 0, all.length);
      u.tail = all.slice(keep); u.base += keep;
      if (u.f.length > from) shape(u, from);
    },
    words(utt, list) { // comes in batches, sometimes repeated, sometimes after the sound
      const u = utts.get(utt); let first = Infinity;
      if (!u) return; // words follow their sound; without it they belong to something already dropped
      for (const { w, s, e } of list || []) {
        if (!(e > s)) continue;
        const i = u.words.findIndex((x) => Math.abs(x.s - s) < 2), word = { w, s, e, lips: lipsIn(w) };
        if (i < 0) u.words.push(word); else u.words[i] = word;
        first = Math.min(first, s);
      }
      u.words.sort((x, y) => x.s - y.s);
      if (first < Infinity) shape(u, first / STEP);
    },
    at(utt, ms) {
      const u = utts.get(utt), k = ms / STEP + LEAD;
      if (!u || !(k > -Infinity)) return { open: 0, wide: 0, press: 0, glow: 0 };
      u.asked = Math.max(u.asked, k);
      return read(u, k);
    },
    drop(utt) { utts.delete(utt); },
  };
}
