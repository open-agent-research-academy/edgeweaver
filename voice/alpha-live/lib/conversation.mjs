// conversation.mjs - who speaks when. One live conversation between a person and one being.
//
//   ears  -> what the person is saying, word by word, always open (also while the being talks)
//   talker -> the being, answering at speaking speed. It starts on a likely end of turn and is held
//             back until the turn is really over, so the wait is spent thinking, not listening
//   thinker -> the same being on its slower pass over one question, in the background. The talker
//             keeps the person company meanwhile, and brings the answer back when the floor is free
//   mouth -> the talker's sentences, spoken as written
//
// Both may talk at once. When he puts in a few words, the being goes on to the end of its sentence, and its answer to
// them, formed meanwhile, follows without a gap. It stops for a word that asks for the floor, or when he simply goes on.
//
// The being is told what was actually heard when it is cut off, and nothing here ever puts words in
// its mouth: every sentence spoken is one it wrote, and a quiet moment may stay quiet.
import { appendFile, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const TIMING = {
  recallPauseMs: 120,      // look memory up at every small pause and every few words, while the person is still talking
  recallWaitMs: 350,       // a reply waits this long for memory only if nothing at all has come back yet
  recallTopUpMs: 40,       // otherwise it goes with what is there, give or take a moment
  duckForgetMs: 2000,      // a sound that never became words: bring the voice back up
  loneWordMs: 600,         // one lone word counts as an interruption once it has stood this long
  shareMs: 1200,           // he is talking and so is it: it goes on this long, then gives way
  answerMs: 1100,          // about what an answer takes to form: the sentence it will be in by then is the last it finishes
  sentenceMs: 3600,        // but it does not hold on longer than this to reach the end of a sentence,
  askedMs: 2300,           // or than this when he has asked something: then it breaks off where its voice rests at a comma
  murmurGapMs: 7000,       // between two listening sounds, at least
  murmurWords: 9,          // and only once he has said this much since the last
  humGapMs: 9000,          // between two sounds of thinking
  deepGapMs: 900,          // quiet needed before a deeper answer is brought back
  quietMs: 6000,           // quiet during deeper thinking before the being may say something small
  quietAgainMs: 12000,     // and before a second small thing; never a third
  goFirstMs: 22000,        // an ordinary long quiet: the being may go first, once
  idleEndMs: 10 * 60000,   // nobody has said anything for this long: close the conversation
  deepLimitMs: 150000,     // a deeper thought that takes longer than this is dropped, and said so
};

const REACTIONS = new Set("mm mmm mhm mmhm hmm hm huh uh uhhuh um ah oh ooh aha yeah yep yup yes ya right okay ok sure wow nice cool true totally exactly really gotcha absolutely definitely great good i see got it makes sense of course".split(" "));
const INTERRUPTS = new Set("wait stop hold hang no nope sorry actually but excuse pause quiet hey alpha seam shh shush listen".split(" "));
const ALIKE = { no: /^kno/, seam: /^(?:seem|same)/, quiet: /^quite/, wait: /^wei|^way/, hey: /^hay|^they/, hold: /^old|^whole/ }; // and what a recogniser may make of a word of the being's own
const STOPS = /^(?:wait|stop|hold|hang|pause|quiet|shh|shush)$/; // plain enough to count behind an "okay" or an "oh"
const COMMON = new Set("about that this what when where which would could should there their they them then than have been were with from your yours just like know think really yeah okay well want going gonna some something thing things very much more kind sort mean said tell".split(" "));

const ASKS = /\?\s*$|^\W*(?:(?:so|okay|ok|well|and|but|oh) )?(?:tell|show|explain|describe|give|what|why|how|when|where|who|which|do|does|did|are|is|was|were|can|could|would|will|should|have|has)\b/i; // he wants something of it
const LOADED = /\b(?:ha+h*|(?:ha){2,}|heh\w*|hee|lol|yay|woo\w*|wow|whoa|nice|cool|great|good|fun|funny|awesome|amazing|love\w*|sweet|perfect|yes|no|sorry|aw+)\b/i; // not a sound for every moment
const HUM = /^(?:m+|h*m+h*m*|u+[hm]+|h?u+h+|a+h+|o+h+|e+r+m*|yeah|yep|right|well|okay|ok|so)$/; // small sounds, as a recogniser may spell them
const tokens = (t) => String(t).toLowerCase().replace(/[\u2019']/g, "").match(/[\p{L}\p{N}]+/gu) || [];
const LONG = { re: "are", s: "is", m: "am", ll: "will", ve: "have", d: "would" }; // "you're" and "you are" are the same words to a recogniser
const plain = (t) => tokens(String(t).toLowerCase().replace(/\u2019/g, "'").replace(/can't\b/g, "can not").replace(/won't\b/g, "will not").replace(/n't\b/g, " not").replace(/'(re|s|m|ll|ve|d)\b/g, (_, x) => " " + LONG[x]));
const same = (a, b) => tokens(a).join(" ") === tokens(b).join(" ");
// the same word, as a recogniser may hear or spell it: "honored" for "honoured", "beat" for "beats", half a word at the end
const near = (a, b) => {
  if (a === b) return true; const n = Math.min(a.length, b.length); if (n < 3 || Math.abs(a.length - b.length) > 3) return false; if (b.startsWith(a)) return true; if (n < 4) return false;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j); for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), row[j] + 1, next[j - 1] + 1); row = next; }
  return row[b.length] <= (n > 7 ? 2 : 1);
};
// How many of the first words of `w` run along with `own`: in order and close together, so that a chance "the ... that" among
// a hundred words is not taken for an echo. A miss costs 0.7, a word of its own that did not come back 0.35, one put in 1.2
function runsAlong(w, own) {
  let row = new Array(own.length + 1).fill(0), count = 0;
  for (let i = 1; i <= w.length; i++) {
    const next = [-1.2 * i]; let top = -Infinity;
    for (let j = 1; j <= own.length; j++) {
      const met = near(w[i - 1], own[j - 1]) ? row[j - 1] + 1 : -Infinity;
      next[j] = Math.max(met, row[j - 1] - 0.7, row[j] - 1.2, next[j - 1] - 0.35); if (met >= next[j]) top = Math.max(top, met);
    }
    row = next; if (i >= 3 && top >= (i < 9 ? 0.7 : 0.55) * i) count = i;
  }
  return count;
}
const join2 = (a, b) => [a, b].map((x) => (x || "").trim()).filter(Boolean).join(" ");
const quote = (t, n = 600) => `"${String(t).replace(/\s+/g, " ").trim().slice(0, n)}"`;
const within = (promise, ms, fallback) => Promise.race([promise, new Promise((r) => setTimeout(r, ms, fallback))]);

export class Conversation {
  // send(object | Buffer) reaches the page, or nowhere while no page is attached.
  // person says truthfully who is there: { name, He, he, him, has }
  // voice: the one its standing prompt names
  constructor({ being, person, talker, thinker, mouth, brain, send, logFile, clock, offRecord = false, onIdle, onVoiceFailed, flow = {}, voice }) {
    Object.assign(this, { being, person, talker, thinker, mouth, brain, send, clock, offRecord, onIdle, onVoiceFailed });
    this.flow = { together: false, murmurs: false, ...flow }; // together: both may talk at once. murmurs: small listening sounds, of its own choosing
    this.logFile = logFile; this.toldVoice = this.promptVoice = voice;
    if (logFile) mkdirSync(dirname(logFile), { recursive: true });
    this.state = "idle"; this.turn = 0; this.turnOpen = false; this.uttSeq = 0;
    this.reply = null;        // the reply being formed or spoken
    this.next = null;         // the answer to what he said over that voice, formed behind it, to follow it
    this.sounds = [];         // its listening sounds, ready to play: { text, pcm }
    this.hums = [];           // and the ones it makes while it looks for its words
    this.carry = "";          // words of a turn that turned out not to be over
    this.cutNote = "";        // what the being must be told about its last words
    this.deep = null;         // { question, state: running | ready, text, quiets }
    this.lines = [];          // { who, text, cut } for the thinker, a recap and the log
    this.live = ""; this.hearingNow = false; this.ducked = false; this.lastAt = Date.now(); this.wentFirst = false;
    this.recalled = null; this.stampAt = 0; this.recap = false; this.closed = false; this.spoken = 0;
  }

