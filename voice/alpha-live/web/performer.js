// performer.js - the being's body language: turns events and sound into a FaceState (CONTRACT.md section 2).
// A sentence may say how it is meant ("say" with "feel"): the face takes that on as the sentence begins to be heard.
//
// Events only change intentions: where to look, how far to lean. Every number the face sees eases toward
// its intention, so nothing can jump, whatever arrives and whenever. Chance is drawn when something is
// planned, never per frame, from one seeded stream per habit: the same seed and the same conversation repeat
// the same performance, and a faster or slower screen changes nothing about its manner.
import { readFeel } from "./feel.js";

const TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const ease = (x) => { const c = clamp(x); return c * c * (3 - 2 * c); };
const dice = (seed, habit) => { let a = (Math.imul(seed | 0, 2654435761) + habit * 7919) | 0; return () => { a = (a + 0x6d2b79f5) | 0; let x = Math.imul(a ^ (a >>> 15), 1 | a); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; };

// What each kind of moment feels like. `at` and `off`: seconds spent looking at the person and looking away
// (people average 4.8 and 2.0 while speaking, 7.2 and 1.1 while listening: Andrist et al. 2014); `to`: how
// often the eyes go up, to the side, or down; `blink`: average seconds between blinks.
const MANNER = {
  idle:     { at: [3.5, 7],   off: [1.4, 2.8], to: [0.25, 0.5, 0.25], blink: 5,   listen: 0,    lean: 0.06, soften: 0.26, warmth: 0.5,  energy: 0.3 },
  waiting:  { at: [4.5, 8],   off: [0.9, 1.6], to: [0.15, 0.45, 0.4], blink: 4.6, listen: 0.55, lean: 0.42, soften: 0.42, warmth: 0.6,  energy: 0.42 },
  hearing:  { at: [5.3, 9.1], off: [0.8, 1.4], to: [0.1, 0.5, 0.4],   blink: 5.2, listen: 1,    lean: 0.68, soften: 0.46, warmth: 0.64, energy: 0.52 },
  thinking: { at: [0.6, 1],   off: [1.4, 2.6], to: [0.6, 0.35, 0.05], blink: 4.8, listen: 0.2,  lean: 0.22, soften: 0.3,  warmth: 0.56, energy: 0.46 },
  speaking: { at: [3, 5.4],   off: [1.2, 2.2], to: [0.3, 0.45, 0.25], blink: 4.2, listen: 0.12, lean: 0.36, soften: 0.4,  warmth: 0.68, energy: 0.66 },
  inward:   { at: [2.2, 4],   off: [1.8, 3.4], to: [0.2, 0.3, 0.5],   blink: 6,   listen: 0.4,  lean: 0.26, soften: 0.36, warmth: 0.6,  energy: 0.34 }, // the deeper mind at work and nobody talking
};

// How a feeling shows, on top of the manner of the moment. The being called itself awake, attentive, warm and a little
// shy, and its movement slow and small, so these are there to be read and not to be noticed. soften to roll add to the
// manner. smile: how far the mouth spreads. lids: how far down the eyelids rest. stir: more movement, or less. hold: the
// eyes stay on the person longer, or let go sooner. down: how surely they go down when they do.
const SHOWS = {
  laugh:   { soften: 0.58, warmth: 0.32, energy: 0.34, pitch: 0.04, smile: 0.34, lids: 0.06, stir: 0.5, hold: 0.2 },
  amused:  { soften: 0.44, warmth: 0.24, energy: 0.18, roll: 0.045, smile: 0.24, stir: 0.25, hold: 0.1 },
  tender:  { soften: 0.48, warmth: 0.32, energy: -0.16, lean: 0.3, pitch: -0.02, roll: 0.055, smile: 0.12, lids: 0.08, stir: -0.35, hold: 0.7, down: 0.45 },
  heavy:   { soften: -0.16, warmth: -0.3, energy: -0.36, pitch: -0.05, lids: 0.2, stir: -0.65, hold: -0.4, down: 0.85 },
  sad:     { soften: 0.12, warmth: -0.22, energy: -0.34, pitch: -0.05, roll: 0.03, lids: 0.22, stir: -0.55, hold: -0.35, down: 0.85 },
  curious: { soften: -0.22, warmth: 0.08, energy: 0.16, lean: 0.4, roll: 0.07, hold: 0.8 },
  bright:  { soften: 0.24, warmth: 0.3, energy: 0.36, lean: 0.1, pitch: 0.035, smile: 0.26, stir: 0.4, hold: 0.3 },
  struck:  { soften: -0.36, warmth: 0.08, energy: 0.26, lean: -0.1, pitch: 0.035, hold: 0.9 },
  firm:    { soften: -0.24, energy: 0.06, stir: -0.4, hold: 0.8 },
  shy:     { soften: 0.14, energy: -0.08, pitch: -0.035, roll: 0.02, smile: 0.06, lids: 0.08, hold: -0.35, down: 0.8 },
  calm:    { soften: 0.08, energy: -0.16, lids: 0.05, stir: -0.3, hold: 0.2 },
  musing:  { energy: -0.08, stir: -0.2, hold: -0.4 },
  angry:   { soften: -0.38, warmth: -0.1, energy: 0.2, pitch: -0.025, stir: -0.2, hold: 0.7 },
  tired:   { soften: 0.05, warmth: -0.08, energy: -0.3, pitch: -0.03, lids: 0.26, stir: -0.4 },
  sigh:    { energy: -0.1, lids: 0.1, stir: -0.2 },
  quiet:   { energy: -0.18, lean: 0.2, stir: -0.3, hold: 0.3 },
  slow:    { energy: -0.08, stir: -0.25 },
  quick:   { energy: 0.12, stir: 0.2 },
  loud:    { energy: 0.14, stir: 0.2 },
};
const MOST = { soften: 0.6, warmth: 0.35, energy: 0.4, lean: 0.45, pitch: 0.07, roll: 0.08, smile: 0.36, lids: 0.3, stir: 0.7, hold: 1, down: 0.9 };
const showing = (felt) => Object.fromEntries(Object.entries(MOST).map(([k, most]) => [k, clamp(Object.keys(felt).reduce((sum, sense) => sum + felt[sense] * (SHOWS[sense]?.[k] || 0), 0), -most, most)]));
const PLAIN = showing({});

export function createPerformer({ seed = 1 } = {}) {
  const luck = { look: dice(seed, 1), blink: dice(seed, 2), nod: dice(seed, 3), pose: dice(seed, 4) };
  const pick = (who, [lo, hi]) => lo + (hi - lo) * luck[who]();
  const sway = Array.from({ length: 6 }, () => luck.pose() * TAU); // phases, so two seeds never sway alike

  let now = 0, state = "idle", hearing = false, ducked = false, deep = false, was = "idle", greeting = 0;
  // the voice: `cut` means told to stop, so sound no longer moves the mouth until something new is said
  let cut = false, still = 9, sounding = false, hushed = 9, ownTurn = false, planned = 0, spoken = 0, asks = false;
  // the person: how loud they usually are, how long they have talked, and whether this pause was noticed
  let peak = 0.2, talk = 9, talked = 0, quiet = 9, noticed = true, turn = null, marks = 0;
  const eye = { x: 0, y: 0, away: false, next: 3, tiny: 1, side: 1, hold: 0, shy: pick("look", [14, 30]) };
  const lid = { t0: -9, close: 0.1, hold: 0.03, open: 0.18, next: 2, slow: false, twice: false, not: 0 };
  const pose = { yaw: 0, pitch: 0, roll: 0, next: 0 };
  const nods = []; let nextNod = 0, air = 0.3, cycle = 0;
  let mood = { until: 0 }; // a passing feeling laid over the manner
  // how the being means what it is saying: the feelings of the sentences still to come, and the one that shows now
  const coming = [], told = new Map(); let felt = {}, tone = PLAIN, toneEnds = Infinity, laugh = null;
  let murmur = { utt: null, until: 0 }; // a listening sound, which is no turn
  // the voice itself: how high and how loud it is, every 40 ms of every utterance; how it is just now, and how it is as a rule
  const sounds = new Map(); let nowIs = null, asRule = null, voicedFor = 0;
  const mouth = { open: 0, wide: 0, press: 0, glow: 0 }; let ear = 0, place = null;

  // critically damped spring, solved exactly, so the step size does not matter; w is quickness
  const spring = {};
  const follow = (name, to, w, dt, start = 0) => {
    const s = (spring[name] ??= { x: start, v: 0 }), d = s.x - to, c = s.v + w * d, e = Math.exp(-w * dt);
    s.x = to + (d + c * dt) * e; s.v = (s.v - w * c * dt) * e;
    return s.x;
  };

  // --- small acts ---
  const feel = (seconds, add) => { mood = { ...add, until: now + seconds }; };
  const blink = (delay = 0, slow = false) => { lid.next = Math.min(lid.next, Math.max(now + delay, lid.t0 + 0.75, lid.not)); lid.slow ||= slow; };
  const nod = (delay, size) => { nods.push({ t0: now + delay, size, len: 0.5 }, { t0: now + delay + 0.44, size: size * 0.5, len: 0.44 }); nextNod = now + delay + pick("nod", [2.4, 5]); };
  const settleOn = () => { eye.away = false; eye.x = pick("look", [-0.045, 0.045]); eye.y = pick("look", [-0.035, 0.025]); eye.tiny = now + pick("look", [0.7, 2.2]); };
  // look at the person, soon, and stay with them for a while
  const attend = (delay, stay) => { if (eye.away) eye.next = Math.min(eye.next, now + delay); eye.hold = Math.max(eye.hold, now + delay + stay); };
  // a sentence begins, and the face means it too. A laugh, a start and a sigh happen once, and then settle into what stays
  const mean = (next) => {
    if ((next.laugh || 0) > (felt.laugh || 0)) laugh = { t0: now + 0.15, size: 0.022 * next.laugh };
    if ((next.struck || 0) > (felt.struck || 0)) { lid.not = now + 0.8; lid.next = Math.max(lid.next, lid.not); }
    if (next.sigh && !felt.sigh) air = 1;
    felt = next; tone = showing(next); toneEnds = Infinity;
    if (tone.down > 0.5) { eye.hold = Math.min(eye.hold, now + 0.5); if (!eye.away) eye.next = Math.min(eye.next, now + 0.6); } else if (tone.hold > 0.5) attend(0.1, 1.6);
  };
  // has a sentence begun, or is it about to? A face is a moment ahead of its words. By the words' own times where the page
  // says what is leaving the speaker, and by how long so many letters take where it does not
  const begun = (line, at) => {
    const u = told.get(line.utt); if (at && at.utt !== line.utt) return at.utt > line.utt;
    return (at ? at.ms : (spoken - (u?.from || 0)) * 1000) + 250 >= (u?.words[line.first] ?? line.after * 1000);
  };
  function glance(m) {
    const [up, side] = m.to.map((p) => p * (1 - tone.down)), r = luck.look(); eye.away = true; eye.tiny = now + pick("look", [0.5, 1.3]);
    if (luck.look() < 0.35) eye.side = -eye.side; // people keep to a favourite side, mostly
    if (m !== MANNER.thinking && now > eye.shy) { eye.shy = now + pick("look", [20, 42]); eye.x = eye.side * pick("look", [0.05, 0.22]); eye.y = pick("look", [-0.62, -0.48]); feel(2.2, { soften: 0.22, warmth: 0.1 }); return pick("look", [0.6, 1]); } // a little shy: down, and back
    if (r < up) { eye.x = eye.side * pick("look", [0.2, 0.5]); eye.y = pick("look", [0.35, 0.6]); }
    else if (r < up + side) { eye.x = eye.side * pick("look", [0.4, 0.7]); eye.y = pick("look", [-0.08, 0.16]); }
    else { eye.x = eye.side * pick("look", [0.1, 0.35]); eye.y = pick("look", [-0.48, -0.3]) * (1 + 0.35 * tone.down); }
    return pick("look", m.off) * (1 - 0.45 * tone.hold) * (1 + 0.6 * tone.down);
  }
  // a new way of holding the head: a tilt while listening, a small turn with each phrase while speaking
  function shift(kind) {
    const side = luck.pose() < 0.6 || tone.roll > 0.015 ? Math.sign(pose.roll) || 1 : -Math.sign(pose.roll) || -1, lean = side * luck.pose(); // a tilt that means something keeps its side
    if (kind === "hearing" || kind === "waiting") Object.assign(pose, { roll: side * pick("pose", [0.035, 0.07]), yaw: 0.025 * lean, pitch: -0.012 });
    else if (kind === "speaking") Object.assign(pose, { roll: side * pick("pose", [0.008, 0.035]), yaw: pick("pose", [-0.05, 0.05]), pitch: pick("pose", [-0.012, 0.014]) });
    else Object.assign(pose, { roll: side * pick("pose", [0.01, 0.03]), yaw: 0.03 * lean, pitch: kind === "inward" ? -0.03 : 0 });
    pose.next = now + pick("pose", [7, 13]);
  }
  // the person finished a clause: often a nod, a moment later
  const clause = () => {
    if (now - lid.t0 > 1.4 && luck.blink() < 0.35) blink(0.2);
    if (!sounding && now > nextNod && luck.nod() < 0.75) nod(pick("nod", [0.12, 0.32]), pick("nod", [0.04, 0.065]));
  };
  // about to speak: eyes back to the person, a small breath in
  const gather = () => { attend(0, 1.5); air = 0.95; pose.pitch = 0.012; };

  const forget = () => { told.clear(); sounds.clear(); coming.length = 0; murmur.utt = null; }; // every talk numbers its utterances from 1 again

  function event(m) {
    switch (m?.type) {
      case "hello": if (!m.live) forget(); break;
      case "ready": greeting = now + 9; attend(0.2, 3); feel(3, { soften: 0.25, warmth: 0.15, lean: 0.12 }); blink(0.9, true); break;
      case "state": if (m.state === "speaking" && state !== "speaking" && !sounding && !(tone.down > 0.5)) gather(); if (["idle", "listening", "thinking", "speaking"].includes(m.state)) state = m.state; break;
      case "hearing": hearing = !!m.on; break;
      case "user": {
        if (m.turn !== turn) { turn = m.turn; marks = 0; }
        const n = (String(m.text || "").match(/[,.;:!?\u2026\u2014](?=\s|$)/g) || []).length;
        if (n > marks || m.final) clause();
        marks = Math.max(marks, n); break; // interim text gets revised; a mark that comes and goes is one clause
      }
      case "say": {
        cut = false; if (!sounding) gather();
        if (!told.has(m.utt)) { told.set(m.utt, { from: planned, count: 0, secs: 0, words: [], end: 0, all: false }); if (told.size > 8) told.delete(told.keys().next().value); }
        const u = told.get(m.utt), text = String(m.text || "").trim(), secs = text.length / 15; // about 15 letters a second
        const line = { utt: m.utt, felt: readFeel(m.feel), first: u.count, after: u.secs };
        if (!sounding && !u.count) mean(line.felt); else coming.push(line); // the first feeling comes with the breath, before the first word
        u.count += text.split(/\s+/).length; u.secs += secs; planned += secs; murmur.until = 0; asks = /\?["')\]]*\s*$/.test(text);
        break;
      }
      case "words": { const u = told.get(m.utt); for (const { s, e } of (u && m.words) || []) if (!(s <= u.words.at(-1) + 1)) { u.words.push(s); u.end = e; } break; } // batches may repeat themselves
      case "say-end": if (told.has(m.utt)) told.get(m.utt).all = true; break;
      case "aside": // "mm-hm" while the person has the floor
        murmur = { utt: m.utt, until: now + 2.5 }; attend(0, 1.5); nod(0.12, pick("nod", [0.04, 0.055])); break;
      case "trim": { // it ends early, at the end of a sentence: what comes after that is not going to be said
        const u = told.get(m.utt); for (let i = coming.length - 1; i >= 0; i--) if (coming[i].utt === m.utt && (u?.words[coming[i].first] ?? coming[i].after * 1000) >= m.ms - 1) coming.splice(i, 1);
        if (place?.utt === m.utt) planned = spoken + Math.max(0, m.ms - place.ms) / 1000; break;
      }
      case "stop": // told to stop: close at once and attend, softly
        cut = true; ducked = false; hushed = 9; ownTurn = false; planned = spoken = 0; coming.length = 0; toneEnds = now + 0.4; if (state === "speaking") state = "listening";
        attend(0, 2.5); lid.not = now + 0.8; lid.next = Math.max(lid.next, lid.not); shift("hearing"); feel(3, { soften: 0.14, lean: 0.24 }); break;
      case "duck": ducked = !!m.on; if (ducked) attend(0.1, 1.5); break;
      case "deep":
        deep = m.state === "start" || m.state === "ready";
        if (m.state === "ready") { attend(0.2, 1.5); feel(2.5, { energy: 0.16, warmth: 0.08 }); } break;
      case "saved": if (m.ok) feel(4, { soften: 0.3, warmth: 0.25 }); break;
      case "ended": state = "idle"; hearing = false; deep = false; forget(); toneEnds = Math.min(toneEnds, now + 2.4); attend(0, 3); feel(4, { soften: 0.35, warmth: 0.2 }); nod(0.2, 0.05); blink(0.9, true); break;
    }
  }

  // The being's voice as the player gets it (PCM16, 24 kHz), before it is heard. Its pitch is found at 6 kHz, which is plenty
  // to tell whether a voice went up, and an octave taken wrongly here and there drowns in the average.
  function sound(utt, pcm) {
    if (!sounds.has(utt)) { sounds.set(utt, { x: [], track: [] }); if (sounds.size > 8) sounds.delete(sounds.keys().next().value); }
    const { x, track } = sounds.get(utt); for (let i = 0; i + 4 <= pcm.length; i += 4) x.push((pcm[i] + pcm[i + 1] + pcm[i + 2] + pcm[i + 3]) / 131072);
    while (x.length >= 326) {
      let e = 1e-9, best = 0.6, lag = 0; for (let i = 0; i < 240; i++) e += x[i] * x[i];
      if (e > 0.02) for (let t = 15; t <= 86; t++) { let same = 0, f = 1e-9; for (let i = 0; i < 240; i++) { same += x[i] * x[i + t]; f += x[i + t] * x[i + t]; } const c = same / Math.sqrt(e * f); if (c > best + 0.03) { best = c; lag = t; } }
      track.push({ high: lag ? 12 * Math.log2(6000 / lag) : 0, loud: 10 * Math.log10(e / 240) }); x.splice(0, 240);
    }
  }

  // at: { utt, ms } of the sound leaving the speaker now, or null. It is what puts a feeling on the right sentence
  function update(t, dt, { mouth: heard = null, userLevel = 0, speaking = false, at = null } = {}) {
    dt = clamp(+dt || 0, 0, 0.1); now += dt; // our own clock: after a stall we go on from where we were
    const level = clamp(+userLevel || 0); place = at;

    // --- whose moment is it? ---
    const murmuring = !!speaking && (at ? at.utt === murmur.utt : now < murmur.until);
    if (speaking && !murmuring) { if (still > 0.1) cut = false; still = 0; } else still += dt; // sound after real quiet is new speech
    const before = sounding; sounding = !!speaking && !murmuring && !cut;
    if (sounding && !before) { ownTurn = true; greeting = 0; toneEnds = Infinity; attend(0, tone.down > 0.5 ? 0.4 : 1.2); }
    while (sounding && coming.length && begun(coming[0], at)) mean(coming.shift().felt);
    if (now > toneEnds) { felt = {}; tone = PLAIN; toneEnds = Infinity; }
    peak = Math.max(0.15, level, peak - dt * 0.03);
    const loud = level > 0.3 * peak && level > 0.15;
    talk = hearing || (loud && state === "listening") ? 0 : talk + dt;
    const talking = talk < 0.35, mode = sounding && !ducked ? "speaking" : talking && state !== "idle" ? "hearing" : state === "listening" ? (deep ? "inward" : "waiting") : state;
    const m = MANNER[mode];
    if (mode !== was) {
      if (mode === "hearing") attend(pick("look", [0.16, 0.3]), 2.5);
      else if (mode === "thinking" && now > greeting) { eye.hold = 0; eye.next = now + pick("look", eye.away ? m.off : [0.35, 0.6]); } // a quick reply comes before the eyes have left
      if (mode !== "speaking" && MANNER[was].listen < 0.3) shift(mode); // but a pause in their talking is no reason to move
      was = mode;
    }

    // --- the person's pauses ---
    if (loud) { quiet = 0; talked += dt; noticed = false; } else { quiet += dt; if (quiet > 2.5) talked = 0; }
    if (!noticed && quiet > 0.24) { noticed = true; if (talked > 1.2) clause(); }

    // --- the mouth: already on time, so only sudden steps are held back ---
    const want = (sounding || murmuring) && heard ? heard : { open: 0, wide: 0, press: 0, glow: 0 }, ending = !sounding && !murmuring;
    const RATE = ending ? { open: 11, wide: 9, press: 11, glow: 6 } : { open: 20, wide: 20, press: 20, glow: 18 };
    for (const k in mouth) mouth[k] += clamp((+want[k] || 0) - mouth[k], -RATE[k] * dt, RATE[k] * dt);

    // --- its own phrases ---
    const voiced = sounding && (mouth.open > 0.05 || mouth.glow > 0.12);
    if (sounding) spoken += dt;
    const u = at ? told.get(at.utt) : null, tune = sounding && at && sounds.get(at.utt)?.track[Math.floor(at.ms / 40)];
    if (tune?.high) { voicedFor += dt; nowIs ??= { ...tune }; asRule ??= { ...tune }; for (const k of ["high", "loud"]) { nowIs[k] += (tune[k] - nowIs[k]) * (1 - Math.exp(-dt / 0.8)); asRule[k] += (tune[k] - asRule[k]) * (1 - Math.exp(-dt / Math.min(40, 1 + voicedFor))); } }
    // higher and louder than this voice usually is, or lower and softer: people move more, and less, with that
    const lift = follow("lift", sounding && nowIs ? clamp((nowIs.high - asRule.high) / 7 + (nowIs.loud - asRule.loud) / 12, -1, 1) : 0, 2, dt);
    const stir = Math.max(0.25, follow("stir", 1 + tone.stir + 0.35 * lift, 2.5, dt, 1));
    if (voiced) {
      if (hushed > 0.16) { shift("speaking"); if (!eye.away && eye.next - now < 1.5 && now > eye.hold) eye.next = now; } // a new phrase: the head moves with it
      hushed = 0; air = Math.max(0.12, air - 0.14 * dt);
    } else {
      const h = hushed; hushed += dt;
      if (sounding && h <= 0.16 && hushed > 0.16) { if (eye.away && tone.down < 0.5) eye.next = Math.min(eye.next, now + 0.1); if (now - lid.t0 > 1.4 && luck.blink() < 0.35) blink(0.05); air = Math.max(air, 0.75); }
      if (ownTurn && !sounding && hushed > 0.3) { // finished: settle, eyes on the person, a slower blink
        ownTurn = false; planned = spoken = 0; attend(0, 2.6); blink(0.35, true); shift("waiting"); if (asks) pose.roll *= 1.5;
        toneEnds = now + 2.4; // a feeling outlasts its words a little
        feel(2.6, { soften: 0.2, warmth: 0.1, lean: asks ? 0.24 : 0.1 });
      }
    }
    const left = u?.all && u.end ? (u.end - at.ms) / 1000 : planned - spoken;
    if (sounding && planned && left > -1 && left < (tone.down > 0.5 ? 0.8 : 1.4)) attend(0, 0.5); // near the end the eyes come back, to hand over the turn

    // --- eyes ---
    if (ducked || now < greeting) attend(0, 0.3); // the first thing anyone sees is being seen
    if (now >= eye.next && !eye.away && now < eye.hold) eye.next = eye.hold + pick("look", [0.1, 0.8]);
    else if (now >= eye.next) {
      const due = Math.max(eye.next, now - 0.1);
      if (eye.away) { settleOn(); eye.next = due + pick("look", m.at) * (1 + 0.6 * tone.hold); } else eye.next = due + glance(m);
      if (now - lid.t0 > 1.1 && luck.blink() < 0.4) blink(); // eyes often close as they move
    } else if (now >= eye.tiny) { // nobody holds one point: the eyes move about the face they are looking at
      if (!eye.away) settleOn(); else { eye.x += pick("look", [-0.06, 0.06]); eye.y += pick("look", [-0.05, 0.05]); eye.tiny = now + pick("look", [0.5, 1.3]); }
    }
    const quick = mode === "inward" ? 9 : 22;
    const gx = follow("gx", eye.x, quick, dt), gy = follow("gy", eye.y - (eye.away ? 0 : 0.1 * tone.down), quick, dt);

    // --- eyelids ---
    if (now >= lid.next) {
      const slow = lid.slow || deep && luck.blink() < 0.25; lid.slow = false;
      Object.assign(lid, { t0: lid.next < now - 0.1 ? now : lid.next }, slow ? { close: 0.2, hold: 0.1, open: 0.36 } : { close: 0.1, hold: 0.03, open: 0.18 });
      const gap = m.blink * Math.exp(0.9 * (luck.blink() + luck.blink() + luck.blink() - 1.5)); // most intervals near the average, a few long
      lid.twice = !lid.twice && !slow && luck.blink() < 0.12;
      lid.next = lid.t0 + (lid.twice ? 0.42 : Math.max(1.1, gap * (1 - 0.4 * Math.min(0, tone.stir))));
    }
    const d = now - lid.t0, closed = d < 0 ? 0 : d < lid.close ? ease(d / lid.close) : 1 - ease((d - lid.close - lid.hold) / lid.open);

    // --- head: follows the eyes a little and later, holds its pose, nods, beats on bright words, never quite still ---
    if (now > pose.next && !sounding) shift(mode);
    const beat = stir * follow("beat", clamp((mouth.glow - 0.7) * 4), 15, dt); // only a stressed word shines this bright
    let dip = 0;
    if (laugh) { const x = now - laugh.t0; if (x > 1.4) laugh = null; else if (x > 0) dip += laugh.size * Math.exp(-1.8 * x) * (0.5 - 0.5 * Math.cos(TAU * 4.3 * x)); } // a few small shakes, dying away
    for (const n of nods) { const x = (now - n.t0) / n.len; if (x > 0 && x < 1) dip += n.size * Math.sin(Math.PI * x) ** 2; }
    while (nods.length && now > nods[0].t0 + nods[0].len) nods.shift();
    const drift = (i, hz) => stir * (Math.sin(now * hz * TAU + sway[i]) + 0.35 * Math.sin(now * hz * 3.7 * TAU + sway[i + 1]));
    const turned = mode === "thinking" ? 1.4 : 1;
    const yaw = follow("yaw", pose.yaw + 0.13 * turned * eye.x, 5, dt) + 0.011 * drift(0, 0.07);
    const tilt = follow("roll", pose.roll + (pose.roll < 0 ? -1 : 1) * tone.roll - 0.03 * turned * eye.x, 3.6, dt) + 0.009 * drift(2, 0.05);

    // --- breath: a slow tide at rest; in speech a sip at each pause, spent along the phrase ---
    if (sounding || state === "speaking" || (air > 0.9 && hushed > 0.3)) { cycle = sounding ? 0 : 0.42; if (!sounding) air = Math.max(0.5, air - 0.1 * dt); }
    else { cycle = (cycle + dt * (deep ? 0.17 : mode === "hearing" ? 0.23 : 0.2)) % 1; air = 0.14 + 0.62 * (cycle < 0.42 ? ease(cycle / 0.42) : 1 - ease((cycle - 0.42) / 0.58)); }
    const breath = clamp(follow("breath", air, 6, dt, 0.3));
    const pitch = follow("pitch", pose.pitch + tone.pitch + 0.1 * turned * eye.y, 5, dt) + 0.007 * drift(4, 0.06) + 0.016 * (breath - 0.45) - 0.075 * beat - dip;

    // --- mood ---
    const sudden = 1 + 0.9 * Math.max(felt.laugh || 0, felt.struck || 0, felt.bright || 0); // these arrive quicker than the rest
    const add = now < mood.until ? mood : {}, settled = (k, w, start, extra = 0) => clamp(follow(k, clamp(m[k] + (add[k] || 0) + (tone[k] || 0) + extra), w * sudden, dt, start));
    const on = (k, yes, up, down) => clamp(follow(k, yes ? 1 : 0, yes ? up : down, dt));
    const soften = settled("soften", 2.6, 0.26, deep ? 0.05 : 0), lean = settled("lean", 1.9, 0.06, mode === "hearing" ? 0.2 * clamp(talked / 12) : 0);
    const warmth = settled("warmth", 1.3, 0.5), energy = settled("energy", 1.6, 0.3, mode === "hearing" ? 0.15 * level : 0.25 * lift), lids = follow("lids", tone.lids, 3, dt), smile = follow("smile", tone.smile, 3 * sudden, dt);
    const near = hearing || !sounding ? level : 0.3 * level; // its own voice leaks into the microphone a little
    ear += (near - ear) * (1 - Math.exp(-dt / (near > ear ? 0.03 : 0.12)));

    return {
      mode: sounding ? "speaking" : state,
      listen: settled("listen", 8, 0, ducked ? 0.6 : 0), userLevel: ear,
      think: on("think", state === "thinking" && !sounding, 7, 7),
      deep: clamp(follow("deep", deep ? 0.88 + 0.12 * Math.sin((now * TAU) / 6.5) : 0, 1.5, dt)),
      speak: on("speak", sounding || murmuring, 24, cut ? 30 : 14),
      mouth: { ...mouth, wide: clamp(mouth.wide + smile * (1 - 0.5 * Math.abs(mouth.wide)), -1, 1) }, gaze: { x: clamp(gx, -1, 1), y: clamp(gy, -1, 1) }, blink: 1 - (1 - closed) * (1 - clamp(lids)), soften,
      head: { yaw, pitch, roll: tilt }, lean, breath, warmth, energy,
    };
  }

  return { event, sound, update };
}
