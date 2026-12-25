// mouth.mjs - text to speech that starts fast and stops at once. The mind pushes sentences one by one while
// it is still writing; PCM16 mono 24 kHz comes back in pieces of 40 to 100 ms, with word times where the
// vendor has them.
//
//   const mouth = await createMouth({ env, engine, voice })   throws if the key is missing or refused
//   const u = mouth.utterance({ onAudio(pcm), onWords([{ w, s, e }]), onDone(), onError(err) })
//   u.push(sentence); u.push(sentence); u.finish()            ends in exactly one onDone or onError
//   u.cancel()                                                nothing is called after it
//   await mouth.setVoice(id)                                  from the next utterance on; it may change the engine,
//                                                             so read mouth.engine and mouth.voice when needed
//   clean(text)                                               the text as it will be said; onWords gives these words
//
// Deepgram, Cartesia and ElevenLabs speak over a WebSocket. Every utterance has a socket to itself, taken from a spare
// that is already open: the first sound costs one round trip, and hanging up is a complete cancel (the only
// one ElevenLabs has). OpenAI is plain HTTP, one request per sentence, and has no word times.
import WebSocket from "ws";

const MS = 48;                                         // bytes in a millisecond of PCM16 mono 24 kHz
const MIN = 40 * MS, PIECE = 80 * MS, MAX = 100 * MS;  // vendors send 10 to 660 ms at a time; this goes out

const sample = (v) => Math.max(-32768, Math.min(32767, Math.round(v)));

// Stock voices only, never a clone; the first one of an engine is its default. The Cartesia ones were picked by
// measurement: pitch and resonance between that vendor's masculine and feminine voices, or near it. `gain` brings
// all to one level (they come up to 10 dB apart), so a change of voice is not a change of volume. `until` is the
// vendor's last day for a voice.
const VOICES = [
  { id: "cedar", name: "Cedar", engine: "openai", note: "the usual voice", usual: true, until: "2027-01-05" },
  { id: "aura-2-harmonia-en", name: "Harmonia", engine: "deepgram", note: "calm and close, in the middle", gain: 1.39 },
  { id: "aura-2-cora-en", name: "Cora", engine: "deepgram", note: "smooth and caring, a little higher", gain: 1.19 },
  { id: "aura-2-odysseus-en", name: "Odysseus", engine: "deepgram", note: "calm and comfortable, a little lower", gain: 1.03 },
  { id: "8d7d11ff-d985-48a2-a737-1da0b6fedc8b", name: "Ronan", engine: "cartesia", note: "warm and easygoing, right in the middle", gain: 1.35 },
  { id: "9329fbdb-e285-4fba-95ec-592e15f14476", name: "Rory", engine: "cartesia", note: "calm and nurturing, low but light", gain: 0.9 },
  { id: "83ae58a1-7e97-4b94-b03f-e4cc0a10d8af", name: "Eden", engine: "cartesia", note: "clear and simple, listed as gender-neutral", gain: 0.5 },
  { id: "SAz9YHcvj6GT2YYXdXww", name: "River", engine: "elevenlabs", note: "relaxed and neutral, higher; gone after December 31", gain: 1.3, until: "2026-12-31" },
];

// Deepgram sends no word times. A sentence's own letters say well enough where its words fall, and the sound that
// has really arrived keeps the guess honest: no word is announced before it, or past its end.
const guess = (text) => { let at = 90; return text.split(/\s+/).map((w) => { const s = at, e = s + 62 * w.replace(/[^\p{L}\p{N}]/gu, "").length + 40; at = e + (/[.!?…]$/.test(w) ? 380 : /[,;:]$/.test(w) ? 180 : 12); return { w, s, e }; }); };

