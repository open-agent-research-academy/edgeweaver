// app.js - the page: one socket, one clock, the words and the controls (CONTRACT.md 1, 2 and 4).
// Nothing the being "says" is shown before it has been heard. Its sentences wait in `utts` and come out
// word by word with the sound, so a reply that is cut off never shows what was not said.
import { openMic } from "/audio/mic.js";
import { createPlayer } from "/audio/player.js";
import { createLipsync } from "/lipsync.js";
import { createPerformer } from "/performer.js";

const SEED = 7;                                  // one seed: it is the same being every time
const LIGHTER = { high: "medium", medium: "low" };
const SLOW_MS = 40, SLOW_FOR_MS = 3000;          // under 25 frames a second for this long: draw a lighter face
const QUIET_MOUTH = { open: 0, wide: 0, press: 0, glow: 0 };

const $ = (id) => document.getElementById(id);
const make = (tag, className = "", textContent = "") => Object.assign(document.createElement(tag), { className, textContent });
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const bare = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const performer = createPerformer({ seed: SEED }), lipsync = createLipsync();

let phase = "arriving";                          // arriving, door, opening, talking, ending
let ws, online = false, tries = 0, asked = false; // asked: this page has a talk going, or has asked for one
let being = { name: "", memory: {} }, agreed = "", state = "idle", hearing = false; // agreed: the kind of memory the person saw when they began
let player = null, mic = null, typedOnly = false;

// ---- small things ----
const send = (m) => { if (ws?.readyState === 1) ws.send(m instanceof ArrayBuffer ? m : JSON.stringify(m)); };
const tell = (text) => { $("tell").textContent = text; };                 // for screen readers only
const offRecord = () => $("off").checked;
const label = (button, text) => { button.querySelector("span").textContent = text; };

// centred words shift when their number changes: let them glide to the new place
function glide(line, change, mark = line) {
  const from = mark.getBoundingClientRect().left; change(); const by = from - mark.getBoundingClientRect().left;
  if (by && !calm.matches) line.animate([{ transform: `translateX(${by}px)` }, { transform: "none" }], { duration: 240, easing: "ease-out" });
}

// one thing at a time that the person should know, with at most one thing to do about it. `until` names the
// sign that it is over ("sound" or "ready"), so a warning does not outlive its problem
function notice(text = "", { good = false, todo = "", act, until = "" } = {}) {
  $("notice").hidden = !text; $("notice").dataset.good = good; $("notice").dataset.until = until; $("notice-text").textContent = text;
  $("notice-do").hidden = !todo; $("notice-do").textContent = todo; $("notice-do").onclick = act || null;
}

const over = (sign) => { if ($("notice").dataset.until === sign) notice(); };

function go(next) {
  if (phase === next) return;
  const was = phase; phase = document.body.dataset.phase = next;
  stayAwake();
  // what had the keyboard's attention may just have gone: hand it on
  if (next === "talking" && [document.body, $("start")].includes(document.activeElement)) $(typedOnly ? "typed" : "mute").focus();
  if (next === "door") { asked = hearing = false; showTyping(false); receive({ type: "state", state: "idle" }); if (was !== "arriving" && document.activeElement === document.body) $("start").focus(); }
}

// a talk without hands on the keyboard should not let the screen go dark
let awake = null;
async function stayAwake() {
  const want = phase === "talking" && !document.hidden;
  try { if (want && !awake) { awake = await navigator.wakeLock?.request("screen"); awake?.addEventListener("release", () => { awake = null; }); } else if (!want) await awake?.release(); } catch { /* not allowed here: the screen keeps its own habits */ }
}
document.addEventListener("visibilitychange", stayAwake);

// ---- the socket ----
function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.binaryType = "arraybuffer";
  ws.onmessage = ({ data }) => (typeof data === "string" ? receive(JSON.parse(data)) : sound(data));
  ws.onclose = ({ code }) => {
    online = hearing = false; hush(); $("start").disabled = true;
    if (code === 4001) { // two windows would otherwise take the talk from each other for ever
      stopListening(); go("door"); $("start").disabled = true;
      return notice("This conversation is open in another window.", { todo: "Use it here", act: () => { notice(); connect(); } });
    }
    if (++tries === 4) { notice("The server on this computer isn't answering. Start it again and this page will reconnect by itself."); if (phase === "arriving") go("door"); }
    setTimeout(connect, Math.min(3000, 300 * 2 ** (tries - 1)));
  };
}

