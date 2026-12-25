// conversation.mjs - who speaks when. One live conversation between a person and one being.
//
//   ears  -> what the person is saying, word by word, always open (also while the being talks)
//   talker -> the being, answering at speaking speed. It starts on a likely end of turn and is held
//             back until the turn is really over, so the wait is spent thinking, not listening
//   thinker -> the same being on its slower pass over one question, in the background. The talker
//             keeps the person company meanwhile, and brings the answer back when the floor is free
//   mouth -> the talker's sentences, spoken as written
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
  deepGapMs: 900,          // quiet needed before a deeper answer is brought back
  quietMs: 6000,           // quiet during deeper thinking before the being may say something small
  quietAgainMs: 12000,     // and before a second small thing; never a third
  goFirstMs: 22000,        // an ordinary long quiet: the being may go first, once
  idleEndMs: 10 * 60000,   // nobody has said anything for this long: close the conversation
  deepLimitMs: 150000,     // a deeper thought that takes longer than this is dropped, and said so
};

const REACTIONS = new Set("mm mmm mhm mmhm hmm hm huh uh uhhuh um ah oh ooh aha yeah yep yup yes ya right okay ok sure wow nice cool true totally exactly really gotcha absolutely definitely great good i see got it makes sense of course".split(" "));
const INTERRUPTS = new Set("wait stop hold hang no nope sorry actually but excuse pause quiet hey alpha seam shh shush listen".split(" "));
const COMMON = new Set("about that this what when where which would could should there their they them then than have been were with from your yours just like know think really yeah okay well want going gonna some something thing things very much more kind sort mean said tell".split(" "));