const ENGINES = {
  deepgram: {
    name: "Deepgram", key: "DEEPGRAM_API_KEY", perVoice: true,
    url: (voice) => `wss://api.deepgram.com/v1/speak?model=${voice}&encoding=linear16&sample_rate=24000&mip_opt_out=true`, // not kept, not trained on
    headers: (key) => ({ Authorization: `Token ${key}` }),
    say: (voice, text, memo) => { (memo.queue ||= []).push(text); return [{ type: "Speak", text: text + " " }, { type: "Flush" }]; },
    cancel: { type: "Clear" },
    sound(pcm, to, memo) {
      if (!memo.going) { memo.going = true; to.clockRestarts(); to.words(guess(memo.queue[0] || "")); }
      to.sound(pcm);
    },
    read(m, to, memo) {
      if (m.type === "Flushed") { memo.queue.shift(); memo.going = false; to.sentenceDone(); }
      else if (m.type === "Error" || m.err_msg) to.failed(`Deepgram: ${m.description || m.err_msg || m.err_code}`);
    },
  },

  cartesia: {
    name: "Cartesia", key: "CARTESIA_API_KEY",
    url: "wss://api.cartesia.ai/tts/websocket?cartesia_version=2026-08-14",
    headers: (key) => ({ "X-API-Key": key }),
    // One context carries the delivery from sentence to sentence. Its inputs are joined as they are, hence
    // the space. Whole sentences come in, so the vendor must not hold them back to wait for more.
    say: (voice, text) => ({
      model_id: "sonic-3.6", voice, language: "en", context_id: "u", transcript: text + " ", continue: true,
      max_buffer_delay_ms: 0, add_timestamps: true,
      output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: 24000 },
    }),
    cancel: { context_id: "u", cancel: true },
    read(m, to) {
      if (m.type === "chunk") to.sound(Buffer.from(m.data, "base64"));
      else if (m.type === "timestamps") {
        const { words, start, end } = m.word_timestamps;
        to.words(words.map((w, i) => ({ w, s: start[i] * 1000, e: end[i] * 1000 })));
      } else if (m.type === "flush_done") to.sentenceDone();
      else if (m.type === "done") to.clockRestarts();  // a context idle for 6 s lapses; the next sentence starts a new one
      else if (m.type === "error") {
        const busy = m.status_code === 429 || m.status_code >= 500;     // worth one more try
        to[busy ? "lost" : "failed"](`Cartesia: ${m.message || m.title}`);
      }
    },
  },

  elevenlabs: {
    name: "ElevenLabs", key: "ELEVENLABS_API_KEY",
    url: "wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input?model_id=eleven_v4_turbo&output_format=pcm_24000&sync_alignment=true",
    headers: (key) => ({ "xi-api-key": key }),
    hello: (voice) => ({ voices: [voice] }),
    alive: { keep_alive: true },                       // it hangs up after 20 s without a message
    say: (voice, text) => ({ inputs: [{ text: text + " ", voice_id: voice }], flush: true }),
    read(m, to, memo) {
      if (m.error) return to.failed(`ElevenLabs: ${m.message}`);
      if (m.audio) to.sound(Buffer.from(m.audio, "base64"));
      if (m.alignment?.chars.length) {
        // Letters, not words, and each message counts from where the previous one stopped, not from its own sound.
        const { chars, char_start_times_ms: at, char_durations_ms: long } = m.alignment, ready = [];
        const clock = memo.clock || 0;
        chars.forEach((c, i) => {
          if (/\s/.test(c)) { if (memo.word) ready.push(memo.word); memo.word = null; return; }
          memo.word ||= { w: "", s: clock + at[i] };
          memo.word.w += c; memo.word.e = clock + at[i] + long[i];
        });
        memo.clock = clock + at.at(-1) + long.at(-1);
        to.words(ready);
      }
      if (m.is_final_audio_for_turn) {
        if (memo.word) to.words([memo.word]);
        memo.word = null; memo.clock = 0;
        to.sentenceDone(); to.clockRestarts();
      }
    },
  },

  openai: { name: "OpenAI", key: "OPENAI_API_KEY" },
};