const on = {
  hello(m) {
    if (tries) notice(); online = true; tries = 0; $("start").disabled = false;
    being = { name: m.speaker || m.being || "It", memory: m.memory && typeof m.memory === "object" ? m.memory : { mode: m.memory ? "live" : "off", text: typeof m.memory === "string" ? m.memory : "" } };
    document.title = $("name").textContent = m.being || being.name;
    $("note").dataset.said = m.note || ""; showNote();
    on.people(m); fill($("voice"), m.voices, m.voice); fill($("face"), m.faces, m.face); listMicrophones();
    for (const k of FLOW) { $(k).checked = Boolean(m.flow?.[k]); $(k).parentElement.hidden = m.flow?.[k] === undefined; }
    if (face?.id !== m.face) showFace(m.face || "testweaver");
    latest = dead = 0; utts.clear();
    if (phase === "arriving") go("door");
    else if (asked && phase !== "ending" && being.memory.mode !== agreed) { // nobody slides from one kind of memory into another
      stopListening(); go("door"); notice("The server restarted, and what it remembers has changed. Read the line below before you start again.");
    } else if (asked && phase !== "ending") { // the connection dropped while talking: carry on by ourselves
      if (!m.live && phase === "talking") { newTalk("The server restarted here. A new conversation follows."); notice("The server restarted, so this is a new conversation. What was said before the break may not have been saved."); }
      start();
    } else if (phase === "ending" && m.live) send({ type: "end" });
    else if (phase === "ending") { go("door"); notice("The connection dropped while the talk was being closed, so this page can't tell whether it was saved."); }
    // a reloaded page finds its talk still open for a while
    if (phase === "door") { $("start").textContent = m.live ? "Carry on talking" : "Start talking"; if (m.live) $("off").checked = Boolean(m.offRecord); }
    $("off-choice").hidden = being.memory.mode !== "live" || (m.live && phase === "door"); $("who").disabled = Boolean(m.live);
    showMemory();
  },
  ready() { over("ready"); if (phase === "opening") go("talking"); },
  state(m) { state = m.state; if (phase === "opening" && state !== "idle") on.ready(); },
  hearing(m) { hearing = m.on; },
  user: yourWords,
  say, heard,
  words(m) {
    const u = utts.get(m.utt); if (!u || u.closed) return;
    patience = 1500; // this voice does give times
    for (const w of m.words) if (!u.timed.some((t) => Math.abs(t.s - w.s) < 2 && t.w === w.w)) u.timed.push(w); // batches may repeat themselves
    setTimes(u);
  },
  "say-end"(m) { const u = utts.get(m.utt); if (m.utt > dead) player?.end(m.utt); if (u && !u.sound) showRest(u); },
  stop(m) { hush(m.fade); },
  // it takes in what you said meanwhile: this sentence is its last, and what it had meant to say after it is let go
  trim(m) {
    player?.trim(m.utt, m.ms); const u = utts.get(m.utt); if (!u) return;
    u.words.length = Math.min(u.words.length, m.words);
  },
  aside() {}, // a small sound while you talk: heard, not written down. Its number may be higher than that of the answer it covers for
  duck(m) { player?.duck(m.on); },
  deep(m) {
    const words = { start: "Thinking deeper about", ready: "Ready to come back to", dropped: "Did not finish thinking about" }[m.state];
    clearTimeout(deepTimer); $("deep").hidden = !words; $("deep").dataset.state = m.state; $("deep-question").textContent = m.question;
    if (words) { $("deep-state").textContent = words; tell(`${words}: ${m.question}`); }
    if (m.state === "dropped") deepTimer = setTimeout(() => { $("deep").hidden = true; }, 9000);
  },
  saved(m) {
    const note = m.note ? m.note[0].toUpperCase() + m.note.slice(1).replace(/\.?$/, ".") : "";
    outcome = m.ok ? { text: `Saved. ${being.name} will remember this conversation.`, good: true }
      : { text: /nothing|^written, but/i.test(note) ? note : `${m.kept ? "Not confirmed" : "Not saved"}. ${note || "The server gave no reason."}`, good: m.mode !== "live" || /^nothing/i.test(note) }; // only a memory that was meant to be kept can go wrong
  },
  people(m) { fill($("who"), m.people?.includes(m.who) || !m.people?.length ? m.people : [m.who, ...m.people], m.who); $("who").disabled = false; },
  posted(m) { if (phase === "door") notice(`${$("notice").hidden ? "" : $("notice-text").textContent} ${m.note}`.trim(), { good: m.ok }); },
  ended() {
    if (phase === "opening") { if (outcome) notice(outcome.text, { good: outcome.good }); outcome = null; return; } // the talk before this one; the new one is on its way
    stopListening(); hush(); $("start").textContent = "Start talking";
    $("off-choice").hidden = being.memory.mode !== "live";
    go("door"); showMemory(); if (outcome) { notice(outcome.text, { good: outcome.good }); outcome = null; }
  },
  error(m) {
    if (phase === "opening") { stopListening(); go("door"); } // it could not start
    notice(m.error, phase === "talking" ? { todo: "OK", act: () => notice(), until: /listening service/i.test(m.error) ? "ready" : "sound" } : {});
  },
};
let outcome = null, deepTimer = 0;
const FLOW = ["together", "murmurs", "live"]; // how the talk goes, each a switch in the settings
function receive(m) { performer.event(m); on[m.type]?.(m); }

