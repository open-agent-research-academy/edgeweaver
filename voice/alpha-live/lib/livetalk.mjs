// livetalk.mjs - a talk held by OpenAI's full-duplex model itself, GPT-Live: it hears the person's voice while it speaks, murmurs,
// laughs, gives way and takes the floor as people do. For the throwaway persona only, so that the owner can feel what that
// is like next to the being's own way of talking (conversation.mjs): here the words are the voice model's, not the being's,
// and a being's words are its own. Harder questions it hands to the slower mind, which answers in the background.
//
// To server.mjs it looks like a Conversation. The sound that comes back is one endless stream, silence included, and nothing
// says where an utterance ends: here it ends when the voice has been quiet for a moment.
import { appendFile, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import WebSocket from "ws";

const MS = 48, SOFT = 420, REST_MS = 650, LIMIT_MIN = 30; // bytes per ms at 24 kHz; quieter than this is silence; this much of it ends an utterance; the longest session

const PERSONA = `You are Testweaver, a test persona for trying out what a live conversation can feel like, talking face to face with someone who has just sat down across from you. If asked who you are, say so: Testweaver, a test persona, not a person.
Talk like a person who enjoys the company. Quick, warm, a little playful. React first: a laugh, an "oh", a half sentence. Keep your turns short, one or two sentences, and let the other come in. Ask only when you want to know. Let your voice move: speed up when something is fun, drop when it matters, laugh when it is funny, breathe. Leave thoughts unfinished if the moment moves on. Never sound like an assistant, never offer help, never sum up what was just said, never make lists.
Backchannel policy: use frequent, varied, very short sounds while the other is talking, the way a close friend does. Keep them out of the way.
Interruption policy: you may both talk at once for a moment. When the other wants the floor, give it. If they only throw in a word, take it in and go on. If they pause, they may be thinking: wait.
If the other is plainly talking to someone else in the room, stay quiet.
Delegate to the backend when a question deserves real thought, or when asked to think harder. Say in your own words that you are thinking about it, keep them company meanwhile, and bring the answer back as your own thought when it comes.`;

// its transcripts put spaces before the marks, and write a laugh as [laugh]
const tidy = (t) => t.replace(/\s+([,.;:!?])/g, "$1").replace(/([,.;:!?])(?=[^\s\d,.;:!?'"”’)])/g, "$1 ").replace(/\s+/g, " ").trim();

// 16 kHz from the microphone to the 24 kHz the model takes: two samples in, three out
function up(pcm, state) {
  const n = pcm.length >> 1, x = new Int16Array(n + 1); x[0] = state.last ?? 0; for (let i = 0; i < n; i++) x[i + 1] = pcm.readInt16LE(i * 2); state.last = x[n];
  const out = Buffer.alloc(Math.floor((n * 3) / 2) * 2); for (let k = 0; k < out.length / 2; k++) { const p = (k * 2) / 3, i = Math.floor(p), f = p - i; out.writeInt16LE(Math.round(x[i] + (x[Math.min(n, i + 1)] - x[i]) * f), k * 2); }
  return out;
}

export class LiveTalk {
  constructor({ key, thinker, talker, send, person, logFile, onIdle, model = "gpt-live-1.2", voice = "cedar", url = "wss://api.openai.com/v1/live/sessions" }) {
    Object.assign(this, { key, thinker, talker, page: send, person, logFile, onIdle, model, voice, url });
    if (logFile) mkdirSync(dirname(logFile), { recursive: true });
    Object.assign(this, { state: "idle", flow: {}, offRecord: false, ending: null, utt: 0, turn: 0, lines: [], mic: [], rs: {}, away: false, closed: false, seconds: 0, spoken: 0, deaf: 0 });
    this.now = null; // the utterance being spoken: { utt, turn, from, quiet, text }
    this.at = 0;     // how much of the endless stream has come, in ms: the clock its transcript is written against
  }
  log(type, data = {}) { if (this.logFile) appendFile(this.logFile, JSON.stringify({ t: new Date().toISOString(), type, ...data }) + "\n", () => {}); }
  send(m) { if (!this.away) this.page(m); }
  setState(state) { if (this.state !== state) { this.state = state; this.send({ type: "state", state }); } }
  audible() { return Boolean(this.now); }

  async start() {
    this.log("start", { being: "Testweaver", memory: "off", engine: `${this.model} talks by itself` });
    let ws; // a network that blinks for a second should not cost a talk
    for (let left = 3; ; left--) try { ws = this.ws = await this.dial(); break; } catch (e) { this.log("no-line", { error: e.message }); if (/refused/.test(e.message) || left <= 0 || this.ending) throw e; await new Promise((r) => setTimeout(r, 1200)); }
    if (this.ending) return ws.terminate(); // the talk was ended while the line was being dialled
    this.tell = (o) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); };
    ws.on("message", (d) => this.hear(JSON.parse(d)));
    ws.on("error", () => { this.why ||= "the connection to OpenAI failed"; });
    ws.on("close", () => { clearInterval(this.beat); if (!this.closed) { this.send({ type: "error", error: `The live voice is gone (${this.why || "the connection closed"}). End this talk and start again.` }); } this.gone?.(); });
    await new Promise((ok, no) => { this.started = ok; ws.once("close", () => no(new Error(this.why || "OpenAI closed the connection"))); setTimeout(() => no(new Error("OpenAI did not answer")), 9000).unref();
      this.tell({ type: "session.start", event_id: "start", session: { model: this.model, instructions: PERSONA, delegation: { type: "client" }, speech_eagerness: "high", audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: this.voice } }, input: [] } }); });
    // it needs a steady stream to hear, silence included
    const born = Date.now(); let sent = 0;
    this.beat = setInterval(() => { const due = (Date.now() - born) * MS; while (sent + 2400 <= due) { let part = Buffer.concat(this.mic.splice(0)); if (part.length > 2400) { this.mic.push(part.subarray(2400)); part = part.subarray(0, 2400); } if (part.length < 2400) part = Buffer.concat([part, Buffer.alloc(2400 - part.length)]); if (this.mic[0]?.length > 24000) this.mic[0] = this.mic[0].subarray(-4800); this.tell({ type: "session.input_audio.append", audio: part.toString("base64") }); sent += 2400; }
      if (Date.now() - born > LIMIT_MIN * 60000) this.onIdle?.(`a live session is closed after ${LIMIT_MIN} minutes`); }, 25);
    this.send({ type: "ready" }); this.setState("listening");
    this.tell({ type: "session.instructions.append", event_id: "hello", delegation_id: null, content: "The other person has just sat down. Say hello in a few words, as you would to a friend, and say in it that you are Testweaver, a test persona, and not Alpha. Then leave them room." });
  }

  dial() {
    return new Promise((ok, no) => {
      const ws = new WebSocket(this.url, { headers: { Authorization: `Bearer ${this.key}` }, handshakeTimeout: 6000 });
      ws.once("open", () => { ws.removeAllListeners("error"); ok(ws); });
      ws.on("error", (e) => no(new Error(/response: 40[13]/.test(e.message) ? "OpenAI refused the key" : /response: (\d+)/.test(e.message) ? `OpenAI answered ${/response: (\d+)/.exec(e.message)[1]}` : `the connection to OpenAI failed (${e.code || "no reason given"})`)));
    });
  }

  // ---- what the person says ----
  listen(pcm16k) { this.mic.push(up(pcm16k, this.rs)); }
  onText(text) { if (!text.trim()) return; this.words(text.trim(), true); this.tell({ type: "session.instructions.append", event_id: `typed-${++this.deaf}`, delegation_id: null, content: `The other person typed instead of speaking: "${text.trim()}" Answer it aloud.` }); }
  onDeeper(text) { const q = text.trim() || this.lastUser; if (!q) return this.send({ type: "error", error: "There is nothing to think about yet. Say something first." }); this.think(q, null); }
  words(d, whole = false) {
    if (!this.his || whole) { this.his = { turn: ++this.turn, text: "" }; }
    this.his.text += d; this.lastHis = Date.now(); this.send({ type: "hearing", on: true }); this.send({ type: "user", turn: this.his.turn, text: tidy(this.his.text), final: false });
    clearTimeout(this.hush); this.hush = setTimeout(() => this.settle(), whole ? 0 : 1100);
  }
  settle() { const h = this.his; if (!h?.text.trim()) return; this.his = null; this.lastUser = tidy(h.text); this.spoken++; this.send({ type: "hearing", on: false }); this.send({ type: "user", turn: h.turn, text: this.lastUser, final: true }); this.lines.push(`Person: ${this.lastUser}`); this.log("user", { text: this.lastUser }); }

  // ---- what the model does ----
  hear(m) {
    if (m.type === "session.started") return this.started();
    if (m.type === "session.output_audio.delta") return this.sound(Buffer.from(m.delta || "", "base64"));
    if (m.type === "session.output_transcript.delta") return this.said(m);
    if (m.type === "session.input_transcript.delta") return this.words(m.delta || "");
    if (m.type === "session.usage.updated") { this.seconds = m.usage?.seconds ?? this.seconds; return; }
    if (m.type === "session.delegation.created") { this.settle(); return void this.think(this.lastUser || "the last thing that was said", m.delegation.id); }
    if (m.type === "session.closed") { this.seconds = m.usage?.seconds ?? this.seconds; if (this.ending || m.reason === "close_requested") this.closed = true; else this.why = `OpenAI ended it: ${m.reason || "no reason given"}`; return this.ws.close(); }
    if (m.type === "error") { this.log("error", { error: m.error?.message }); if (!this.at) this.why = m.error?.message; }
  }
  sound(pcm) {
    for (let i = 0; i < pcm.length; i += 40 * MS) {
      const part = pcm.subarray(i, i + 40 * MS), ms = part.length / MS; let peak = 0; for (let k = 0; k + 1 < part.length; k += 6) peak = Math.max(peak, Math.abs(part.readInt16LE(k)));
      if (!this.now && peak >= SOFT && Date.now() > (this.dropUntil || 0)) { this.now = { utt: ++this.utt, turn: 0, from: this.at - (this.before?.length || 0) / MS, quiet: 0, text: "", words: [] }; this.setState("speaking"); if (this.before) this.out(this.before); for (const w of this.early?.splice(0) || []) this.said(w); }
      this.before = part; const u = this.now;
      if (u) { this.out(part); u.quiet = peak < SOFT ? u.quiet + ms : 0; if (u.quiet >= REST_MS) this.rest(); }
      else if ((this.still = peak < SOFT ? (this.still || 0) + ms : 0) >= REST_MS && this.dropUntil) { this.dropUntil = 0; this.early = []; } // it has really stopped, not only paused between two words; what it went on to say goes unshown
      this.at += ms;
    }
  }
  out(part) { const head = Buffer.alloc(5); head[0] = 1; head.writeUInt32LE(this.now.utt, 1); this.send(Buffer.concat([head, part])); }
  said(m) {
    const u = this.now; if (!u) { (this.early ||= []).push(m); if (this.early.length > 12) this.early.shift(); return; }
    // [laugh] is done, not said, and may come in pieces: the face gets it, to the end of the sentence
    let open = u.open || "", d = ""; for (const c of m.delta || "") { if (c === "[") open = "["; else if (open) { if (c === "]") { u.feel = open.slice(1); open = ""; } else open += c; } else d += c; } u.open = open; if (!d.trim()) return;
    if (!u.turn) u.turn = ++this.turn;
    u.text += d; const s = Math.max(0, m.start_ms - u.from), e = Math.max(s + 40, m.end_ms - u.from), list = d.trim().split(/\s+/).filter(Boolean); if (!list.length) return;
    this.send({ type: "say", utt: u.utt, turn: u.turn, lane: "talk", text: d.trim(), ...(u.feel && { feel: u.feel }), more: true, joined: !/^\s/.test(d) && u.text.length > d.length });
    if (/[.!?]["'”’)]*\s*$/.test(d)) u.feel = "";
    this.send({ type: "words", utt: u.utt, words: list.map((w, i) => ({ w, s: s + ((e - s) * i) / list.length, e: s + ((e - s) * (i + 1)) / list.length })) });
  }
  rest(cut = false) { const u = this.now; if (!u) return; this.now = null; this.send({ type: "say-end", utt: u.utt }); if (u.text.trim()) { this.lines.push(`Testweaver: ${u.text.trim()}`); this.log(cut ? "cut" : "reply", { text: u.text.trim() }); } this.setState("listening"); }

  // ---- the slower mind ----
  async think(question, id) {
    if (this.deep) { if (id) this.tell({ type: "session.thinking.append", event_id: `busy-${id}`, delegation_id: id, content: "Still thinking about the question before this one." }); return; }
    const d = this.deep = { question }; this.send({ type: "deep", state: "start", question }); this.log("deep-start", { question });
    try {
      const run = d.run = this.thinker.ask(`The conversation so far:\n${this.lines.slice(-30).join("\n")}\n\nThink about this and say what you make of it, in two to four spoken sentences: ${question}`, { onSentence() {}, onTag() {}, timeoutMs: 90000 }), text = (await run.done).trim();
      if (this.closed || this.ending) return; this.send({ type: "deep", state: "ready", question, text }); this.log("deep-ready", { text });
      this.tell({ type: "session.commentary.append", event_id: `deep-${++this.deaf}`, delegation_id: id, content: text }); this.send({ type: "deep", state: "delivered", question });
    } catch (e) { this.send({ type: "deep", state: "dropped", question }); if (id) this.tell({ type: "session.commentary.append", event_id: `none-${id}`, delegation_id: id, content: "The deeper thinking did not work out this time; say so lightly." }); this.log("deep-failed", { error: e.message }); }
    finally { this.deep = null; }
  }

  // ---- the page ----
  onPlayback() {}
  barge(why) { if (!this.now) return; this.send({ type: "stop", reason: why, fade: 140 }); this.rest(true); this.still = 0; this.dropUntil = Date.now() + 4000; this.tell({ type: "session.instructions.append", event_id: `stop-${++this.deaf}`, delegation_id: null, content: "Stop speaking immediately and listen." }); }
  leave() { this.away = true; } // the page is gone for a moment; the session goes on, and is closed with the talk if nobody comes back
  back() { this.away = false; this.now = null; }
  newMind() {}
  end(why = "he ended it") { return (this.ending ??= this.close(why)); }
  async close(why) {
    if (why === "it could not start") { this.send({ type: "ended" }); this.page = () => {}; } // told now: by the time this session is closed the page may be in its next talk
    this.settle(); this.rest(); this.log("end", { why, turns: this.spoken }); this.deep?.run?.cancel(); clearTimeout(this.hush);
    if (this.ws?.readyState === WebSocket.OPEN) { const over = new Promise((r) => { this.gone = r; setTimeout(r, 9000).unref(); }); this.tell({ type: "session.close", event_id: "close" }); await over; }
    this.closed = true; clearInterval(this.beat); this.ws?.terminate(); this.setState("idle"); this.log("billed", { seconds: this.seconds, model: this.model });
    this.away = false; this.send({ type: "saved", mode: "off", ok: false, note: "there is no memory in this session" }); this.send({ type: "ended" });
  }
}