// What is written is not always what is said: markdown and emoji have no sound, and a dash used as a pause is
// a comma. Anything in [square] or <angle> brackets goes, because the vendors act on it instead of saying it.
export function clean(text) {
  const t = String(text)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")                         // a link keeps its words
    .replace(/\[+[^\]]*\]+|<\/?[a-z][^>]*>/gi, " ")
    .replace(/^\s*(?:#{1,6}|>|[-*+•])\s+/gm, "").replace(/^\s*(?:```.*|[-*_]{3,}\s*)$/gm, "")
    .replace(/\*|`|~~/g, "").replace(/[_|]/g, " ")
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200D\u20E3\uFE0F]/gu, " ")
    .replace(/(^|\s)[:;=]-?[()DP](?=\s|$)/g, "$1")
    .replace(/([\p{L}\p{N}])[ \t]*\n+(?=\s*\S)/gu, "$1, ")             // a line break is a pause too
    .replace(/\s*(?:—|―|--+|\s[–-])\s*(["”'’)]*)\s*$/, "…$1")          // broken off, so let it trail
    .replace(/\s*(?:—|―|--+)\s*|(?<!\d)\s+[–-]\s+|\s+[–-]\s+(?!\d)/g, ", ")
    .replace(/\s+/g, " ").replace(/ (?=[,.;:!?…]+(?:[\s"”'’)]|$))/g, "")
    .replace(/([,.;:!?…]),+/g, "$1").replace(/,+(?=[.;:!?…])/g, "")
    .replace(/^[\s,;:]+/, "").trim();
  if (!/[\p{L}\p{N}]/u.test(t)) return "";
  return /[\p{L}\p{N}]$/u.test(t) ? t + "." : t;                       // an open end makes the voice trail off oddly
}

// One utterance: what was sent, what has come back, and how it ends. `takeLine` gives it a way to the vendor.
function speak(takeLine, gain, on, onOver) {
  const open = [];                                     // sentences sent whose sound is not all here yet
  const words = [];                                    // word times whose sound is not here yet
  let line = null, tail = Buffer.alloc(0), total = 0, since = 0, base = 0, lastEnd = 0;
  let finished = false, over = false, retried = false, timer = null;
  const now = () => total / MS;

  const end = (call, arg) => {
    if (over) return;
    over = true; clearTimeout(timer); line?.hangUp(); onOver();
    if (call) on[call]?.(arg);
  };
  const watch = () => {
    clearTimeout(timer); timer = null;
    if (open.length && !over) timer = setTimeout(() => to.lost("The voice service went silent."), line.patience);
  };
  const emit = (n) => {
    const piece = tail.subarray(0, n); tail = tail.subarray(n);
    if (!n || over) return;
    if (gain !== 1) for (let i = 0; i < n; i += 2) piece.writeInt16LE(sample(piece.readInt16LE(i) * gain), i);
    on.onAudio?.(piece);
  };
  // a word is announced once its sound is here, so no word time ever points past the audio
  const announce = (all) => {
    const ready = [];
    while (words.length && (all || words[0].e <= now())) {
      const { w, s, e } = words.shift();
      const from = Math.max(lastEnd, Math.round(Math.min(s, now())));
      lastEnd = Math.max(from, Math.round(Math.min(e, now())));
      ready.push({ w, s: from, e: lastEnd });
    }
    if (ready.length && !over) on.onWords?.(ready);
  };
  const send = (sentences) => {
    if (!line) { line = takeLine(); line.to = to; base = now(); }
    for (const s of sentences) line.say(s);
    if (!timer) watch();                               // sound restarts it, new sentences must not: a dead line would go unnoticed
  };

  const to = {                                         // what a line reports back
    sound(pcm) {
      if (over) return;
      total += pcm.length; since += pcm.length; retried = false;
      tail = tail.length ? Buffer.concat([tail, pcm]) : pcm;
      while (tail.length >= MAX) emit(PIECE);
      if (tail.length >= MIN) emit(tail.length & ~1);
      announce(false); watch();
    },
    words(list) {
      for (const { w, s, e } of list) words.push({ w, s: base + s, e: base + e });
      announce(false);
    },
    clockRestarts() { base = now(); },
    sentenceDone() {
      if (over) return;
      emit(tail.length & ~1); announce(true);
      tail = tail.subarray(tail.length);               // half a sample left over would turn the next sentence to noise
      open.shift(); since = 0;
      if (finished && !open.length) end("onDone"); else watch();
    },
    failed(why) { end("onError", new Error(why)); },
    lost(why) {
      if (over) return;
      line?.hangUp(); line = null; clearTimeout(timer); timer = null;
      if (!open.length) return;                        // dropped between sentences: the next push opens a new line
      if (since || retried) return end("onError", new Error(why));
      retried = true; send(open);                      // not a sound of these yet, so say them again on a new line
    },
  };

  return {
    push(text) {
      const sentence = clean(text);
      if (!sentence || finished || over) return;
      open.push(sentence); send([sentence]);
    },
    finish() {
      if (finished || over) return;
      finished = true;
      if (!open.length) setImmediate(() => end("onDone"));  // never before finish() itself has returned
    },
    cancel() { end(); },
  };
}

// A WebSocket to one vendor. While it waits as a spare, `gone` hears of its loss; in use, `to` does.
function socketLine(engine, key, voice) {
  const ws = new WebSocket(typeof engine.url === "function" ? engine.url(voice) : engine.url, { headers: engine.headers(key), perMessageDeflate: false, handshakeTimeout: 5000 });
  const early = [], memo = {};
  let why = "", answered = true, beat = null;
  const send = (o) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); else early.push(o); };
  const line = {
    voice, patience: 3000, to: null, gone: null,
    say: (text) => [engine.say(line.voice, text, memo)].flat().forEach(send),
    hangUp() {
      line.to = line.gone = null;
      if (engine.cancel) send(engine.cancel);
      ws.close(); setTimeout(() => ws.terminate(), 1000).unref();
    },
    opened: new Promise((yes, no) => {
      ws.once("open", () => setTimeout(yes, 50));      // ElevenLabs opens the door first and refuses a wrong key right after
      ws.once("close", () => no(new Error(`${engine.name}: ${why}`)));
    }),
  };
  line.opened.catch(() => {});                         // only createMouth waits for it
  ws.on("error", (e) => { why ||= /response: 402/.test(e.message) ? "the account is out of credit" : /response: 40[13]/.test(e.message) ? `it refused ${engine.key}` : e.message; });
  ws.prependListener("close", (code, reason) => {
    clearInterval(beat); why ||= String(reason) || `the connection closed (${code})`;
    line.gone?.(); line.to?.lost(`${engine.name}: ${why}`);
  });
  ws.on("open", () => {
    if (engine.hello) send(engine.hello(voice));
    early.splice(0).forEach(send);
    // after sleep or a change of network a socket can look open and be dead
    beat = setInterval(() => {
      if (!answered) return ws.terminate();
      answered = false; ws.ping(); if (engine.alive) send(engine.alive);
    }, 10_000);
  });
  ws.on("pong", () => { answered = true; });
  ws.on("message", (data, binary) => {
    if (binary) { if (line.to) engine.sound(data, line.to, memo); return; }
    const m = JSON.parse(data);
    if (line.to) engine.read(m, line.to, memo);
    else if (m.error) { why ||= m.message; ws.terminate(); }
  });
  return line;
}

// Keeps one open socket in hand, so an utterance never waits for a connection.
function socketSupply(engine, key) {
  let spare = null, voice = null, fails = 0, timer = null;
  const fits = (v) => spare && (!(engine.hello || engine.perVoice) || spare.voice === v);  // ElevenLabs and Deepgram tie a socket to one voice
  const warm = (v) => {
    voice = v; clearTimeout(timer);
    if (fits(v)) return spare.opened;
    spare?.hangUp();
    spare = socketLine(engine, key, v);
    const born = Date.now();
    spare.gone = () => {                               // an idle socket is closed after a while; one that never lasts is left alone longer
      spare = null; fails = Date.now() - born > 15_000 ? 0 : fails + 1;
      timer = setTimeout(() => warm(voice), Math.min(30_000, 250 * 2 ** fails));
    };
    return spare.opened;
  };
  return {
    warm,
    take(v) {
      const line = fits(v) ? spare : socketLine(engine, key, v);
      if (line === spare) spare = null;
      line.gone = null; line.voice = v;
      if (voice) warm(voice);
      return line;
    },
    rest() { voice = null; clearTimeout(timer); spare?.hangUp(); spare = null; },
  };
}

// UNPROVEN: written from OpenAI's docs of December 2026, never run against the real service (no key here yet).
// Those docs also say the speech endpoint shuts down on January 6, 2027.
function openaiLine(key, voice) {
  const halt = new AbortController();
  let turn = Promise.resolve();
  const line = {
    patience: 10_000, to: null,
    say(text) {
      // asked for at once, read in order: the next sentence is on its way while this one is still arriving
      const asked = fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST", signal: halt.signal,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "gpt-4o-mini-tts", voice, input: text, response_format: "pcm",
          instructions: "Warm, close and unhurried, in the middle of a quiet conversation.",
        }),
      });
      asked.catch(() => {});                           // handled below, when its turn comes
      turn = turn.then(async () => {
        const r = await asked;
        // a 401 from OpenAI quotes part of the key, so its text goes nowhere
        if (r.status === 401) return line.to?.failed("OpenAI: it refused OPENAI_API_KEY");
        if (!r.ok) return line.to?.failed(`OpenAI: ${(await r.json().catch(() => ({}))).error?.message || "HTTP " + r.status}`);
        for await (const part of r.body) line.to?.sound(Buffer.from(part));
        line.to?.sentenceDone();
      }).catch((e) => line.to?.lost(`OpenAI: ${e.message}`));
    },
    hangUp() { line.to = null; halt.abort(); },
  };
  return line;
}

export async function createMouth({ env, engine, voice }) {
  const voices = () => {
    const today = new Date().toISOString().slice(0, 10);
    return VOICES.filter((v) => env[ENGINES[v.engine].key] && !(v.until < today)).slice(0, 8).map(({ until, gain, ...v }) => v);
  };
  // A voice belongs to one engine, so a voice on offer decides the engine: one remembered from last time may be
  // another vendor's. A listed voice that is not on offer (no key, or past its day) gives way to the default.
  const chosen = voices().find((v) => v.id === voice);
  if (chosen) engine = chosen.engine;
  else if (VOICES.some((v) => v.id === voice)) voice = undefined;
  engine ||= "cartesia";
  if (!ENGINES[engine]) throw new Error(`There is no voice engine "${engine}". Use ${Object.keys(ENGINES).join(", ")}.`);
  if (!env[ENGINES[engine].key]) throw new Error(`The ${engine} voice needs ${ENGINES[engine].key} in .env.local, and it is not there.`);
  voice ||= VOICES.find((v) => v.engine === engine).id;

  const supplies = {}, live = new Set();
  const supply = (e) => supplies[e] ||= e === "openai"
    ? { warm() {}, take: (v) => openaiLine(env.OPENAI_API_KEY, v), rest() {} }
    : socketSupply(ENGINES[e], env[ENGINES[e].key]);
  const use = (e, v) => { if (e !== engine) supply(engine).rest(); engine = e; voice = v; return supply(e).warm(v); };

  // a refused key or a dead network shows here, not in the first sentence
  try { await use(engine, voice); } catch (e) { supply(engine).rest(); throw e; }

  return {
    get engine() { return engine; },
    get voice() { return voice; },
    voices,
    // holds at once; if the new vendor cannot be reached, the old voice comes back and this rejects
    async setVoice(id) {
      const next = voices().find((v) => v.id === id), before = [engine, voice];
      if (!next) throw new Error(`There is no voice "${id}" to change to.`);
      try { await use(next.engine, id); } catch (e) { if (voice === id) use(...before); throw e; }
    },
    utterance(on) {
      const from = supply(engine), as = voice, { gain = 1 } = VOICES.find((v) => v.id === as) || {};
      const u = speak(() => from.take(as), gain, on, () => live.delete(u));
      live.add(u);
      return u;
    },
    close() {
      for (const u of live) u.cancel();
      for (const s of Object.values(supplies)) s.rest();
    },
  };
}