// ---- sound ----
let latest = 0, dead = 0;                        // the newest utterance announced, and the newest one that was cut off
function sound(data) {
  const head = new DataView(data), utt = head.getUint32(1, true);
  if (head.getUint8(0) !== 1 || utt <= dead) return; // a late frame of something already stopped
  if (!player) return;
  const u = utts.get(utt); if (u && !u.sound) { u.sound = true; over("sound"); }
  const pcm = new Int16Array(data.slice(5, data.byteLength - ((data.byteLength - 5) % 2))); // sound starts at an odd byte, so it needs a copy
  try { lipsync.push(utt, pcm); performer.sound(utt, pcm); } catch (e) { console.warn("lips:", e.message); } // a stumble of the face must not cost any sound
  player.enqueue(utt, pcm);
}
function hush(fade = 90) {
  dead = latest;
  for (const [utt, u] of utts) {
    if (!u.closed && u.shown && u.shown < u.words.length) { breakOff(); entry("being", u.turn).text.className = "cut"; }
    u.closed = true; lipsync.drop(utt);
  }
  player?.stop(fade);
}
function played({ utt, playedMs, done }) {
  send({ type: "playback", utt, playedMs, done, words: begun(utt, playedMs) });
  if (done) { const u = utts.get(utt); if (u) { if (!u.closed && !u.timed.length) patience = 0; showRest(u); } lipsync.drop(utt); }
}
// how many of its words have begun by then, where they can be found in the sound itself: a voice's own times may be guesses
function begun(utt, ms) {
  const u = utts.get(utt); let n = 0, found = false; if (!u || u.closed) return;
  for (const w of u.words) { const at = w.nth < 0 ? null : lipsync.when(utt, w.nth); if ((at ?? w.at ?? Infinity) + 60 > ms) break; n++; found ||= at !== null; } // a word counts once a little of it has sounded
  return found ? n : undefined;
}
function interrupt() {
  if (phase !== "talking" || !(state === "speaking" || player?.position())) return false;
  send({ type: "interrupt" }); // first, so the server still knows how much was heard
  if (state === "speaking") hush(); else player?.stop(90); // only a small sound: the answer behind it is still to come
  return true;
}

// ---- the words ----
const utts = new Map();                          // utt -> { turn, lane, words: [{ text, node, line, at, guess }], timed, shown, sound, closed }
let patience = 700;                              // ms of sound to wait for word times before showing whole sentences
let saidTurn = null, saidWords = null, yourTurn = null, lastLit = null;
const entries = new Map();                       // the transcript: "being:3" -> its line

const keep = (li) => { $("lines").append(li); $("nothing-yet").hidden = true; };
function entry(who, turn) {
  const key = `${who}:${turn}`; let e = entries.get(key);
  if (!e) { const li = make("li", who), text = make("p"); li.append(make("b", "", who === "you" ? "You" : being.name), text); entries.set(key, (e = { li, text })); keep(li); }
  return e;
}
function forget(who, turn) { entries.get(`${who}:${turn}`)?.li.remove(); entries.delete(`${who}:${turn}`); }
function newTalk(mark) { // every talk numbers its turns and utterances from 1 again
  entries.clear(); utts.clear(); latest = dead = 0; saidTurn = yourTurn = lastLit = null;
  $("said").replaceChildren(); $("your-words").textContent = ""; $("deep").hidden = true;
  if (mark) return keep(make("li", "mark", mark)); // what is already on the page may be the only copy left
  $("lines").replaceChildren(); $("nothing-yet").hidden = false;
}

