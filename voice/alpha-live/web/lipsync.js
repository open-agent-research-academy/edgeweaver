// lipsync.js - hears the speech before the speaker plays it, and decides how the mouth moves.
//
// Every 10 ms of audio becomes a few numbers that say what a mouth would be doing, those become targets,
// and the targets are smoothed evenly in both directions. Smoothing that can see ahead adds no delay:
// the mouth starts to move a touch before the sound, as a real one does. What sound alone cannot tell (is a
// closure lips or tongue, is a vowel round) comes from the text, whose letters are found in the sound one by
// one. Everything is worked out when text or audio arrives; at() only looks the answer up.

const RATE = 24000, HOP = 240, SIZE = 512, STEP = 10; // a 21 ms window every 10 ms
const LEAD = 1.5;     // steps read ahead on top of the smoothing's own run-up: about the frame it takes to reach the screen
const SHUT = -23;     // dB under the voice's loud vowels: below this, lips or tongue have closed the mouth
const SETTLE = 36;    // steps behind the newest audio that may still change
const BLEND = 8;      // steps over which a late correction is folded in
const AHEAD = 250;    // steps behind the newest sound after which a word no longer moves, shown or not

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

// A word's letters as kinds of sound: a vowel, n hum, p stop, s hiss, f breath, l glide, * anything. `miss` is the price of doing
// without one, since English writes more than it says; `wide` is a shape the spelling gives away: "oo" round, "ee" spread.
const ROUND = /^(you|two?$|into|do$|who|mov|prov|los|soup|group|throu|[cw]ould|should|pu[lst]|full)/;
function sounds(word) {
  const w = word.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "").replace(/ph/g, "f").replace(/gh|^k(?=n)|^w(?=r)|(?<=m)b(?=s?$)|(?<=a)l(?=[mkf])/g, "").replace(/([^aeiou])\1/g, "$1");
  return (w.match(/[aeiou]+[wy]?|(?!^)y|[sct]h|ck|ng|./g) || word.match(/\p{N}/gu)?.fill("*") || ["*"]).flatMap((c, i, all) => {
    const next = all[i + 1] || "", vowel = /^[aeiou]/.test(c) || (c === "y" && i > 0), silent = c === "e" && i > 1 && /^[sd]?$/.test(next) && i >= all.length - 2 && !/^maybe|[^aeiou]le/.test(w);
    const kind = c === "*" ? c : vowel ? "a" : /^[mn]/.test(c) ? "n" : /^([szxj]|ch)/.test(c) || (c === "c" && /^[eiy]/.test(next)) ? "s" : /^([fvh]|th)/.test(c) ? "f" : /^[lrwy]/.test(c) ? "l" : "p";
    const wide = c === "w" || /oo|ew|ue|ui/.test(c) || (/[ou]/.test(c) && ROUND.test(w)) ? -1 : /^(ee|ea|ie|ey)$/.test(c) || (c === "y" && /[aeiou]/.test(w)) || (c === "e" && /^(be|he|me|we|she|maybe)$/.test(w)) ? 0.8 : /^[iy]$/.test(c) ? 0.4 : 0;
    const one = { code: KINDS.indexOf(kind), lip: /^[mbp]/.test(c), wide, miss: silent || /^[tdh]$/.test(c) ? 0.8 : 3.5, enter: silent ? 2 : kind === "*" ? 1 : 0.6, stay: STAY[KINDS.indexOf(kind)], a: -1, b: -1 };
    return /^[ptkcq]/.test(c) && kind === "p" ? [one, { code: 4, lip: false, wide: 0, miss: 0, enter: 0.3, stay: STAY[4], a: -1, b: -1 }] : [one]; // p, t and k may let out a puff of air
  });
}
// How badly 10 ms of sound (levels as in hear(), below) fits each kind, the fewest steps a kind lasts, and what each further one
// costs. Fitted on 25 recordings of four voices whose lip closures are known, tried on others; the numbers are not delicate.
const KINDS = ["a", "n", "p", "s", "f", "l", "_", "*"], LEAST = [4, 3, 3, 5, 3, 2, 2, 8], STAY = [0.05, 0.04, 0.14, 0, 0.14, 0.24, 0, 0.1], fit = new Float64Array(8);
const over = (x, unit) => (x > 0 ? x / unit : 0);
function weigh(x) {
  fit[0] = over(-9 - x.dip, 9) + over(-36 - x.clear, 6) + over(x.hiss - x.clear - 3, 6); fit[1] = over(x.dip + 9, 2) + over(-13 - x.voice, 5) + over(x.hiss + 35, 7); fit[2] = over(x.dip + 28, 5) + over(x.clear + 24, 6);
  fit[3] = over(-34 - x.hiss, 6) + over(x.clear + 15, 5); fit[4] = over(x.clear + 19, 6) + over(-43 - Math.max(x.hiss, x.upper), 6); fit[5] = over(-34 - x.clear, 7) + 0.3;
  fit[6] = over(x.voice + 24, 6); fit[7] = Math.min(fit[0], fit[1], fit[2], fit[3], fit[4], fit[5]) + 0.15; // a number can sound like anything
}
const HOPE = 14;      // a path this much dearer than the best one is given up
let trail = new Int16Array(0); // which way each step of the search came