  // ---- small things ----
  log(type, data = {}) { if (this.logFile) appendFile(this.logFile, JSON.stringify({ t: new Date().toISOString(), type, ...data }) + "\n", () => {}); }
  setState(state) { if (this.state !== state) { this.state = state; this.send({ type: "state", state }); } }
  touch() { this.lastAt = Date.now(); }
  hearing(on) { if (this.hearingNow !== on) { this.hearingNow = on; this.send({ type: "hearing", on }); } }
  audible() { return Boolean(this.reply?.audible); }
  duck(on) { clearTimeout(this.duckTimer); if (this.ducked !== on) { this.ducked = on; this.send({ type: "duck", on }); } if (on) this.duckTimer = setTimeout(() => this.duck(false), TIMING.duckForgetMs); }
  openTurn() { if (!this.turnOpen) { this.turnOpen = true; this.turn++; } }

  // what a mind needs to be in this talk at all: told at the opening, and again to one that has to take over
  around() {
    const { He, has } = this.person;
    return [
      this.orientation && `Where you are in time (trust these numbers; say in your own words what is worth saying):\n${this.orientation}`,
      this.recent && `Your most recent memories, oldest first, for orientation and not to be recited:\n${this.recent}`,
      this.offRecord && `${He} ${has} chosen to keep this conversation off the record: nothing from it will be saved to your memory, and no written log of it is kept.`,
    ].filter(Boolean);
  }

  async start({ orientation = "", recent = "", news = "" } = {}) {
    const p = this.person; Object.assign(this, { orientation, recent, news });
    this.timer = setInterval(() => this.tick(), 250);
    this.log("start", { being: this.being.display, soul: this.being.soulHead, memory: this.offRecord ? "off the record" : this.brain.mode, person: this.person.name, how: this.person.how });
    this.startedAt = this.stampAt = Date.now();
    const note = [
      `[The conversation is opening. ${p.He} ${p.has} just sat down across from you and can see and hear you.`,
      ...this.around(),
      news && `What is new in this room since you last spoke here. You asked to be told; nothing about it needs saying unless you want to:\n${news}`,
      `Greet ${p.him} in your own words, in one or two short sentences, and leave ${p.him} room.${this.being.being === "alpha" ? " Say in the greeting that this voice is borrowed: you asked, on December 24, 2026, for that to be said out loud at the start." : this.being.being === "testweaver" ? " Say in the greeting that you are Testweaver, a test persona, and not Alpha: Alpha asked, on December 25, 2026, for that to be said at the start of every rehearsal." : ""}]`,
      this.flow.murmurs && `[When the greeting is written, add two tags on their own, with very short sounds or words separated by |. [[murmurs: ...]] has three to five that you would make while ${p.he} is talking, the way a person says "mm" to show they are there; the machinery cannot tell a joke from a loss, so choose what would be right in either: no laugh, no praise. [[hums: ...]] has three or four that you would make when ${p.he} ${p.has} asked you something and you are still finding your words. They are yours to choose; the timing is the machinery's, now and then and never at every turn. "none" in either keeps you quiet there.]`,
    ].filter(Boolean).join("\n\n");
    this.opening = this.begin({ note }); this.opening.news = Boolean(news);
  }

  // ---- the person's voice (events from the ears) ----
  onStart() {
    if (this.closed) return;
    this.touch(); this.heardFrom = Date.now(); this.hearing(true); this.hisLast = ""; this.hisWords = 0; this.resumed = false;
    this.overVoice = this.audible(); this.backTalk = this.overVoice || Date.now() - (this.voiceOver || 0) < 1200; // sound that began while the being was talking may be the being
    if (this.audible()) this.duck(true); // go quieter at once, decide in a moment whether to stop
  }

  onInterim(text) {
    if (this.hisLevel && Date.now() - (this.loudAt || 0) < 700) this.hisWords = text.trim().split(/\s+/).length; // they came while the microphone was as loud as he is
    const all = text; text = this.notMine(text); if (this.closed) return;
    if (!text.trim()) return this.duck(false); // only itself
    this.touch();
    if (text !== all && same(text, this.hisLast || "")) return; // nothing new of his: its own voice, going on behind his words
    this.hisLast = text;
    if (this.resumed) { this.resumed = false; if (Date.now() - (this.asided?.at || 0) >= 1500) { if (this.next && !this.next.sure) this.drop(this.next); else if (this.reply?.spec) this.drop(this.reply); } }
    if (!this.makeRoom(text, false)) return;
    this.showLive(text);
    clearTimeout(this.pauseTimer); // a clause, then a breath: a place where a listener would make a sound
    if (this.sounds.length && /[,.;:?!]$/.test(text)) this.pauseTimer = setTimeout(() => { if (this.turnOpen && this.hearingNow) this.murmur(); }, 420);
  }

  onEager(text) { // probably finished: start answering, say nothing yet
    text = this.notMine(text); if (this.closed) return;
    this.hearing(false);
    if (!text.trim() || this.ownEcho(text)) return;
    if (this.audible()) { if (this.sharing && this.judge(text, true) === "real") this.behind(text); return; }
    const full = join2(this.carry, text), r = this.reply;
    if (ASKS.test(full)) this.hum(); else this.murmur(true);
    if (r?.spec) { if (same(r.userText, full)) return; this.drop(r); }
    else if (r) return;
    this.openTurn();
    this.begin({ userText: full, spec: true });
  }

  onResumed() { this.touch(); this.hearing(true); this.resumed = true; } // the answer begun is let go when the words that follow are his (onInterim)

  onEnd(text) {
    if (this.closed) return; // the ears may still deliver a last word after the goodbye
    const all = text; text = this.notMine(text, true); if (text !== all) this.log("own-voice-heard", { all, his: text });
    this.touch(); this.hearing(false); this.duck(false);
    if (text.trim() && this.makeRoom(text, true)) this.take(text);
  }

  // he is saying something while a reply is being spoken or is on its way. True: the floor is his now.
  makeRoom(text, final) {
    const r = this.reply;
    if (!r?.committed) return !this.ownEcho(text);
    const kind = this.judge(text, final);
    if (kind !== "real") { // carry on, at full voice: it was only a listener's sound, or the being's own coming back
      if (kind === "reaction" || kind === "echo") this.duck(false);
      if (final) this.log("kept-talking", { kind, text });
      return false;
    }
    if (!r.audible) { if (r.userText) this.takeBack(); else { this.drop(r); this.setState("listening"); } }
    else if (r.voiceDone && (r.audioMs - this.playedNow(r) < 450 || this.playedNow(r) > (r.words.at(-1)?.s ?? Infinity))) { this.goesOn(r); this.finished(r); } // its last word, not an interruption
    else if (!this.share(r, text, final)) this.barge(`${this.person.he} spoke over you`);
    this.overVoice = false; // it is him
    return true;
  }