function yourWords({ turn, text, final }) {
  if (!text.trim()) { if (final) forget("you", turn); return; }
  entry("you", turn).text.textContent = text;
  const line = $("your-words"), write = () => { line.textContent = text; };
  $("yours").dataset.final = final;
  if (yourTurn === turn) glide(line, write); else { yourTurn = turn; write(); if (state !== "speaking") $("said").dataset.past = true; }
}

function say({ utt, turn, lane, text, more, joined }) { // more: the voice's own words, as they come; joined: this goes on inside the last word
  if (utt <= dead) return;
  latest = Math.max(latest, utt);
  let u = utts.get(utt); if (!u) utts.set(utt, (u = { turn, lane, words: [], timed: [], used: 0, shown: 0, chars: 0, runs: 0, sound: false, closed: false }));
  const line = more && u.words.length ? u.words.at(-1).line : make("p"), pieces = text.trim().split(/\s+/);
  if (joined && u.words.length) { const w = u.words.at(-1), p = pieces.shift(); w.text += p; w.node.textContent += p; if (u.shown >= u.words.length) entry("being", u.turn).text.textContent += p; }
  for (const w of pieces) {
    const node = make("span", "", w); line.append(node, " "); u.words.push({ text: w, node, line, at: null, guess: u.chars * 70, nth: more ? -1 : u.runs });
    u.runs += (w.normalize("NFC").match(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu) || []).length; // as lipsync.say() counts them
  }
  u.chars += text.length + 1;
  setTimes(u); if (!more) try { lipsync.say(utt, text); } catch (e) { console.warn("lips:", e.message); } // words that come with their sound are too late to look for in it
}

// match the voice's words to the written ones; it may split a number or a dash its own way
function setTimes(u) {
  for (const w of u.words) {
    if (w.at !== null) continue;
    const near = u.timed.slice(u.used, u.used + 5).findIndex((t) => bare(t.w) === bare(w.text));
    if (near >= 0) { w.at = u.timed[u.used + near].s; u.used += near + 1; }
    else if (u.used < u.timed.length) w.at = u.timed[u.used].s; // no such word: it shares the next one's moment
    else break; // its time has not arrived yet
  }
}

function light(at) { // every frame, with what is leaving the speaker right now
  const u = at && utts.get(at.utt); if (!u || u.closed) return;
  while (u.shown < u.words.length) {
    const w = u.words[u.shown];
    const heard = w.nth < 0 ? null : lipsync.when(at.utt, w.nth); // found in the sound itself, which beats what a service announces
    if ((heard ?? w.at ?? (u.timed.length ? Infinity : Math.max(w.guess, patience))) > at.ms + 30) break;
    show(u, w, heard !== null || u.timed.length > 0); u.shown++;
  }
}
function show(u, w, lamp) {
  const fresh = saidTurn !== u.turn;
  if (fresh) {
    saidTurn = u.turn; $("said").replaceChildren((saidWords = make("div"))); $("said").dataset.past = false;
    if (u.lane === "deep") keep(make("li", "mark", `Came back to: ${$("deep-question").textContent}`));
  }
  if (!w.line.isConnected) saidWords.append(w.line);
  if (lastLit?.node.className === "lit now") lastLit.node.className = "lit";
  w.node.className = lamp ? "lit now" : "lit"; lastLit = w; rise(fresh);
  const t = entry("being", u.turn).text; t.textContent += (t.textContent ? " " : "") + w.text;
}
// the line being spoken sits just above the thread, the ones before it move up
function rise(atOnce) {
  if (!lastLit?.line.isConnected) return;
  const { node, line } = lastLit, tall = parseFloat(getComputedStyle(line).lineHeight), row = Math.round((node.offsetTop - line.firstElementChild.offsetTop) / tall);
  saidWords.style.transition = atOnce === true ? "none" : "";
  saidWords.style.translate = `0 ${$("said").clientHeight - line.offsetTop - (row + 1) * tall}px`;
}
new ResizeObserver(rise).observe($("said"));
function showRest(u) { if (u.closed) return; while (u.shown < u.words.length) show(u, u.words[u.shown++], false); if (lastLit?.node.className === "lit now") lastLit.node.className = "lit"; u.closed = true; }