export function createLipsync() {
  const utts = new Map();
  let ref = -20, heard = 0; // the voice's own loud-vowel level in dB, learned as it speaks

  const get = (utt) => {
    if (!utts.has(utt)) {
      utts.set(utt, { tail: new Int16Array(0), base: 0, f: [], out: [], words: [], pulses: [], asked: -Infinity, settled: 0, since: 0, placed: 0 });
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
      own: spread - round, wide: 0, loud: Math.max(clamp((db - ref + 26) / 22), 0.7 * breath), press: 0, shape: 0,
    };
  }

  // how much a closure sounds like lips and not tongue: longer, muffled, no hiss on release (fitted on labelled speech)
  function lipScore(f, a, b) {
    let hiss = -99, tilt = 0; const len = b - a + 1;
    for (let k = a; k <= b; k++) { hiss = Math.max(hiss, f[k].hiss); tilt += (f[k].upper - f[k].low) / len; }
    const p = 1 / (1 + Math.exp(5.86 - 0.26 * len + 0.033 * hiss + 0.094 * tilt + 0.081 * (f[b].hiss - f[b].upper)));
    return clamp((p - 0.38) / 0.2);
  }

  // Find the words in the sound. Word times are no use for lips: the services' own are up to a quarter of a second out, a guess can
  // be a whole second out, and some voices have none. But the text is always here before its sound. So its letters are laid along
  // the sound in order, each where it fits best, going without one that was not said: a shortest path through the words not yet shown.
  function place(u) {
    const { f, words, since } = u, N = f.length - since, list = words.slice(u.settled, u.settled + 6 + Math.ceil(N / 18)); if (N < 4 || !list.length) return 0;
    for (let k = Math.max(since, u.placed - 18); k < f.length; k++) { let top = -99; for (let i = Math.max(0, k - 11); i <= Math.min(f.length - 1, k + 18); i++) top = Math.max(top, f[i].clear); f[k].dip = f[k].clear - top; } // under the loudest moment nearby
    const gap = (enter, miss = 0, stay = 0) => ({ code: 6, miss, enter, stay }), parts = [...list.flatMap((w) => [w.first ? gap(0, 4) : w.fresh ? gap(0) : gap(1.3, 0, 0.12), ...w.sounds]), gap(0)], J = parts.length; // silence belongs before a sentence and after a comma
    let S = 0; for (const p of parts) { p.at = S; p.was = p.a * 4096 + p.b; p.a = p.b = -1; S += LEAST[p.code]; p.end = S - 1; }
    if (trail.length < N * S) trail = new Int16Array(N * S * 1.5);
    let now = new Float64Array(S).fill(1e9), next = now.slice(), lo = 0, hi = J, s = 0; const done = new Float64Array(J + 1), who = new Int16Array(J + 1).fill(-1); // done[j]: the best price with the first j parts behind us
    for (let j = 0; j < J; j++) done[j + 1] = done[j] + parts[j].miss;
    for (let k = 0; k < N; k++) {
      weigh(f[since + k]); const row = k * S; let best = 1e9;
      for (let j = lo; j < hi; j++) { const p = parts[j], c = fit[p.code], end = p.end, long = now[end] + p.stay; let v = done[j] + p.enter, from = who[j]; p.low = 1e9;
        for (let i = p.at; i < end; i++) { const x = v + c; next[i] = x; if (x < p.low) p.low = x; trail[row + i] = from; v = now[i]; from = i; }
        if (long < v) { v = long; from = end; } v += c; next[end] = v; if (v < p.low) p.low = v; trail[row + end] = from; if (p.low < best) { best = p.low; s = p.at; } }
      [now, next] = [next, now]; done[lo] = 1e9;
      while (parts[lo].low > best + HOPE) done[++lo] = 1e9; // behind us for good
      let j = lo; for (; j < J && (j < hi || done[j] < best + HOPE); j++) { const p = parts[j], without = done[j] + p.miss, said = now[p.end] <= without; done[j + 1] = said ? now[p.end] : without; who[j + 1] = said ? p.end : who[j]; }
      while (j > lo + 1 && done[j - 1] > best + HOPE && !(j <= hi && parts[j - 1].low < best + HOPE)) j--;
      if (j < hi) { now.fill(1e9, parts[j].at, parts[hi - 1].end + 1); next.fill(1e9, parts[j].at, parts[hi - 1].end + 1); } hi = j;
    }
    for (let i = s; i <= parts[hi - 1].end; i++) if (now[i] < now[s]) s = i; // the newest sound may stop anywhere in the text
    for (let k = N - 1, j = J - 1; k >= 0 && s >= 0; s = trail[k * S + s], k--) { while (parts[j].at > s) j--; const p = parts[j]; p.a = since + k; if (p.b < 0) p.b = since + k + 1; }
    let moved = f.length; for (const p of parts) if (p.code !== 6 && p.was !== p.a * 4096 + p.b) moved = Math.min(moved, p.a < 0 ? 1e9 : p.a, p.was < 0 ? 1e9 : Math.floor(p.was / 4096)); // from here on something changed
    u.placed = f.length;
    for (const w of list) { const said = w.sounds.filter((x) => x.b > 0); w.from = said[0]?.a ?? -1; w.to = said.at(-1)?.b ?? -1; }
    for (let i = u.settled; i < words.length && words[i].to < Math.max(u.asked - 120, f.length - AHEAD); i++) if (words[i].to > 0) { u.settled = i + 1; u.since = words[i].to; }
    return moved;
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
    const known = words.filter((w) => w.to > 0), t0 = known.length ? known[0].from - 8 : Infinity, t1 = known.length ? known.at(-1).to + 4 : -Infinity;
    for (const [s, e] of runs) {
      if (e - s > 14) { // a pause: the lips may close it, or gather just before the next sound
        if ((s < t0 || s > t1) && f[s + 2].low > -22) press(s, s + 6, lipScore(f, s, s + 5));
        if ((e < t0 || e > t1) && e < n - 1) press(e - 6, e, lipScore(f, e - 5, e));
      } else if ((s + e) / 2 < t0 || (s + e) / 2 > t1) press(s, e, lipScore(f, s, e));
    }
    // a soft m between vowels only dips; without a word to name it, let the mouth half close
    for (let k = a + 4; k < n - 4; k++) if ((k < t0 || k > t1) && f[k].clear >= SHUT && f[k].low > -12 && f[k].hiss < -32 && f[k].upper - f[k].low < -14
      && f[k].clear <= Math.min(...f.slice(k - 4, k + 5).map((x) => x.clear)) && Math.min(peak(k - 9, k), peak(k, k + 9)) - f[k].clear > 8) press(k - 3, k + 3, 0.8);
    for (const w of known) for (const x of w.sounds) if (x.lip && x.b > from - 9) {
      let i = x.a, j = x.b - 1;
      if (x.code === 2) { j = Math.min(j, i + 14); while (j - i < 7 && f[i - 1]?.clear < -40) i--; while (j - i < 7 && f[j + 1]?.clear < -40) j++; } // beside silence, a stop is seen for longer than it is heard
      if (j - i < 4) { i = Math.floor((i + j) / 2) - 2; j = i + 4; } // and never too briefly to see
      press(i, j);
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
    for (const w of u.words) { // take the steepest rise nearby
      let k = w.from, best = 6; if (!(w.to > 0)) continue;
      const s = k; for (let i = s - 5; i <= s + 7; i++) { const rise = at(i + 2).voice - at(i - 1).voice - Math.abs(i - s) * 0.5; if (rise > best) { best = rise; k = i; } }
      swell(Math.max(0, k), w.to, true, w.w.length < 4);
    }
    u.pulses.sort((p, q) => p.k - q.k);
  }

  // rebuild the track from step `from` on, never touching what has already been shown
  function shape(u, from) {
    const { f, out } = u, n = f.length; if (!n) return;
    if (n - u.placed >= 12 || n - u.asked < 60) from = Math.min(from, place(u)); const a = clamp(Math.floor(from) - SETTLE, 0, n);
    pulses(u, a, n, closures(u, a, n));
    const lo = Math.max(0, a - 8), shown = Math.ceil(u.asked), was = [];
    for (let k = Math.max(0, lo - 9); k < n; k++) f[k].wide = f[k].own;
    for (const w of u.words) if (w.to > lo - 9) for (const x of w.sounds) if (x.code === 0 || x.wide) for (let k = Math.max(0, lo - 9, x.a); k < x.b; k++) f[k].wide = x.wide || clamp(f[k].own, -0.2, 0.4); // only a spelled-out "oo" or "w" may purse the lips
    for (let k = lo; k <= shown + BLEND; k++) was[k] = read(u, k);
    const smooth = (k, g, pick) => { let s = 0; const h = g.length >> 1; for (let i = -h; i <= h; i++) if (k + i >= 0) s += g[i + h] * pick(f[Math.min(n - 1, k + i)]); return s; };
    for (let k = Math.max(0, lo - 4); k < n; k++) f[k].shape = smooth(k, SHAPE, (x) => x.wide * x.weight) / (smooth(k, SHAPE, (x) => x.weight) + 0.08); // lips keep their shape through a consonant
    let p = 0;
    for (let k = lo; k < n; k++) {
      while (p + 1 < u.pulses.length && u.pulses[p + 1].k - 5 <= k) p++;
      let swell = 0; for (let i = Math.max(0, p - 2); i <= p && i < u.pulses.length; i++) { const d = k - u.pulses[i].k; swell = Math.max(swell, u.pulses[i].amp * ease((d + 5) / 11) * Math.exp(-Math.max(0, d - 6) / 12)); }
      const m = {
        open: smooth(k, OPEN, (x) => (x.wide === -1 ? Math.min(x.open, 0.4) : x.open) * (1 - x.press)), // however loud, an "oo" is a small opening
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
    say(utt, text) { // each sentence, before its sound
      const u = get(utt); let fresh = true, first = u.words.length > 0; if (!first) u.since = u.f.length; // sound that came without its text stays without
      for (const [w, stop] of text.normalize("NFC").matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’]*([^\p{L}\p{N}\s]*)/gu)) { u.words.push({ w, first, fresh, from: -1, to: -1, sounds: sounds(w) }); fresh = Boolean(stop); first = false; }
    },
    // where the i-th word (a run of letters or digits) begins, in ms of the sound; one that was not found begins with the next
    when(utt, i) { const w = utts.get(utt)?.words; for (; w && i < w.length; i++) if (w[i].from >= 0) return w[i].from * STEP; return null; },
    at(utt, ms) {
      const u = utts.get(utt), k = ms / STEP + LEAD;
      if (!u || !(k > -Infinity)) return { open: 0, wide: 0, press: 0, glow: 0 };
      u.asked = Math.max(u.asked, k);
      return read(u, k);
    },
    drop(utt) { utts.delete(utt); },
  };
}