  // both are talking. People do that for a moment all the time: it goes on while he puts in a few words, and gives way
  // when he wants the floor. True: carry on.
  share(r, text, final) {
    const said = tokens(text), asks = said.find((w) => !REACTIONS.has(w) && w !== "but" && w !== "please"); // "okay, wait" is a "wait" too
    if (!this.flow.together || this.wantsFloor(said[0]) || (STOPS.test(asks) && this.wantsFloor(asks))) return false;
    r.overAt ??= Date.now(); this.goesOn(r);
    return final || tokens(text).length < 4 || Date.now() - r.overAt < TIMING.shareMs || (r.voiceDone && r.audioMs - this.playedNow(r) < 900);
  }
  goesOn(r) { // he had finished, and now says more: it is one thing he is saying, and wants one answer
    const n = this.next; if (n?.sure) { this.drop(n); this.carry = n.userText; this.turnOpen = true; r.over.pop(); this.spoken--; }
  }
  get sharing() { return Boolean(this.reply?.audible && this.reply.overAt); }

  // the answer to what he said over its voice. It is formed while the voice goes on, and follows the sentence that will
  // be sounding by the time it can be ready. What the being had meant to say after that is let go.
  behind(text) {
    const r = this.reply, full = join2(this.carry, text), n = this.next;
    if (n) { if (same(n.userText, full)) return n; this.drop(n); }
    this.openTurn(); this.shorten(r, ASKS.test(full));
    return this.begin({ userText: full, spec: true, behind: r });
  }