// the server's word on what was really spoken aloud
function heard({ turn, text, cut }) {
  // a reply that was withdrawn before it sounded has left its words under the same turn, and those were never said
  const all = [...utts.values()].filter((u) => u.turn === turn), mine = all.some((u) => u.sound) ? all.filter((u) => u.sound) : all.slice(-1);
  if (!cut) { mine.forEach(showRest); if (text) entry("being", turn).text.textContent = text; return; }
  all.forEach((u) => { u.closed = true; });
  if (!text.trim()) { forget("being", turn); if (saidTurn === turn) { saidWords.remove(); saidTurn = null; } return; }
  const e = entry("being", turn); e.text.textContent = open(text); e.text.className = "cut";
  if (saidTurn !== turn) return;
  const words = mine.flatMap((u) => u.words), told = bare(text); let got = "", n = 0;
  while (n < words.length && got.length < told.length) got += bare(words[n++].text); // letters only: the voice puts commas where the writing has dashes
  if (got === told) { // the unsaid rest keeps its place, unseen, so nothing jumps
    words.forEach((w, i) => { if (i < n && !w.line.isConnected) saidWords.append(w.line); w.node.className = i < n ? "lit" : ""; });
    lastLit = words[n - 1];
    const { line, node } = lastLit, first = line.firstElementChild; // broken off in its first row: the few words said go to the middle
    if (node.offsetTop === first.offsetTop) glide(line, () => line.querySelectorAll("[class='']").forEach((w) => w.remove()), first);
  } else { const line = make("p"), node = make("span", "", text); line.append(node); saidWords.replaceChildren(line); lastLit = { node, line }; }
  breakOff(); rise();
}
const open = (text) => text.replace(/[,;:]$/, "");
function breakOff() { lastLit.node.className = "lit cut"; lastLit.node.textContent = open(lastLit.node.textContent); }

// ---- the face ----
const room = $("being"); let face = null, faceTry = 0, frames = [];
const ratio = (quality) => Math.min(devicePixelRatio || 1, { high: 2, medium: 1.5, low: 1 }[quality]);
const showNote = () => { $("note").textContent = $("note").dataset.said + (face?.standIn ? " The face did not load, so this is a plain stand-in." : ""); };
async function showFace(id, quality = "high", standIn = false) {
  const mine = ++faceTry, canvas = document.createElement("canvas"); // always a new one: a canvas used for WebGL can never be 2D
  room.append(canvas);
  try {
    const next = await (await import(`/faces/${encodeURIComponent(id)}/index.js`)).createFace(canvas, { quality, seed: SEED });
    next.resize(room.clientWidth, room.clientHeight, ratio(quality)); if (pose) next.render(clock, 0, pose);
    if (mine !== faceTry) { next.dispose(); canvas.remove(); return; }
    const old = face; face = { it: next, id, quality, canvas, standIn, gl: canvas.getContext("webgl2") }; under = []; frames = []; frames.from = performance.now() + 2000;
    room.dataset.face = `${id} ${quality}`; canvas.className = "here"; showNote();
    if (old) setTimeout(() => { old.it.dispose(); old.canvas.remove(); }, 700);
  } catch (e) {
    canvas.remove(); if (mine !== faceTry) return;
    console.warn(`face "${id}" (${quality}) did not load:`, e.message);
    if (id !== "testweaver" && face?.id !== id) await showFace("testweaver", quality, true);
  }
}
new ResizeObserver(() => face?.it.resize(room.clientWidth, room.clientHeight, ratio(face.quality))).observe(room);

function watchPace(now, gap) { // the usual frame of a few seconds, so one hiccup or a visit to another tab does not count
  if (!face || document.hidden || gap > 1000) { frames = []; frames.from = now + 1000; return; }
  if (now < frames.from) return;
  frames.push(gap); frames.sum = (frames.sum || 0) + gap;
  if (frames.sum < SLOW_FOR_MS) return;
  const most = frames.sort((a, b) => a - b).slice(0, Math.ceil(frames.length * 0.9)), usual = most.reduce((a, b) => a + b) / most.length, lighter = LIGHTER[face.quality];
  frames = []; frames.from = now;
  if (usual > SLOW_MS && lighter && /idle|listening/.test(state)) showFace(face.id, lighter, face.standIn); // laying a new face stops the page for a second: not when it talks
}