const tokens = (t) => String(t).toLowerCase().replace(/[\u2019']/g, "").match(/[\p{L}\p{N}]+/gu) || [];
const same = (a, b) => tokens(a).join(" ") === tokens(b).join(" ");
const join2 = (a, b) => [a, b].map((x) => (x || "").trim()).filter(Boolean).join(" ");
const quote = (t, n = 600) => `"${String(t).replace(/\s+/g, " ").trim().slice(0, n)}"`;
const within = (promise, ms, fallback) => Promise.race([promise, new Promise((r) => setTimeout(r, ms, fallback))]);

export class Conversation {
  // send(object | Buffer) reaches the page, or nowhere while no page is attached.
  // person says truthfully who is there: { name, He, he, him, has }
  constructor({ being, person, talker, thinker, mouth, brain, send, logFile, clock, offRecord = false, onIdle, onVoiceFailed }) {
    Object.assign(this, { being, person, talker, thinker, mouth, brain, send, clock, offRecord, onIdle, onVoiceFailed });
    this.logFile = logFile;
    if (logFile) mkdirSync(dirname(logFile), { recursive: true });
    this.state = "idle"; this.turn = 0; this.turnOpen = false; this.uttSeq = 0;
    this.reply = null;        // the reply being formed or spoken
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

  async start({ orientation = "", recent = "" } = {}) {
    const p = this.person;
    this.timer = setInterval(() => this.tick(), 250);
    this.log("start", { being: this.being.display, soul: this.being.soulHead, memory: this.offRecord ? "off the record" : this.brain.mode });
    this.startedAt = this.stampAt = Date.now();
    const note = [
      `[The conversation is opening. ${p.He} ${p.has} just sat down across from you and can see and hear you.`,
      orientation && `Where you are in time (trust these numbers; say in your own words what is worth saying):\n${orientation}`,
      recent && `Your most recent memories, oldest first, for orientation and not to be recited:\n${recent}`,
      this.offRecord && `${p.He} ${p.has} chosen to keep this conversation off the record: nothing from it will be saved to your memory.`,
      `Greet ${p.him} in your own words, in one or two short sentences, and leave ${p.him} room.${this.being.being === "alpha" ? " Say in the greeting that this voice is borrowed: you asked, on December 24, 2026, for that to be said out loud at the start." : ""}]`,
    ].filter(Boolean).join("\n\n");
    this.begin({ note });
  }

  // ---- the person's voice (events from the ears) ----
  onStart() {
    if (this.closed) return;
    this.touch(); this.heardFrom = Date.now(); this.hearing(true);
    this.overVoice = this.audible(); // sound that began while the being was talking may be the being
    if (this.audible()) this.duck(true); // go quieter at once, decide in a moment whether to stop
  }

  onInterim(text) {
    if (this.closed || !text.trim()) return;
    this.touch();
    if (!this.makeRoom(text, false)) return;
    this.showLive(text);
  }

  onEager(text) { // probably finished: start answering, say nothing yet
    if (this.closed) return;
    this.hearing(false);
    if (this.audible() || !text.trim() || this.ownEcho(text)) return;
    const full = join2(this.carry, text), r = this.reply;
    if (r?.spec) { if (same(r.userText, full)) return; this.drop(r); }
    else if (r) return;
    this.openTurn();
    this.begin({ userText: full, spec: true });
  }

  onResumed() { this.touch(); this.hearing(true); if (this.reply?.spec) this.drop(this.reply); }

  onEnd(text) {
    if (this.closed) return; // the ears may still deliver a last word after the goodbye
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
    else if (r.voiceDone && r.audioMs - this.playedNow(r) < 450) this.finished(r); // its last word, not an interruption
    else this.barge(`${this.person.he} spoke over you`);
    this.overVoice = false; // it is him
    return true;
  }

  // its last words coming back through the microphone, recognised only after it fell silent
  ownEcho(text) { const w = tokens(text); return Boolean(this.overVoice && this.lastSaid && w.length && ` ${this.lastSaid.slice(-12).join(" ")} `.includes(` ${w.join(" ")} `)); }

  // no page can hear: what is being said waits, and nothing new is begun, until one is back
  leave() {
    if (this.away) return;
    const r = this.reply; this.away = true;
    if (r?.audible) this.barge("the page closed");
    else if (r?.committed) r.held = r.sentences.map((text) => ({ type: "say", utt: r.utt, turn: r.turn, lane: r.lane, text }));
  }
  back() { this.away = false; if (this.reply?.committed) this.commit(this.reply); }

  // the talker's process was replaced: his question goes to the new one, once, with the talk so far
  newMind() {
    this.recap = true; const r = this.reply;
    if (r?.userText && r.askedAt && !r.sentences.length && !r.again) { this.cancel(r); this.giveBack(r); this.begin({ userText: r.userText, spec: r.spec }).again = true; }
  }

  // a finished turn, spoken or typed
  take(text) {
    this.openTurn();
    const full = join2(this.carry, text), r = this.reply;
    this.carry = ""; this.live = ""; this.turnOpen = false; if (this.recalled) this.recalled.words = 0; this.wentFirst = false; this.spoken++;
    clearTimeout(this.recallTimer);
    this.send({ type: "user", turn: this.turn, text: full, final: true });
    this.lines.push({ who: this.person.name, text: full });
    this.log("user", { turn: this.turn, text: full });
    this.lastUser = full; this.endedAt = Date.now();
    if (r?.spec && same(r.userText, full)) return this.commit(r);
    if (r) this.drop(r);
    this.begin({ userText: full });
  }

  onText(text) {
    if (!text?.trim()) return;
    this.touch();
    if (this.audible()) this.barge(`${this.person.he} typed while you were speaking`);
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
      const said = tokens(this.heardOf(r, 700)).slice(-45);
      if (w.length >= 2 && w.filter((x) => said.includes(x)).length / w.length >= 0.8 && ` ${said.join(" ")} `.includes(` ${w.slice(0, 2).join(" ")} `)) return "echo";
      if (w.length === 1 && said.slice(-10).includes(w[0])) return final ? "echo" : "lone word"; // perhaps its own: a second word will tell
    }
    if (INTERRUPTS.has(w[0])) return "real";
    const asked = r?.audible && /\?["\u201d]?\s*$/.test(this.heardOf(r, 700)); // the being just asked: "yes" is an answer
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
  begin({ userText = "", note = "", lane = "talk", spec = false, deep = null }) {
    if (!userText) this.turn++; // the being speaks first: its own line in the transcript
    const r = { utt: ++this.uttSeq, turn: this.turn, lane, userText, note, deep, spec, committed: !spec, held: [], sentences: [], words: [], tags: [], audioMs: 0, played: 0, playedAt: 0, audible: false, cancelled: false };
    this.reply = r;
    if (!spec) this.setState("thinking");
    this.run(r).catch((e) => this.failed(r, e));
    return r;
  }

  async run(r) {
    const ask = await this.compose(r);
    if (r.cancelled) return;
    r.askedAt = Date.now();
    r.voice = this.mouth.utterance({
      onAudio: (pcm) => {
        if (r.cancelled) return;
        const head = Buffer.alloc(5); head[0] = 1; head.writeUInt32LE(r.utt, 1);
        r.audioMs += pcm.length / 48; r.voiceAt ??= Date.now();
        this.out(r, Buffer.concat([head, pcm]));
      },
      onWords: (words) => { if (!r.cancelled) { r.words.push(...words); this.out(r, { type: "words", utt: r.utt, words }); } },
      onDone: () => { if (!r.cancelled) { r.voiceDone = true; this.out(r, { type: "say-end", utt: r.utt }); this.watchEnd(r); } },
      onError: (e) => {
        if (r.cancelled || r.noVoice) return;
        r.noVoice = true; this.log("voice-failed", { error: e.message }); this.onVoiceFailed?.();
        this.send({ type: "error", error: `The voice service is not answering (${e.message}). ${this.being.speaker}'s words are shown as text.` });
        if (r.mindDone) this.wroteIt(r);
      },
    });
    r.mind = this.talker.ask(ask, {
      onSentence: (s) => {
        if (r.cancelled || /^\W*silence\W*$/i.test(s)) return;
        r.sentenceAt ??= Date.now(); r.sentences.push(s);
        this.out(r, { type: "say", utt: r.utt, turn: r.turn, lane: r.lane, text: s });
        r.voice.push(s);
      },
      onTag: (name, value) => { r.tags.push([name, value]); if (r.committed) this.obeyTags(r); },
      timeoutMs: 45000,
    });
    await r.mind.done;
    if (r.cancelled) return;
    r.mindDone = true;
    if (r.noVoice) this.wroteIt(r);
    else if (r.sentences.length) r.voice.finish();
    else { r.voice.cancel(); r.nothing = true; if (r.committed) this.nothingSaid(r); }
  }

  // everything the being needs to know with this turn, and nothing it would have to say
  async compose(r) {
    const notes = [];
    r.told = { recap: this.recap, unspoken: this.unspoken, cutNote: this.cutNote, deep: null };
    if (this.recap) { this.recap = false; notes.push(`[You lost your place for a moment; this is the conversation so far.\n${this.script()}]`); }
    if (Date.now() - this.stampAt > 10 * 60000) { this.stampAt = Date.now(); notes.push(`[It is now ${this.clock()}.]`); }
    const u = this.unspoken; this.unspoken = false;
    if (u?.wrote || (u?.turn && r.userText)) notes.push(`[${[u.wrote && "Your last reply was never spoken.", u.turn && r.userText && `${this.person.He} had only paused, and nothing was cut off. What follows is everything ${this.person.he} said.`].filter(Boolean).join(" ")}]`);
    if (this.cutNote) { notes.push(this.cutNote); this.cutNote = ""; }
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

  giveBack({ told }) {
    this.recap ||= told.recap; this.unspoken ||= told.unspoken; this.cutNote = join2(told.cutNote, this.cutNote);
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

  cancel(r) { if (r.told && !r.askedAt && !r.cancelled) this.giveBack(r); r.cancelled = true; clearTimeout(r.endTimer); r.mind?.cancel(); r.voice?.cancel(); if (this.reply === r) this.reply = null; }
  drop(r) { // a reply nobody heard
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

  barge(why) {
    const r = this.reply; if (!r) return;
    const heard = this.heardOf(r);
    this.cancel(r); this.duck(false);
    this.send({ type: "stop", reason: why });
    this.send({ type: "heard", turn: r.turn, text: heard, cut: true });
    this.lines.push({ who: this.being.speaker, text: heard, cut: true });
    this.log("cut", { why, heard, of: r.sentences.join(" ") });
    this.cutNote = join2(this.cutNote, heard ? `[${why[0].toUpperCase()}${why.slice(1)}. This much of your last reply was heard: ${quote(heard, 6000)} The rest was not said.]` : `[${why[0].toUpperCase()}${why.slice(1)} before any of your last reply was heard.]`);
    if (!heard && r.deep && !this.deep) { this.deep = r.deep; this.send({ type: "deep", state: "ready", question: r.deep.question, text: r.deep.text }); } // not a word of it was heard
    this.setState("listening");
  }

  playedNow(r) { return r.playedAt ? Math.min(r.audioMs, r.played + Date.now() - r.playedAt) : 0; }

  // what has actually left the speaker (aheadMs looks a little further, for spotting an echo)
  heardOf(r, aheadMs = 0) {
    const ms = this.playedNow(r) + aheadMs;
    if (r.words.length) return r.words.filter((w) => w.s + 60 < ms).map((w) => w.w).join(" ");
    const text = r.sentences.join(" ");
    return r.audioMs && ms ? text.slice(0, Math.ceil(text.length * Math.min(1, ms / r.audioMs))).replace(/\s+\S*$/, (tail) => (ms >= r.audioMs ? tail : "")) : "";
  }

  onPlayback({ utt, playedMs, done }) {
    const r = this.reply; if (!r || r.utt !== utt) return;
    r.played = Number(playedMs) || 0; r.playedAt = Date.now(); this.touch();
    if (done && r.voiceDone) this.finished(r);
  }

  watchEnd(r) { // if the page never reports the end, the clock does
    if (!r.committed || r.cancelled || this.away) return;
    clearTimeout(r.endTimer);
    r.endTimer = setTimeout(() => this.finished(r), r.audioMs - this.playedNow(r) + 2500);
  }

  finished(r) {
    if (r.cancelled || this.reply !== r) return;
    clearTimeout(r.endTimer); this.reply = null; this.duck(false);
    const text = r.sentences.join(" "); this.lastSaid = /\?["\u201d]?\s*$/.test(text) ? [] : tokens(text); // after a question, the next words are his answer
    this.send({ type: "heard", turn: r.turn, text, cut: false });
    this.lines.push({ who: this.being.speaker, text });
    this.log("reply", { turn: r.turn, lane: r.lane, text });
    this.touch(); this.setState("listening");
  }

  failed(r, e) {
    if (r.cancelled) return;
    this.log("reply-failed", { error: e.message });
    const heard = this.heardOf(r), d = r.deep || r.told?.deep;
    this.cancel(r); this.recap = true;
    if (heard) { this.lines.push({ who: this.being.speaker, text: heard, cut: true }); this.send({ type: "heard", turn: r.turn, text: heard, cut: true }); }
    if (d && !this.deep && !d.again) { d.again = true; d.tried = false; this.deep = d; this.send({ type: "deep", state: "ready", question: d.question, text: d.text }); }
    this.send({ type: "stop", reason: "error" });
    const spent = /\blimit\b/i.test(e.message);
    this.send({ type: "error", error: spent ? `${this.being.speaker} has to rest: the Claude plan has reached its limit (${e.message}).` : `${this.being.speaker} could not answer that one (${e.message}). Say it again, or carry on.` });
    this.touch(); this.setState("listening");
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

  script(n = 40) { return this.lines.slice(-n).map((l) => `${l.who}: ${l.text}${l.cut ? " [cut off here]" : ""}`).join("\n") || "(nothing yet)"; }

  // ---- the end, and the memory of it ----
  end(why = "he ended it") {
    this.ending ??= this.close(why).finally(() => { this.send({ type: "ended" }); });
    return this.ending;
  }

  async close(why) {
    clearInterval(this.timer); clearTimeout(this.recallTimer);
    if (this.turnOpen && this.live) { this.lines.push({ who: this.person.name, text: this.live }); this.log("user", { turn: this.turn, text: this.live, unfinished: true }); this.lastWords = this.live; this.spoken++; } // said just before the end, and still said
    if (this.audible()) this.barge("the conversation was ended while you were speaking");
    else if (this.reply) this.drop(this.reply);
    if (this.deep?.state === "ready") this.cutNote = join2(this.cutNote, this.deepNote("The talk ended before you could say it. If it matters, your memory can keep it as something still to tell."));
    this.deep?.run?.cancel(); this.closed = true;
    this.setState("idle"); this.log("end", { why, turns: this.spoken });
    const saved = await this.remember().catch(() => this.remember()).catch((e) => ({ ok: false, note: e.message }));
    this.send({ type: "saved", mode: this.offRecord ? "off" : this.brain.mode, ...saved });
    this.log("saved", saved);
  }

  async remember() {
    if (!this.spoken) return { ok: false, note: "nothing was said, so there is nothing to remember" };
    if (this.offRecord) return { ok: false, note: `off the record: not in ${this.being.speaker}'s memory, and no written log was kept` };
    if (this.brain.mode !== "live") return { ok: false, note: this.brain.mode === "recall" ? `a crew check: nothing was written to ${this.being.speaker}'s memory` : "there is no memory in this session" };
    const prefix = this.clock.span(this.startedAt, Date.now());
    const cuts = this.lines.filter((l) => l.cut).length;
    const { done } = this.talker.ask([
      `[This is the conversation as it was really heard. What you wrote that is not in it was never spoken.\n${this.script(Infinity)}]`, this.cutNote,
      this.lastWords && `[As the conversation closed, ${this.person.name} was saying: ${quote(this.lastWords)}]`,
      `[The conversation has ended. Write your episode of it for your own memory, the way you write episodes on Telegram: one compact paragraph of what actually happened and what mattered, plain text, starting exactly with "${prefix}"${cuts ? ` You were cut off ${cuts === 1 ? "once" : `${cuts} times`}; only what was heard was said.` : ""} This is written, not spoken, so it may be as long as an episode needs. Then one last line: IMPORTANCE: <1-10>]`,
    ].filter(Boolean).join("\n\n"), { onSentence() {}, onTag() {}, timeoutMs: 60000 });
    const text = await done, importance = Number(text.match(/IMPORTANCE:\s*(\d+)/i)?.[1] || 5);
    const content = text.replace(/\s*IMPORTANCE:[\s\S]*$/i, "").trim();
    if (content.length < 40) return { ok: false, note: "the episode came back empty" };
    return { ...(await this.brain.writeEpisode({ content, importance })), episode: content };
  }
}