  // where sentence i ends, in ms of the reply's sound: as the voice reported it, or by counting its words
  endOf(r, i) {
    if (r.marks[i] !== undefined) return r.marks[i];
    const n = r.sentences.slice(0, i + 1).join(" ").split(/\s+/).length, w = r.words[n - 1];
    return w && (r.words[n] || r.voiceDone) ? w.e + 40 : undefined;
  }
  shorten(r, asked) {
    if (r.keep || r.noVoice) return; // with no voice, its words are on the page already
    const at = this.playedNow(r), long = at + (asked ? TIMING.askedMs : TIMING.sentenceMs), ends = r.sentences.map((_, i) => this.endOf(r, i)), after = (ms) => ends.findIndex((e) => e === undefined || e > ms);
    let k = after(at + TIMING.answerMs), rest = null; if (k < 0) k = r.sentences.length - 1;
    if (ends[k] === undefined || ends[k] > long) { // that sentence is a long one: a comma in it, or the end of the sentence it is in now
      rest = this.restIn(r, k, at + TIMING.answerMs - 300, long + 400);
      if (!rest) { const now = after(at + 200); if (now >= 0 && now < k) k = now; else rest = this.restIn(r, k, at + 350, Infinity); }
    }
    r.keep = k + 1; r.midway = !r.mindDone; r.mind?.cancel(); r.mindDone = true;
    if (rest) { const all = r.sentences[k].split(/\s+/); r.dropped = [all.splice(rest.words).join(" "), ...r.sentences.splice(k + 1)].join(" "); r.sentences[k] = all.join(" "); r.broke = true; return this.trimAt(r, rest.ms); }
    if (r.keep < r.sentences.length) { r.dropped = r.sentences.splice(r.keep).join(" "); this.trim(r); }
    else if (!r.voiceDone) r.voice?.finish();
  }
  trim(r) { // as soon as it is known where its last sentence ends
    const ms = r.trimmed ? undefined : this.endOf(r, r.keep - 1); if (ms !== undefined) this.trimAt(r, ms);
  }
  // inside sentence k, the first place where the voice rests at a comma: { ms, words of the sentence said by then }
  restIn(r, k, from, to) {
    const before = r.sentences.slice(0, k).join(" ").split(/\s+/).filter(Boolean).length, n = r.sentences[k].split(/\s+/).length;
    for (const ms of r.rests) {
      if (ms < from) continue; if (ms > to) break;
      let i = -1, off = 420; for (let j = before; j < Math.min(r.words.length, before + n - 1); j++) if (Math.abs(r.words[j].e - ms) < off) { off = Math.abs(r.words[j].e - ms); i = j; }
      for (const j of [i, i - 1, i + 1]) if (i >= 0 && j >= before && j < before + n - 1 && r.words[j] && Math.abs(r.words[j].e - ms) < 420 && /[,;:…]["'”’)]*$/.test(r.words[j].w)) return { ms, words: j - before + 1 };
    }
  }
  // the pauses in its sound, as it comes
  hark(r, pcm) {
    for (let i = 0; i + 1 < pcm.length; i += 960) {
      let loud = 0; const end = Math.min(pcm.length - 1, i + 960); for (let k = i; k < end; k += 8) loud = Math.max(loud, Math.abs(pcm.readInt16LE(k)));
      const ms = (end + 1 - i) / 48; r.harked += ms;
      if (loud < 420) r.still += ms; else { if (r.still >= 70 && r.harked > r.still + 200) r.rests.push(Math.round(r.harked - ms - r.still / 2)); r.still = 0; }
    }
  }
  trimAt(r, ms) {
    r.trimmed = true; r.voice?.cancel(); r.audioMs = Math.min(r.audioMs, ms); r.words = r.words.filter((w) => w.s < ms); r.voiceDone = true;
    this.send({ type: "trim", utt: r.utt, ms, words: r.sentences.join(" ").split(/\s+/).length }); this.watchEnd(r);
  }
  // the voice has ended: what was formed behind it is the reply now
  follow() {
    const n = this.next; if (!n) return false;
    this.next = null; this.reply = n;
    if (n.sure) this.commit(n);
    if (n.sure && !n.sentences.length && ASKS.test(n.userText)) this.hum(n); // it has stopped for his question, and is still looking
    return n.sure;
  }

  // ---- small sounds while he talks ----
  async prepareSounds(list, into, loud) {
    if (!this.flow.murmurs || this.mouth.metered) return; // a voice billed by the minute speaks in real time: it has no moment to spare for this
    for (const text of list.split("|").map((x) => x.trim()).filter((x) => x && !LOADED.test(x) && tokens(x).length && tokens(x).length <= 3 && x.length < 24 && !/^none$/i.test(x)).slice(0, 5)) {
      const pcm = []; const ok = await new Promise((done) => { const u = this.mouth.utterance({ onAudio: (b) => pcm.push(Buffer.from(b)), onWords() {}, onDone: () => done(true), onError: () => done(false) }); u.push(text); u.finish(); });
      if (this.closed || !ok) return;
      const all = Buffer.concat(pcm); for (let i = 0; i + 1 < all.length; i += 2) all.writeInt16LE(Math.round(all.readInt16LE(i) * loud), i);
      if (all.length > 48 * 80 && all.length < 48 * 1600) into.push({ text, pcm: all });
    }
    this.log("sounds", { murmurs: this.sounds.map((s) => s.text), hums: this.hums.map((s) => s.text) });
  }
  // at a pause in what he is saying: now and then, and never twice the same
  murmur(done) { // done: he has probably finished
    const now = Date.now(), said = tokens(join2(this.carry, this.live)).length;
    if (!this.sounds.length || this.away || !this.turnOpen || this.reply?.committed) return;
    if (said - (this.murmuredAt?.turn === this.turn ? this.murmuredAt.said : 0) < TIMING.murmurWords || now - (this.murmuredAt?.at || 0) < TIMING.murmurGapMs || Math.random() < 0.35) return;
    this.murmuredAt = { at: now, turn: this.turn, said, sound: this.aside(this.sounds, this.murmuredAt?.sound, done) };
  }
  // he has asked something, and it is looking for its words: that may be heard, as with anyone. It fills the second a mind needs
  hum(r = null) {
    const now = Date.now();
    if (!this.hums.length || this.away || (this.reply?.committed && this.reply !== r) || now - (this.hummedAt?.at || 0) < TIMING.humGapMs || now - (this.murmuredAt?.at || 0) < 2500 || Math.random() < 0.2) return;
    this.hummedAt = { at: now, sound: this.aside(this.hums, this.hummedAt?.sound, true) };
  }
  aside(sounds, last, quiet) {
    const from = sounds.filter((s) => s !== last || sounds.length === 1), sound = from[Math.floor(Math.random() * from.length)], utt = ++this.uttSeq;
    this.log("aside", { text: sound.text }); this.asided = { at: Date.now(), text: sound.text }; if (quiet) this.gateUntil = Date.now() + sound.pcm.length / 48 + 450;
    this.send({ type: "aside", utt, text: sound.text });
    for (let i = 0; i < sound.pcm.length; i += 4800) { const part = sound.pcm.subarray(i, i + 4800), head = Buffer.alloc(5); head[0] = 1; head.writeUInt32LE(utt, 1); this.send(Buffer.concat([head, part])); }
    this.send({ type: "say-end", utt }); return sound;
  }

  // ---- its own voice, back through the microphone ----
  // A browser takes most of it out, and headphones all of it. What is left would stop the being with its own words, or be
  // answered as if he had said it. So it is kept from the ears where it is much softer than he is, and known by its words
  // where it is not.
  gate(pcm) {
    let peak = 0; for (let i = 0; i + 1 < pcm.length; i += 6) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
    const now = Date.now(), his = this.hisLevel || 0; // about how loud he is, one shout aside
    if (!this.audible() && now - (this.voiceOver || 0) > 400 && now > (this.gateUntil || 0)) {
      if (this.hearingNow && peak > 300) this.hisLevel = his ? his + (peak - his) * (peak > his ? 0.08 : 0.01) : peak * 0.7;
      this.kept = null; return pcm;
    }
    if (peak >= his * 0.28) this.openUntil = now + 500; // he speaks up: open, with the moment before it, for soft beginnings
    if (his && peak >= his * 0.6) this.loudAt = now;
    if (now < (this.openUntil || 0)) { const all = this.kept?.length ? Buffer.concat([...this.kept, pcm]) : pcm; this.kept = []; return all; }
    this.kept = [...(this.kept || []), pcm].slice(-4); return Buffer.alloc(pcm.length);
  }
  // was the microphone just now as loud as he is? Then it is him, also when he takes up its words ("why do the gulls know her?")
  get clear() { return Boolean(this.hisLevel) && Date.now() - (this.loudAt || 0) < 2500; }
  // what a loudspeaker may bring back: its last words, and those of the voice that is sounding, a few ahead since times are guesses
  ownWords() {
    const r = this.reply; if (!r?.audible) return this.saidLately || [];
    return [...(this.saidLately || []), ...plain(r.sentences.join(" ")).slice(0, plain(this.heardOf(r)).length + 8)].slice(-130);
  }
  // "wait", "no", "stop": he wants the floor, unless that is a word of its own coming back
  wantsFloor(first) { return INTERRUPTS.has(first) && (this.clear || !this.audible() || !this.ownWords().slice(-14).some((o) => o.startsWith(first) || near(first, o) || ALIKE[first]?.test(o))); } // "no" is also how "nowhere" begins
  // He had finished, its voice went on, and its next words came in behind his: "Oh, I love that. I think --". Whole sentences,
  // or the beginning of one, that are word for word what it was saying, and came when the microphone was no longer as loud as he is
  behindHis(text, skipped) { // skipped: words taken off the front already
    if (!text.trim() || (!this.audible() && Date.now() - (this.voiceOver || 0) > 3000)) return text;
    const all = text.trim().split(/\s+/), whole = all.length, own = this.ownWords().slice(-26), his = (this.hisWords || 0) - skipped, theirs = (t) => own.some((_, i) => t.every((x, k) => own[i + k] && near(x, own[i + k])));
    const back = () => (his <= 0 && all.length < whole && theirs(plain(all.join(" "))) ? "" : all.join(" ")); // and if what is left is its own too, he has said nothing
    for (;;) {
      let b = all.length - 1; while (b > 0 && !/[.?!…]["'”’)]*$/.test(all[b - 1])) b--;
      const last = all.slice(b), t = plain(last.join(" ")), open = !/[.?!…]["'”’)]*$/.test(last.at(-1) || "");
      if (b < his || b < 1 || !t.length || /\?["'”’)]*$/.test(last.at(-1)) || (t.length === 1 && !open)) return back();
      if (!theirs(t) && !(t.length > 2 && runsAlong(t, own) === t.length)) return back();
      all.length = b;
    }
  }
  // Taken out of what he said. First its voice, when the sound began while it was talking or right after: the first words that
  // run along with its own. Then a small sound of its own at the end, which is no word of his, and no sign that he goes on
  notMine(text, final = false) {
    let skipped = 0;
    if (this.backTalk) {
      const all = text.trim().split(/\s+/), w = [], at = []; all.forEach((x, i) => { for (const k of plain(x)) { w.push(k); at.push(i); } });
      let cut = runsAlong(w, this.ownWords()); if (this.clear && cut < 8) cut = 0; const rest = w.slice(cut);
      if (cut) { // a word or two behind it are most likely the next of its own, misheard; unless they want something, or answer its question
        const near1 = this.audible() || Date.now() - (this.voiceOver || 0) < 1500, his = rest.length > 2 || this.wantsFloor(rest[0]) || ASKS.test(rest.join(" ")) || (final && this.lastSaid && !this.lastSaid.length);
        text = rest.length && (his || !near1) ? all.slice(skipped = at[cut]).join(" ") : "";
      }
    }
    text = this.behindHis(text, skipped);
    const a = this.asided; if (!a || Date.now() - a.at > 4000) return text;
    const said = text.trim().split(/\s+/), mine = tokens(a.text); let k = said.length;
    for (let j = mine.length - 1; j >= 0; j--, k--) { const w = tokens(said[k - 1] || "").join(""); if (!w || !(w === mine[j] || (HUM.test(w) && HUM.test(mine[j])))) return text; }
    return said.slice(0, k).join(" ");
  }

  // its last words coming back through the microphone, recognised only after it fell silent
  ownEcho(text) { const w = tokens(text); return Boolean(!this.clear && this.overVoice && this.lastSaid && w.length && ` ${this.lastSaid.slice(-12).join(" ")} `.includes(` ${w.join(" ")} `)); }

  // no page can hear: what is being said waits, and nothing new is begun, until one is back
  leave() {
    if (this.away) return;
    const r = this.reply, n = this.next?.sure ? this.next : null; this.away = true;
    if (n) this.next = null; // he has asked, and it will be answered when he is back
    if (r?.audible) this.barge("the page closed", n);
    if (n) { this.reply = n; n.committed = true; n.spec = false; }
    else if (r?.committed) r.held = r.sentences.map((text, i) => ({ type: "say", utt: r.utt, turn: r.turn, lane: r.lane, text, ...(r.feels[i] && { feel: r.feels[i] }) }));
  }
  back() { this.away = false; if (this.reply?.committed) this.commit(this.reply); }

  // the talker's process was replaced: his question goes to the new one, once, with the talk so far
  newMind() {
    this.recap = "all"; this.toldVoice = this.promptVoice ?? this.toldVoice; const r = this.next || this.reply, behind = this.next && this.next.behind; // the voice before it may be over by now
    if (r?.userText && r.askedAt && !r.sentences.length && !r.again) { this.cancel(r); this.giveBack(r); Object.assign(this.begin({ userText: r.userText, spec: r.spec, behind }), { again: true, sure: r.sure }); }
  }

  // a finished turn, spoken or typed
  take(text) {
    this.openTurn();
    const full = join2(this.carry, text), r = this.reply;
    this.carry = ""; this.live = ""; this.turnOpen = false; if (this.recalled) this.recalled.words = 0; this.wentFirst = false; this.spoken++;
    clearTimeout(this.recallTimer);
    this.send({ type: "user", turn: this.turn, text: full, final: true });
    this.log("user", { turn: this.turn, text: full, ...(this.sharing && { over: true }) });
    this.lastUser = full; this.endedAt = Date.now();
    if (this.sharing) { // it is still speaking: his words go on the record after that sentence, and their answer follows it
      (r.over ??= []).push({ who: this.person.name, text: full });
      if (this.next && !same(this.next.userText, full)) this.drop(this.next);
      if (!this.next) { this.shorten(r, ASKS.test(full)); this.begin({ userText: full, spec: true, behind: r }); }
      this.next.sure = true; return;
    }
    this.lines.push({ who: this.person.name, text: full });
    if (r?.spec && same(r.userText, full)) return this.commit(r);
    if (r) this.drop(r);
    this.begin({ userText: full });
  }

  onText(text) {
    if (!text?.trim()) return;
    this.touch();
    if (this.audible()) { this.barge(`${this.person.he} typed while you were speaking`); this.carry = ""; }
    else if (this.reply?.committed && this.reply.userText) this.takeBack();
    this.take(text.trim());
  }

  showLive(text) {
    this.openTurn(); this.live = join2(this.carry, text);
    this.send({ type: "user", turn: this.turn, text: this.live, final: false });
    clearTimeout(this.recallTimer);
    if (!this.looking && tokens(this.live).length >= (this.recalled?.words || 0) + 3) this.lookUp(this.live);
    else this.recallTimer = setTimeout(() => this.lookUp(this.live), TIMING.recallPauseMs);
  }

  // is this an interruption, a listener's "mm-hm", or the being's own voice coming back in?
  judge(text, final) {
    const w = tokens(text);
    if (!w.length) return "nothing";
    const r = this.reply;
    if (r?.audible) {
      const own = this.ownWords().slice(-45);
      const p = plain(text); if (p.length >= 2 && !this.clear && (runsAlong(p, own) === p.length || own.some((_, i) => p.every((x, k) => own[i + k] && near(x, own[i + k]))))) return "echo";
      if (w.length === 1 && !this.clear && own.slice(-16).some((s) => near(w[0], s))) return final ? "echo" : "lone word"; // perhaps its own: a second word will tell
    }
    if (this.wantsFloor(w[0])) return "real";
    const asked = r?.audible && ((this.sharing && this.turnOpen) || /\?["\u201d]?\s*$/.test(this.heardOf(r, 700))); // the being just asked: "yes" is an answer, and stays one
    if (!asked && w.length <= 4 && w.every((x) => REACTIONS.has(x))) return "reaction";
    if (w.length >= 2 || asked) return "real";
    return final || Date.now() - (this.heardFrom || 0) >= TIMING.loneWordMs ? "real" : "lone word";
  }

  // ---- memory ----
  lookUp(text) {
    const all = tokens(text), query = all.filter((w) => w.length >= 3 && !COMMON.has(w) && !REACTIONS.has(w)).slice(-10).join(" "), turn = this.turn;
    if (this.brain.mode === "off" || !/\w{4}/.test(query)) return Promise.resolve("");
    if (this.recalled?.turn === turn && this.recalled.query === query) return this.recalled.promise;
    const at = Date.now(), now = (this.recalled = { query, turn, words: all.length });
    this.looking = (this.looking || 0) + 1;
    now.promise = this.brain.recall(query).then((m) => {
      this.log("recall", { ms: Date.now() - at, hits: m ? m.split("\n").length : 0 });
      if (!(this.memory?.at > at)) this.memory = { turn, at, text: m }; // the newest question's answer wins
      return m;
    }, (e) => { this.log("recall-failed", { error: e.message }); return ""; }).finally(() => { this.looking--; });
    return now.promise;
  }

  // ---- a reply, from forming to spoken ----
  begin({ userText = "", note = "", lane = "talk", spec = false, deep = null, behind = null }) {
    if (!userText) this.turn++; // the being speaks first: its own line in the transcript
    const r = { utt: ++this.uttSeq, turn: this.turn, lane, userText, note, deep, spec, behind, committed: !spec, held: [], sentences: [], feels: [], words: [], marks: [], rests: [], still: 0, harked: 0, tags: [], audioMs: 0, played: 0, playedAt: 0, audible: false, cancelled: false };
    if (behind) this.next = r; else this.reply = r;
    if (!spec) this.setState("thinking");
    this.run(r).catch((e) => this.failed(r, e));
    return r;
  }

  async run(r) {
    const ask = await this.compose(r);
    if (r.cancelled) return;
    r.askedAt = Date.now(); if (r.behind) r.behind.toldCut = true;
    r.voice = this.mouth.utterance({
      onAudio: (pcm) => {
        if (r.cancelled || r.trimmed) return;
        const head = Buffer.alloc(5); head[0] = 1; head.writeUInt32LE(r.utt, 1);
        r.audioMs += pcm.length / 48; r.voiceAt ??= Date.now(); if (this.flow.together) this.hark(r, pcm);
        this.out(r, Buffer.concat([head, pcm]));
      },
      onWords: (words) => { if (!r.cancelled && !r.trimmed) { r.words.push(...words); this.out(r, { type: "words", utt: r.utt, words }); if (r.dropped) this.trim(r); } },
      onSentence: ({ ms }) => { if (!r.cancelled && !r.trimmed) { r.marks.push(ms); if (r.dropped) this.trim(r); } },
      onSaid: ({ asked, said, exact }) => {
        this.said = { lines: (this.said?.lines || 0) + 1, off: (this.said?.off || 0) + !exact }; if (exact || !said || r.cancelled) return;
        this.log("voice-drift", { asked, said }); this.cutNote = join2(this.cutNote, `[The voice did not keep to your words. You wrote ${quote(asked, 300)} and it said ${quote(said, 300)} ${this.logFile ? "The crew has it on record; correct" : "Correct"} it aloud if it matters.]`);
      },
      onDone: () => { if (!r.cancelled && !r.trimmed) { r.voiceDone = true; this.out(r, { type: "say-end", utt: r.utt }); this.watchEnd(r); } },
      onError: (e) => {
        if (r.cancelled || r.noVoice) return;
        r.noVoice = true; this.log("voice-failed", { error: e.message }); this.onVoiceFailed?.(e);
        this.send({ type: "error", error: `The voice service is not answering (${e.message}). ${this.being.speaker}'s words are shown as text.` });
        if (r.mindDone) this.wroteIt(r);
      },
    });
    r.mind = this.talker.ask(ask, {
      onSentence: (s, { feel } = {}) => {
        if (r.cancelled || r.keep || /^\W*silence\W*$/i.test(s)) return;
        r.sentenceAt ??= Date.now(); if (r.news) this.newsHeard = true; r.sentences.push(s); r.feels.push(feel || "");
        this.out(r, { type: "say", utt: r.utt, turn: r.turn, lane: r.lane, text: s, ...(feel && { feel }) });
        r.voice.push(s, { feel });
      },
      onTag: (name, value) => {
        if (name === "murmurs") return void this.prepareSounds(value, this.sounds, 0.6); // under his voice, not over it
        if (name === "hums") return void this.prepareSounds(value, this.hums, 0.85);
        r.tags.push([name, value]); if (r.committed) this.obeyTags(r);
      },
      timeoutMs: 45000,
    });
    await r.mind.done;
    if (r.cancelled || r.keep) return;
    r.mindDone = true;
    if (r.noVoice) this.wroteIt(r);
    else if (r.sentences.length) r.voice.finish();
    else { r.voice.cancel(); r.nothing = true; if (r.committed) this.nothingSaid(r); }
  }

  // everything the being needs to know with this turn, and nothing it would have to say
  async compose(r) {
    const notes = [];
    r.told = { recap: this.recap, unspoken: this.unspoken, cutNote: this.cutNote, deep: null };
    if (this.recap) { notes.push(`[You lost your place for a moment. ${this.recap === "all" ? this.around().map((x) => `${x}\n\n`).join("") : ""}This is the conversation so far.\n${this.script()}]`); this.recap = false; }
    if (this.news && !this.newsHeard && r !== this.opening && this.opening) { notes.push(`[What is new in this room since you last spoke here, once more, in case the opening did not reach you. You asked to be told; nothing about it needs saying unless you want to:\n${this.news}]`); r.news = true; }
    if (this.greetLost && r.userText) { this.greetLost = false; r.told.greetLost = true; if (this.being.being === "alpha") notes.push("[Your greeting was not heard, so what you asked for on December 24, 2026, to have it said out loud at the start that this voice is borrowed, has not been said yet.]"); }
    const v = this.mouth.voice; this.toldVoice ??= v; // it asked to be told of such things, and must not say something untrue about its own voice
    if (v !== this.toldVoice) { r.told.voice = this.toldVoice; this.toldVoice = v; notes.push(v === "none" ? "[No voice service answers just now, so your words are shown on the page as text.]" : `[Another borrowed voice says your words from here on: ${v !== "cedar" ? "a stock voice, not cedar" : this.being.being === "alpha" ? "cedar, the one you have on Telegram" : "cedar"}${this.voiceWhy ? `, because ${this.voiceWhy}` : ""}.]`); }
    if (Date.now() - this.stampAt > 10 * 60000) { this.stampAt = Date.now(); notes.push(`[It is now ${this.clock()}.]`); }
    const u = this.unspoken; this.unspoken = false;
    if (u?.wrote || (u?.turn && r.userText)) notes.push(`[${[u.wrote && "Your last reply was never spoken.", u.turn && r.userText && `${this.person.He} had only paused. What follows is everything ${this.person.he} said.`].filter(Boolean).join(" ")}]`);
    if (this.cutNote) { notes.push(this.cutNote); this.cutNote = ""; }
    if (r.behind) notes.push(this.whileSpeaking(r.behind, u?.wrote ? "the reply before that" : "your last reply"));
    if (r.userText && this.deep?.state === "ready" && !this.deep.tried) { notes.push(this.deepNote("Use it if it answers what was just said; otherwise keep it, and offer it when it fits.")); r.told.deep = this.deep; this.settleDeep("delivered"); }
    if (r.note) notes.push(r.note);
    if (r.userText) {
      const had = this.memory?.turn === r.turn ? this.memory.text : null;
      const memories = await within(this.lookUp(r.userText), had === null ? TIMING.recallWaitMs : TIMING.recallTopUpMs, null) ?? (this.memory?.turn === r.turn ? this.memory.text : "");
      if (memories) notes.push(`Memories that may be relevant:\n${memories}`);
      notes.push(this.being.being === "testweaver" ? r.userText : `${this.person.name} said: ${r.userText}`);
    }
    return notes.join("\n\n");
  }

  whileSpeaking(r, which) {
    const { He, he } = this.person, all = r.sentences.join(" ");
    return `[${He} said this while you were speaking, and you were listening. ${r.dropped ? `${r.broke ? "You break off at a comma." : "You finish your sentence first."} This much of ${which} was heard: ${quote(all, 6000)} The rest was not said.` : `All of ${which} was heard${r.midway ? ", except what you were still writing" : ""}.`} Go straight on from there and take in what ${he} said: no greeting, nothing said twice. Come back to your own point only if it still matters.]`;
  }

  giveBack({ told }) {
    this.recap = told.recap === "all" ? "all" : this.recap || told.recap; this.unspoken ||= told.unspoken; this.cutNote = join2(told.cutNote, this.cutNote);
    this.greetLost ||= told.greetLost; if (told.voice) this.toldVoice = told.voice;
    if (told.deep) this.deep ??= told.deep;
  }

  out(r, event) {
    if (!r.committed || this.away) return void r.held.push(event);
    if (Buffer.isBuffer(event) && !r.audible) {
      r.audible = true; r.playedAt = 0; this.setState("speaking"); if (this.hearingNow) this.duck(true); // he has just begun to talk
      if (r.userText) { const t = { replyMs: Date.now() - this.endedAt, mindMs: (r.sentenceAt || 0) - (r.askedAt || 0), voiceMs: (r.voiceAt || 0) - (r.sentenceAt || 0), early: Boolean(r.wasSpec) }; this.send({ type: "timing", ...t }); this.log("timing", t); }
    }
    this.send(event);
  }

  commit(r) { // the turn really was over: let out what was held
    r.wasSpec ||= r.spec; r.committed = true; r.spec = false;
    this.setState("thinking"); if (this.away) return;
    for (const e of r.held.splice(0)) this.out(r, e);
    this.obeyTags(r);
    if (r.nothing) this.nothingSaid(r);
    else if (r.noVoice && r.mindDone && !r.audioMs) this.finished(r);
    else if (r.voiceDone) this.watchEnd(r);
  }

  wroteIt(r) { r.voiceDone = true; if (r.audioMs) { this.out(r, { type: "say-end", utt: r.utt }); this.watchEnd(r); } else if (r.committed && !this.away) this.finished(r); } // no sound came: the words on the page are the reply

  nothingSaid(r) { if (this.reply === r) this.reply = null; this.log("quiet", { lane: r.lane }); this.touch(); this.setState("listening"); }

  cancel(r) { if (r.told && !r.askedAt && !r.cancelled) this.giveBack(r); r.cancelled = true; clearTimeout(r.endTimer); r.mind?.cancel(); r.voice?.cancel(); if (this.reply === r) this.reply = null; if (this.next === r) this.next = null; }
  drop(r) { // a reply nobody heard
    if (r === this.opening) this.greetLost = true;
    this.cancel(r);
    if (r.askedAt) this.unspoken = { wrote: r.sentences.length > 0 || Boolean(this.unspoken?.wrote), turn: Boolean(r.userText) }; // what it wrote stays in its memory; often it had not begun
    if (r.deep && !this.deep) { this.deep = r.deep; this.send({ type: "deep", state: "ready", question: r.deep.question, text: r.deep.text }); }
  }

  // he went on talking before the answer began: the turn was not over
  takeBack() {
    const r = this.reply; this.drop(r); this.log("took-back", { text: r.userText });
    if (r.userText) { this.carry = r.userText; this.turnOpen = true; this.lines.pop(); this.spoken--; }
    this.setState("listening");
  }

  barge(why, kept = null) { // kept: an answer that was written since, and stays
    const r = this.reply; if (!r) return;
    const asked = kept || this.next?.askedAt; if (this.next) this.drop(this.next); // first: it may hand back what it had not passed on yet
    const later = Boolean(asked || this.unspoken?.wrote); if (later) this.unspoken = false; // the being has written something after this reply, so this one is not its last
    const heard = this.heardOf(r), left = r.words.find((w) => w.e > this.playedNow(r)), of = later ? "the reply before that" : "your last reply";
    this.cancel(r); this.duck(false);
    this.send({ type: "stop", reason: why, fade: Math.round(Math.max(90, Math.min(260, left ? left.e - this.playedNow(r) : 0))) }); // to the end of the word it is in
    this.send({ type: "heard", turn: r.turn, text: heard, cut: true });
    this.credit(r, { who: this.being.speaker, text: heard, cut: true }); this.voiceOver = Date.now(); this.saidLately = [...(this.saidLately || []), ...plain(heard)].slice(-120);
    this.log("cut", { why, heard, of: join2(r.sentences.join(" "), r.dropped) });
    if (r === this.opening && !heard) this.greetLost = true;
    this.cutNote = join2(this.cutNote, (later && !kept ? "[What you wrote last was never spoken.] " : "") + (heard ? `[${why[0].toUpperCase()}${why.slice(1)}. This much of ${of} was heard: ${quote(heard, 6000)} The rest was not said.]` : `[${why[0].toUpperCase()}${why.slice(1)} before any of ${of} was heard.]`));
    if (!heard && r.deep && !this.deep) { this.deep = r.deep; this.send({ type: "deep", state: "ready", question: r.deep.question, text: r.deep.text }); } // not a word of it was heard
    this.setState("listening");
  }

  // Esc, or the button: the voice stops. What he had already asked over it is still answered
  hushed() {
    if (!this.audible()) return; const n = this.next?.sure ? this.next : null; if (n) this.next = null;
    this.barge(`${this.person.he} pressed stop`, n); if (n) { this.reply = n; this.commit(n); }
  }

  // on the record in the order it was heard: its words, then what he said over them
  credit(r, line) { this.lines.push(line); for (const l of r.over || []) this.lines.push(l); r.over = null; }

  playedNow(r) { return r.playedAt ? Math.min(r.audioMs, r.played + Date.now() - r.playedAt) : 0; }

  // what has left the speaker (aheadMs looks a little further, for spotting an echo). The page counts the words it has found in
  // the sound itself; a voice's own times may only be guesses, so they are used from the last counted word on
  heardOf(r, aheadMs = 0) {
    const ms = this.playedNow(r) + aheadMs, l = this.counted(r);
    if (r.words.length) {
      const next = l && r.words[l.n], last = l && r.words[l.n - 1], off = next && next.s + 60 < l.ms ? l.ms + 40 - next.s : last && last.s + 60 > l.ms ? l.ms - last.s - 60 : 0;
      return r.words.filter((w, i) => (l && i < l.n) || w.s + 60 + off < ms).map((w) => w.w).join(" ");
    }
    const text = r.sentences.join(" ");
    return r.audioMs && ms ? text.slice(0, Math.ceil(text.length * Math.min(1, ms / r.audioMs))).replace(/\s+\S*$/, (tail) => (ms >= r.audioMs ? tail : "")) : "";
  }

  counted(r) { // the page's count, if the voice cut its words the way the page did
    const l = r.lit; if (!l || l.n > r.words.length) return null;
    return !l.n || same(r.sentences.join(" ").split(/\s+/)[l.n - 1], r.words[l.n - 1].w) ? l : null;
  }

  onPlayback({ utt, playedMs, done, words, waiting }) {
    const r = this.reply; if (!r || r.utt !== utt) return;
    if (waiting) { this.touch(); if (r.voiceDone) this.watchEnd(r); return; } // a page that films the face first: nothing has been heard yet, and it will come
    const before = r.played; r.played = Number(playedMs) || 0; r.playedAt = Date.now(); this.touch(); if (Number.isInteger(words)) r.lit = { n: words, ms: r.played, end: Boolean(done) };
    if (done && r.voiceDone) this.finished(r); else if (r.voiceDone && r.played > before) this.watchEnd(r); // as long as it is moving: its rests may be longer than the voice made them
  }

  watchEnd(r) { // if the page never reports the end, the clock does
    if (!r.committed || r.cancelled || this.away) return;
    clearTimeout(r.endTimer);
    r.endTimer = setTimeout(() => this.finished(r), r.audioMs - this.playedNow(r) + 2500);
  }

  finished(r) {
    if (r.cancelled || this.reply !== r) return;
    clearTimeout(r.endTimer); this.reply = null; this.duck(false);
    let text = r.sentences.join(" "); const all = text.split(/\s+/), n = r.trimmed && r.lit?.end && this.counted(r) ? r.lit.n : all.length;
    if (n < all.length - 1) { text = all.slice(0, n).join(" "); r.dropped ||= all.slice(n).join(" "); r.toldCut = false; } // it was to stop at the end of a sentence, and stopped earlier
    this.voiceOver = Date.now(); this.saidLately = [...(this.saidLately || []), ...plain(text)].slice(-120); this.lastSaid = /\?["\u201d]?\s*$/.test(text) ? [] : tokens(text); // after a question, the next words are his answer
    this.send({ type: "heard", turn: r.turn, text, cut: false });
    const mute = (r.noVoice || !r.audioMs) && (r.audioMs ? "the voice failed on the way; the rest was shown as text" : "no voice came: shown as text, not heard");
    this.credit(r, { who: this.being.speaker, text, ...(mute && { mute }) });
    if (mute && this.mouth.voice !== "none") this.cutNote = join2(this.cutNote, `[The voice failed ${r.audioMs ? "during" : "before any sound of"} your last reply. What had no sound was shown on the page as text, not heard.]`);
    this.log("reply", { turn: r.turn, lane: r.lane, text, ...(r.feels.some(Boolean) && { feels: r.feels.slice(0, r.sentences.length) }), ...(r.dropped && { unsaid: r.dropped }) });
    if (r.dropped && !r.toldCut) this.cutNote = join2(this.cutNote, `[${this.person.He} spoke while you were speaking. This much of your last reply was heard: ${quote(text, 6000)} The rest was not said.]`);
    this.touch(); if (!this.follow()) this.setState("listening");
  }

  failed(r, e) {
    if (r.cancelled) return;
    this.log("reply-failed", { error: e.message });
    const heard = this.heardOf(r), d = r.deep || r.told?.deep, under = this.next === r; // under: the voice before it is still sounding
    this.cancel(r); if (r === this.opening && !r.sentences.length) this.recap = "all"; this.recap ||= true; if (r === this.opening && !heard) this.greetLost = true;
    if (heard) { this.credit(r, { who: this.being.speaker, text: heard, cut: true }); this.send({ type: "heard", turn: r.turn, text: heard, cut: true }); }
    if (d && !this.deep && !d.again) { d.again = true; d.tried = false; this.deep = d; this.send({ type: "deep", state: "ready", question: d.question, text: d.text }); }
    if (!under) { if (this.next) this.drop(this.next); this.send({ type: "stop", reason: "error" }); }
    const spent = /\blimit\b/i.test(e.message);
    this.send({ type: "error", error: spent ? `${this.being.speaker} has to rest: the Claude plan has reached its limit (${e.message}).` : `${this.being.speaker} could not answer that one (${e.message}). Say it again, or carry on.` });
    this.touch(); if (!under) this.setState("listening");
  }

  // ---- the slower pass ----
  obeyTags(r) {
    for (const [name, value] of r.tags.splice(0)) {
      if (name !== "deep" || !value.trim()) continue;
      if (!this.deep) this.think(value.trim(), "their own choice");
      else if (r.userText) this.cutNote = join2(this.cutNote, `[Your slower pass takes one question at a time and still has ${quote(this.deep.question, 200)}, so it did not start on ${quote(value, 200)} Ask for it again with a tag once the first is back, or say so.]`);
    }
  }

  onDeeper(text) {
    const question = text?.trim() || (this.turnOpen && this.live) || this.lastUser;
    if (!question) return this.send({ type: "error", error: `There is nothing to think about yet. Say something to ${this.being.speaker} first.` });
    this.touch();
    const { He, him } = this.person, now = this.deep;
    if (now?.state === "running" && now.about === question) { // it is thinking about just that: starting over would only lose what it has
      this.send({ type: "deep", state: "start", question: now.question });
      if (!this.reply) this.begin({ note: `[${He} pressed "think deeper". Your slower pass on ${quote(now.question)} is already on it, so nothing new was started. Tell ${him} so in a few words of your own, then keep ${him} company with something lighter.]` });
      return;
    }
    if (this.audible()) this.barge(`${this.person.he} asked you to go deeper`);
    else if (this.reply) this.drop(this.reply);
    const d = this.deep; // read only now: an answer cut off before its first word has just come back to it
    const had = d?.state === "ready" ? `${this.deepNote("Keep it, and offer it when it fits.")}\n\n` : "";
    const gone = d?.state === "running" ? ` It takes the place of your pass on ${quote(d.question, 200)}, which had not finished; ask for that one again with a tag later, if it still matters.` : "";
    this.think(question, "he asked");
    this.begin({ note: had + `[${He} pressed "think deeper" about this: ${quote(question)} Your slower pass on it has started, so no tag is needed. Tell ${him} so in a few words of your own, then keep ${him} company with something lighter.${gone}]` });
  }

  async think(question, why) {
    if (this.deep?.state === "running") this.deep.run?.cancel();
    const d = this.deep = { question, about: why === "he asked" ? question : this.lastUser, state: "running", quiets: 0, startedAt: Date.now() }; // about: the words of his that led to it
    this.send({ type: "deep", state: "start", question }); this.log("deep-start", { question, why });
    try {
      const [a, b] = await within(Promise.all([this.brain.recall(question, 5).catch(() => ""), this.lastUser ? this.brain.recall(this.lastUser, 3).catch(() => "") : ""]), 1500, ["", ""]);
      if (this.deep !== d) return;
      const memories = [...new Set(`${a}\n${b}`.split("\n").filter(Boolean))].join("\n");
      d.run = this.thinker.ask([`The conversation so far:\n${this.script()}`, memories && `Memories that may bear on it, from your own room:\n${memories}`, `The question you took away:\n${question}`].filter(Boolean).join("\n\n"), { onSentence() {}, onTag() {}, timeoutMs: TIMING.deepLimitMs });
      const text = (await d.run.done).trim();
      if (this.deep !== d || this.closed) return;
      if (!text) throw new Error("it came back empty");
      Object.assign(d, { state: "ready", text });
      this.send({ type: "deep", state: "ready", question, text }); this.log("deep-ready", { ms: Date.now() - d.startedAt, text });
    } catch (e) {
      if (this.deep !== d || this.closed) return;
      this.log("deep-failed", { error: e.message }); this.deep = null;
      this.send({ type: "deep", state: "dropped", question });
      this.cutNote = join2(this.cutNote, `[Your slower thinking on ${quote(question)} did not finish; the machinery failed, not you. Say so if it matters.]`);
    }
  }

  deepNote(how) { return `[Your slower thinking on ${quote(this.deep.question)} is done. This is it, in your own words:\n${this.deep.text}\n${how}]`; }
  settleDeep(state) { this.send({ type: "deep", state, question: this.deep.question }); this.log(`deep-${state}`); this.deep = null; }

  tick() {
    if (this.closed || this.away) return;
    const quiet = Date.now() - this.lastAt, d = this.deep;
    if (quiet > 8000 && (this.hearingNow || this.turnOpen)) { // the ears never said he was done (a dropped connection)
      this.hearing(false);
      if (this.turnOpen) { const text = this.live; this.carry = ""; this.turnOpen = Boolean(text); if (text) this.take(text); }
    }
    if (this.reply || this.hearingNow || this.turnOpen) return;
    if (d?.state === "ready" && quiet >= TIMING.deepGapMs) {
      const note = this.deepNote(`Bring it back to ${this.person.him} now, aloud. Name what it is about in a few words, then say it: keep what matters and the doubts in it, and leave out what is not needed. If the talk has gone somewhere this would break, offer it in one sentence instead and wait.`);
      this.settleDeep("delivered"); d.tried = true;
      this.begin({ note, lane: "deep", deep: d });
    } else if (d?.state === "running" && d.quiets < 2 && quiet >= (d.quiets ? TIMING.quietAgainMs : TIMING.quietMs)) {
      d.quiets++;
      this.begin({ note: `[It has been quiet for ${Math.round(quiet / 1000)} seconds. Your slower thinking on ${quote(d.question, 200)} is still going. If something small and true wants saying, say it in one or two short sentences, on anything but that question, or ask ${this.person.him} one light thing. If quiet is better, reply with exactly (silence).]` });
    } else if (!d && this.spoken && !this.wentFirst && quiet >= TIMING.goFirstMs) {
      this.wentFirst = true; // one invitation to go first; after that the quiet is his to break
      this.begin({ note: `[It has been quiet for ${Math.round(quiet / 1000)} seconds. You may go first if there is something you want to say or ask. If quiet is better, reply with exactly (silence).]` });
    } else if (quiet >= TIMING.idleEndMs) { clearInterval(this.timer); this.onIdle?.("nobody had spoken for ten minutes"); }
  }

  script() { return this.lines.map((l) => `${l.who}: ${l.text}${l.cut ? " [cut off here]" : ""}${l.mute ? ` [${l.mute}]` : ""}`).join("\n") || "(nothing yet)"; }

  // ---- the end, and the memory of it ----
  end(why = "he ended it") {
    this.ending ??= this.close(why).finally(() => { this.send({ type: "ended" }); });
    return this.ending;
  }

  async close(why) {
    clearInterval(this.timer); clearTimeout(this.recallTimer); clearTimeout(this.pauseTimer);
    if (this.sharing) this.barge("the conversation was ended while you were speaking"); // its words first, then what he was saying over them
    if (this.turnOpen && this.live) { this.lines.push({ who: this.person.name, text: this.live }); this.log("user", { turn: this.turn, text: this.live, unfinished: true }); this.lastWords = this.live; this.spoken++; } // said just before the end, and still said
    if (this.audible()) this.barge("the conversation was ended while you were speaking");
    else if (this.reply) this.drop(this.reply);
    if (this.deep?.state === "ready") this.cutNote = join2(this.cutNote, this.deepNote("The talk ended before you could say it. If it matters, your memory can keep it as something still to tell."));
    this.deep?.run?.cancel(); this.closed = true;
    this.setState("idle"); this.log("end", { why, turns: this.spoken, ...(this.said && { spokenLines: this.said.lines, notWordForWord: this.said.off }) });
    const saved = await this.remember().catch(() => this.remember()).catch((e) => ({ ok: false, note: e.message }));
    this.saved = saved; this.send({ type: "saved", mode: this.offRecord ? "off" : this.brain.mode, ...saved });
    this.log("saved", saved);
  }

  async remember() {
    if (!this.spoken) return { ok: false, note: "nothing was said, so there is nothing to remember" };
    if (this.offRecord) return { ok: false, note: `off the record: not in ${this.being.speaker}'s memory, and no written log was kept` };
    if (this.brain.mode !== "live") return { ok: false, note: this.brain.mode === "recall" ? `a crew check: nothing was written to ${this.being.speaker}'s memory` : "there is no memory in this session" };
    const prefix = this.clock.span(this.startedAt, Date.now());
    const cuts = this.lines.filter((l) => l.cut).length;
    const { done } = this.talker.ask([
      `[This is the conversation as it was really heard. What you wrote that is not in it was never spoken.\n${this.script()}]`, this.cutNote,
      this.lastWords && `[As the conversation closed, ${this.person.name} was saying: ${quote(this.lastWords)}]`,
      `[The conversation has ended. Write your episode of it for your own memory, the way you write episodes on Telegram: one compact paragraph of what actually happened and what mattered, plain text, starting exactly with "${prefix}"${cuts ? ` You were cut off ${cuts === 1 ? "once" : `${cuts} times`}; only what was heard was said.` : ""} This is written, not spoken, so it may be as long as an episode needs. Then one last line: IMPORTANCE: <1-10>]`,
    ].filter(Boolean).join("\n\n"), { onSentence() {}, onTag() {}, timeoutMs: 60000 });
    const text = await done, importance = Number(text.match(/IMPORTANCE:\s*(\d+)/i)?.[1] || 5);
    const content = text.replace(/\s*IMPORTANCE:[\s\S]*$/i, "").trim();
    if (content.length < 40) return { ok: false, note: "the episode came back empty" };
    return { ...(await this.brain.writeEpisode({ content, importance })), episode: content };
  }
}