// ---- the thread between the two: it moves with your voice, and it is cut when your voice is not getting through ----
const thread = (() => {
  const c = $("thread"), g = c.getContext("2d"); let w = 0, h = 0, ink, gap = 0, swing = 0, cut = 0, bright = 0, run = 0;
  new ResizeObserver(() => {
    const d = Math.min(2, devicePixelRatio || 1); w = c.clientWidth; h = c.clientHeight; c.width = w * d; c.height = h * d; g.setTransform(d, 0, 0, d, 0, 0);
    ink = g.createLinearGradient(0, 0, w, 0); for (const [at, a] of [[0, 0], [0.2, 1], [0.8, 1], [1, 0]]) ink.addColorStop(at, `rgb(221 225 238 / ${a})`);
  }).observe(c);
  return (dt, { level, heard, broken, hole }) => {
    const ease = (v, to, tau) => to + (v - to) * Math.exp(-dt / tau);
    swing = ease(swing, level, level > swing ? 0.05 : 0.3); gap = ease(gap, hole, 0.13); cut = ease(cut, broken ? 1 : 0, 0.2); bright = ease(bright, heard ? 1 : 0, 0.25); run += dt;
    if (!ink) return;
    g.clearRect(0, 0, w, h); g.strokeStyle = ink; g.lineWidth = 1; g.globalAlpha = 0.5 + 0.5 * Math.max(bright, swing) - 0.15 * cut;
    // without movement (reduced motion) the two strands of the twist part instead
    const end = (w - gap) / 2, move = calm.matches ? 0 : swing * h * 0.28, twist = 0.75 + (calm.matches ? 2.8 * swing : 0);
    for (const right of [false, true]) for (const ply of [-1, 1]) {
      g.beginPath();
      for (let i = 0, n = Math.max(1, Math.ceil(end / 3)); i <= n; i++) {
        const d = (end * i) / n, u = d / w, x = Math.PI * (right ? 1 - u : u), s = Math.sin;
        const y = h / 2 + 2 * s(x) + move * (0.6 * s(2 * x) * s(run * 13) + 0.4 * s(3 * x) * s(run * 19 + 1) + 0.25 * s(5 * x) * s(run * 31 + 2)) + cut * 13 * (d / end) ** 12 + ply * twist * s(d * 0.55);
        g.lineTo(right ? w - d : d, y);
      }
      g.stroke();
    }
  };
})();

// the middle of the thread holds the one thing to do or to know right now
const PATIENCE = { "": 250, listening: 1100, thinking: 500, interrupt: 200 };
let middle = "", wish = "", wishAt = 0;
function wanted(speaking, level) {
  if (phase === "door") return "start";
  if (phase === "arriving") return "";
  if (phase === "opening") return !mic && !typedOnly && clock - openedAt > 0.9 ? "allow the microphone" : clock - openedAt > 5 ? `${being.name} is getting ready` : "connecting";
  if (!online) return "reconnecting";
  if (phase === "ending") return being.memory.mode === "live" && !offRecord() ? `${being.name} is writing this down` : "closing";
  if (speaking) return "interrupt";
  if (state === "thinking") return "thinking";
  if (!mic) return "microphone off";
  if (mic.muted) return "muted";
  return hearing || level > 0.15 ? "" : "listening";
}
function setMiddle(now, want) {
  if (want !== wish) { wish = want; wishAt = now; }
  // short pauses are part of talking: these wait a moment before they show, and what was there leaves first
  const been = now - wishAt; if (been < (PATIENCE[want] ?? 0)) want = been < 250 ? middle : "";
  if (want === middle) return;
  middle = want; const isButton = want === "start" || want === "interrupt";
  $("start").hidden = want !== "start"; $("interrupt").hidden = want !== "interrupt"; $("word").hidden = isButton || !want;
  if (!isButton) $("word").textContent = want;
  const node = isButton ? $(want) : $("word");
  if (want) node.animate([{ opacity: 0 }, { opacity: 1 }], 280);
  hole = want ? node.offsetWidth + 26 : 0;
}
let hole = 0, openedAt = 0;

// ---- when the picture is seen ----
// Not when it is drawn, but when the graphics card has finished it and the screen comes round: two frames later on a
// quick card, five or six on a slow one. So the mouth and the words are drawn for that moment. No more than two frames
// are under way at once: a longer queue makes the picture no smoother, only later.
const READ_AHEAD = 15;                           // ms the lipsync reads ahead by itself (LEAD)
let under = [], seen = 35, drawn = 0, lips = 0;  // seen: ms from drawing a frame to seeing it. lips: set by hand, see Settings
function settle(now, gap) { // the card has finished a frame: it is on the screen one frame from now
  const gl = face?.gl; if (gl?.isContextLost()) under = [];
  while (under.length && (!gl || !under[0].mark || now - under[0].at > 300 || gl.getSyncParameter(under[0].mark, gl.SYNC_STATUS) === gl.SIGNALED)) {
    const { at, mark } = under.shift(); if (mark) gl?.deleteSync(mark);
    if (gap < 100) seen += (now - at + gap - seen) * 0.1; // a hiccup says nothing about the next frame
  }
}
function draw(now) {
  try { face.it.render(clock, Math.min(0.1, clock - drawn), pose); }
  catch (e) { console.warn("face stopped:", e.message); face.canvas.remove(); face = null; showFace("testweaver", "low", true); return; }
  const { gl, at = now } = face; drawn = clock; face.at = now;
  under.push({ at: now, mark: gl && !gl.isContextLost() && gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) }); gl?.flush();
  watchPace(now, now - at);
}

// ---- one clock ----
let clock = 0, last = 0, pose = null;
function frame(now) {
  requestAnimationFrame(frame);
  const gap = now - last, dt = Math.min(0.1, gap / 1000); last = now; clock += dt;
  settle(now, gap);
  const at = player?.position(Math.max(0, now + seen - performance.now() - READ_AHEAD - Math.min(0, lips))) ?? null, level = mic && !mic.muted ? mic.level() : 0;
  pose = performer.update(clock, dt, { mouth: at ? lipsync.at(at.utt, at.ms) : QUIET_MOUTH, userLevel: level, speaking: Boolean(at), at });
  if (face && under.length < 2) draw(now);
  light(at);
  setMiddle(now, wanted(Boolean(at), level));
  thread(dt, { level: phase === "talking" && online ? level : 0, heard: hearing, broken: phase === "talking" && (!online || !mic || mic.muted), hole });
}

// ---- the microphone ----
let quiet = false; // you muted it: that holds until you say otherwise
async function openEars() {
  const deviceId = localStorage.getItem("microphone") || undefined;
  const open = (id) => openMic({ deviceId: id, onFrame: send, onEnded: (why) => { mic = null; showMute(); notice(why || "The microphone stopped.", { todo: "Try it again", act: retryMic }); } });
  const next = await open(deviceId).catch((e) => { if (!deviceId) throw e; localStorage.removeItem("microphone"); return open(); }); // the one chosen last time may be unplugged
  if (phase !== "opening" && phase !== "talking") return next.close(); // the talk ended while the browser was asking
  if (quiet) next.setMuted(true); // muted is muted, whichever microphone it is
  mic?.close(); mic = next; typedOnly = false; showMute(); listMicrophones();
}
async function retryMic() { try { await openEars(); notice(); } catch (e) { notice(e.message, { todo: "Try it again", act: retryMic }); } }
function stopListening() { mic?.close(); mic = null; showMute(); }
function showMute() { const off = !mic || mic.muted; $("mute").dataset.on = off; label($("mute"), off ? "Unmute" : "Mute"); }
function toggleMute() {
  if (phase !== "talking") return;
  if (!mic) { quiet = false; return retryMic(); } // it was refused or went away: this asks for it again
  mic.setMuted(quiet = !mic.muted); showMute(); tell(mic.muted ? "Microphone muted" : "Microphone on");
}

// ---- beginning and ending ----
const start = () => send({ type: "start", offRecord: offRecord(), memory: agreed });
async function begin(typed = false) {
  if (phase !== "door" || !online) return;
  typedOnly = typed; quiet = false; openedAt = clock; notice(); go("opening");
  try { player ??= await createPlayer({ onProgress: played }); setLips(lips); await player.resume(); }
  catch (e) { player = null; notice(`There is no sound (${e.message}). The words still appear here.`); }
  if (!typed) try { await openEars(); } catch (e) { go("door"); return notice(e.message, { todo: "Type instead", act: () => begin(true) }); }
  if (phase !== "opening") return stopListening(); // it went wrong while the browser was asking
  newTalk(); showMute(); showTyping(typed); showMemory();
  asked = true; agreed = being.memory.mode; start();
}
function finish() { send({ type: "end" }); hush(); stopListening(); showTyping(false); notice(); go("ending"); }

// ---- what will be remembered ----
function showMemory() {
  const off = offRecord() && being.memory.mode === "live", text = off ? `Off the record. ${being.name} will not remember this talk, no log of it is kept, and nothing of it is posted.` : being.memory.text;
  $("memory").textContent = $("keeps").textContent = text;
}

// ---- the controls ----
function showTyping(on) { $("typing").hidden = !on; $("type").setAttribute("aria-expanded", on); if (on) $("typed").focus({ preventScroll: true }); }
function sendTyped(type) { const text = $("typed").value.trim(); $("typed").value = ""; if (text || type === "deeper") send(text ? { type, text } : { type }); }
function fill(select, list, current) {
  const items = (list || []).map((v) => (typeof v === "string" ? { id: v, name: v[0].toUpperCase() + v.slice(1) } : { id: v.id, name: [v.name || v.id, v.note].filter(Boolean).join(": ") }));
  select.replaceChildren(...items.map((v) => new Option(v.name, v.id, false, v.id === current)));
  select.parentElement.hidden = items.length < 2;
}
async function listMicrophones() {
  const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []) || []; knowSpeaker(devices);
  const all = devices.filter((d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "communications");
  // names only appear once the microphone has been allowed
  $("microphone").replaceChildren(...(all.length ? all.map((d) => new Option(d.label, d.deviceId, false, d.label === mic?.deviceLabel)) : [new Option("The computer's usual one", "")]));
}
// Headphones over Bluetooth, a television and Remote Desktop all play later than they tell the browser, and nothing here
// can measure by how much. So a person sets it, once for each speaker. Above zero the sound is the late one: the mouth
// and the words wait for it. Below zero the picture is the late one: they go ahead.
let speaker = null;
function setLips(ms) {
  const say = ms ? `${Math.abs(ms)} ms ${ms > 0 ? "later" : "earlier"}` : "as it comes";
  lips = ms; player?.setLate(Math.max(0, ms)); $("lips").value = ms; $("lips").ariaValueText = $("lips-now").textContent = say; $("lips-for").textContent = speaker ? `Kept for ${speaker}.` : "";
}
function knowSpeaker(devices) { // its name is only told once the microphone has been allowed
  const name = devices.find((d) => d.kind === "audiooutput" && d.deviceId === "default")?.label.replace(/^\S+ - /, "") || "";
  if (name === speaker) return;
  const early = name && localStorage.getItem("lips "); if (early) { localStorage.setItem(`lips ${name}`, early); localStorage.removeItem("lips "); } // set before its name was known
  speaker = name; setLips(Number(localStorage.getItem(`lips ${name}`)) || 0);
}
function showTranscript(on) { $("transcript").hidden = !on; document.body.classList.toggle("reading", on); $("show-transcript").setAttribute("aria-expanded", on); if (on) $("transcript").focus(); }

$("start").onclick = () => begin();
$("interrupt").onclick = interrupt;
$("end").onclick = finish;
$("mute").onclick = toggleMute;
$("type").onclick = () => showTyping($("typing").hidden);
$("deeper").onclick = () => sendTyped("deeper");
$("typing").onsubmit = (e) => { e.preventDefault(); sendTyped("text"); $("typed").focus(); };
$("typed").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("typing").requestSubmit(); } };
$("off").onchange = showMemory;
$("who").onchange = (e) => send({ type: "who", name: e.target.value });
$("captions").onclick = () => { const off = document.body.classList.toggle("no-captions"); $("captions").textContent = off ? "Show captions" : "Hide captions"; };
$("show-transcript").onclick = () => showTranscript($("transcript").hidden);
$("voice").onchange = (e) => { patience = 700; send({ type: "voice", id: e.target.value }); };
for (const k of FLOW) $(k).onchange = () => send({ type: "flow", ...Object.fromEntries(FLOW.map((f) => [f, $(f).checked])) });
$("face").onchange = (e) => { send({ type: "face", id: e.target.value }); showFace(e.target.value); };
$("lips").oninput = (e) => { localStorage.setItem(`lips ${speaker}`, e.target.value); setLips(Number(e.target.value)); };
$("microphone").onchange = (e) => { localStorage.setItem("microphone", e.target.value); if (mic || (phase === "talking" && !typedOnly)) retryMic(); };
navigator.mediaDevices?.addEventListener("devicechange", listMicrophones);
addEventListener("keydown", (e) => {
  if (e.key === "Escape") { if (e.repeat || $("settings").matches(":popover-open")) return; if (interrupt()) e.preventDefault(); else if (!$("transcript").hidden) showTranscript(false); else if (!$("typing").hidden && !typedOnly) showTyping(false); }
  else if (e.key?.toLowerCase() === "m" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.closest("textarea, select")) toggleMute();
});

connect();
requestAnimationFrame((now) => { last = now; frame(now); });
