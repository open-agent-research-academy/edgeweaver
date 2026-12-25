// mouth.mjs - text to speech that starts fast and stops at once. The mind pushes sentences one by one while
// it is still writing; PCM16 mono 24 kHz comes back in pieces of 40 to 100 ms, with word times where the
// vendor has them.
//
//   const mouth = await createMouth({ env, engine, voice })   throws if the key is missing or refused
//   const u = mouth.utterance({ onAudio(pcm), onWords([{ w, s, e }]), onSentence({ ms }), onDone(), onError(err) })
//   u.push(sentence, { feel }); u.push(sentence); u.finish()  ends in exactly one onDone or onError
//   u.cancel()                                                nothing is called after it
//   await mouth.setVoice(id)                                  from the next utterance on; it may change the engine,
//                                                             so read mouth.engine and mouth.voice when needed
//   mouth.begin(); mouth.rest()                               a talk starts, a talk is over (for an engine billed by the minute)
//   clean(text)                                               the text as it will be said; onWords gives these words
//
// onSentence comes once for every sentence pushed, in order: it ends at this many ms of the utterance's sound, the
// pause after it included, so what is said next can follow there without a gap.
//
// feel is how the being means a sentence, in a few plain words of its own ("amused, a little quieter"). Each voice
// carries it out as well as it can, see deliver(); none of it is ever spoken.
//
// Deepgram, Cartesia and ElevenLabs speak over a WebSocket. Every utterance has a socket to itself, taken from a spare
// that is already open (Flux: every sentence): the first sound costs one round trip, and hanging up is a complete cancel (the only
// one ElevenLabs has). OpenAI is plain HTTP, one request per sentence, and has no word times.
import WebSocket from "ws";
import { readFeel } from "../web/feel.js";

const MS = 48;                                         // bytes in a millisecond of PCM16 mono 24 kHz
const MIN = 40 * MS, PIECE = 80 * MS, MAX = 100 * MS;  // vendors send 10 to 660 ms at a time; this goes out
const BLOCK = 10 * MS, HUSH = 164, LEAD = 40;          // 10 ms of sound under this level (-46 dB) is silence; ms kept from before a voice begins
const SOON = 600;                                      // a new piece is asked for when this many ms of sound are left to play

const sample = (v) => Math.max(-32768, Math.min(32767, Math.round(v)));
const letters = (s) => s.match(/[\p{L}\p{N}]/gu)?.length || 0;

// Stock voices only, never a clone; the first one of an engine is its default. The Cartesia and Flux ones were picked
// by measurement: pitch and resonance between that vendor's masculine and feminine voices, or near it. `gain` brings
// all to one level (they come up to 10 dB apart), so a change of voice is not a change of volume. `until` is the
// vendor's last day for a voice.
const VOICES = [
  { id: "cedar", name: "Cedar", engine: "openai", note: "the usual voice", usual: true, until: "2027-01-05" },
  { id: "flux-bruce-en", name: "Bruce", engine: "flux", note: "friendly and lively, in the middle", gain: 0.53 },
  { id: "flux-cole-en", name: "Cole", engine: "flux", note: "easy and quick, a little lower", gain: 0.53 },
  { id: "aura-2-harmonia-en", name: "Harmonia", engine: "deepgram", note: "calm and close, in the middle", gain: 1.39 },
  { id: "aura-2-cora-en", name: "Cora", engine: "deepgram", note: "smooth and caring, a little higher", gain: 1.19 },
  { id: "aura-2-odysseus-en", name: "Odysseus", engine: "deepgram", note: "calm and comfortable, a little lower", gain: 1.03 },
  { id: "8d7d11ff-d985-48a2-a737-1da0b6fedc8b", name: "Ronan", engine: "cartesia", note: "warm and easygoing, right in the middle", gain: 1.35 },
  { id: "9329fbdb-e285-4fba-95ec-592e15f14476", name: "Rory", engine: "cartesia", note: "calm and nurturing, low but light", gain: 0.9 },
  { id: "83ae58a1-7e97-4b94-b03f-e4cc0a10d8af", name: "Eden", engine: "cartesia", note: "clear and simple, listed as gender-neutral", gain: 0.5 },
  { id: "SAz9YHcvj6GT2YYXdXww", name: "River", engine: "elevenlabs", note: "relaxed and neutral, higher; gone after December 31", gain: 1.3, until: "2026-12-31" },
];

// What a feeling asks of a voice: how fast, how loud, how long the pauses, how lively, and for a voice that takes
// directions, which. The being's own words are not sent as directions: ElevenLabs was heard to say "this matters" aloud
// in front of a sentence that was meant so. These have each been tried and heard to be acted, never said.
const MOODS = { laugh: "laughing", sad: "sad", struck: "surprised", bright: "delighted", amused: "amused", angry: "annoyed", heavy: "serious", tender: "gentle", curious: "curious", shy: "hesitant", tired: "tired", musing: "thoughtful", firm: "firm", calm: "calm" };
const MANNERS = { whisper: "whispering", quiet: "quietly", loud: "loudly", slow: "slowly", quick: "quickly" };
function deliver(words) {
  const f = readFeel(words), of = (...senses) => Math.max(0, ...senses.map((s) => f[s] || 0));
  const up = of("laugh", "bright", "struck", "amused"), down = of("tender", "heavy", "sad", "quiet", "calm", "tired");
  const moods = Object.keys(MOODS).filter((k) => f[k] >= 0.5).sort((a, b) => f[b] - f[a]).slice(0, 2), manners = Object.keys(MANNERS).filter((k) => f[k] >= 0.5 && !(k === "quiet" && f.whisper));
  return {
    f, moods, manners, key: [...moods.map((k) => k + f[k]), ...manners, f.sigh ? "sigh" : ""].join(),
    speed: 1 - 0.12 * of("slow") - 0.05 * of("heavy", "sad", "tender", "tired") + 0.1 * of("quick") + 0.04 * of("bright", "laugh"),
    volume: 1 - 0.3 * of("quiet") - 0.15 * of("whisper") + 0.2 * of("loud"),
    pause: 1 + 0.6 * of("slow", "heavy", "sad", "musing") - 0.3 * of("quick", "laugh", "bright"),
    lively: up >= 0.5 && up > down ? 1 : down >= 0.5 && down > up ? -1 : 0,
  };
}
// `again`: the feeling holds, but nobody laughs or sighs at the start of every sentence
const direction = ({ f, moods, manners }, again) => {
  const say = [f.sigh && !again && "sighs", ...moods.map((k) => (f[k] < 0.75 ? "slightly " : "") + MOODS[again && k === "laugh" ? "amused" : k]), ...manners.map((k) => MANNERS[k])].filter(Boolean);
  return say.length ? `[${say.join(", ")}] ` : "";
};

// How long people leave after a sentence while they talk: next to nothing after "Oh no.", more after a question or a
// thought left open. Read aloud, every full stop gets the same long pause, and that is what gives reading away.
const pauseAfter = (text, how) => {
  const end = text.replace(/["'”’)]+$/, ""), ms = /(…|\.\.\.)$/.test(end) ? 420 : /\?$/.test(end) ? 280 : /[,;:]$/.test(end) ? 100 : text.split(/\s+/).length < 4 ? 160 : 230;
  return Math.round((ms * how.pause) / 10) * 10;
};

// Some vendors send no word times. A sentence's own letters say well enough where its words fall, and the sound that
// has really arrived keeps the guess honest: no word is announced before it, or past its end. Fitted on 30 sentences
// (a word starts within 0.1 s of its guess on average); `pace` is how fast this voice has turned out to be.
const guess = (text, pace) => { let at = LEAD; return text.split(/\s+/).map((w, i, all) => { const s = at, e = s + pace * (40 * letters(w) + 85 + (i === all.length - 1 ? 280 : 0)); at = e + (/[,;:…]$/.test(w) ? 330 * pace : 0); return { w, s, e }; }); };

const long = (text) => guess(text, 1).at(-1).e - LEAD;     // ms of voice a sentence takes at an ordinary pace

// Cartesia's list of feelings is closed: the nearest one to each of ours
const CARTESIA = { laugh: "happy", sad: "sad", struck: "surprised", bright: "excited", amused: "happy", angry: "frustrated", heavy: "contemplative", tender: "affectionate", curious: "curious", shy: "hesitant", tired: "tired", musing: "contemplative", firm: "determined", calm: "calm" };

// What an engine may say about itself besides how to talk to it:
//   apart      each sentence comes as a recording of its own, with silence at both ends and no word times
//   together   sentences sent in one piece are spoken as one thought
//   kinds      how lively a voice is belongs to its connection, so there is a spare one of each, and every sentence
//              goes to one that suits it: see sideBySide()
const ENGINES = {
  // Deepgram's voices made for talking. Each sentence is a turn of its own, so its end is known.
  flux: {
    name: "Deepgram", key: "DEEPGRAM_API_KEY", perVoice: true, apart: true, kinds: [0, -1, 1], kind: (how) => how.lively,
    url: (voice, kind) => `wss://api.deepgram.com/v2/speak?model=${voice}&encoding=linear16&sample_rate=24000&mip_opt_out=true&normalize_volume=false&expressivity=${kind}`, // not kept, not trained on
    headers: (key) => ({ Authorization: `Token ${key}` }),
    say(voice, [{ text, how }], memo) {
      const speed = Math.round(how.speed * 20) / 20, change = speed !== (memo.speed || 1); memo.speed = speed;
      return [...(change ? [{ type: "Configure", speed }] : []), { type: "Speak", text: text + " " }, { type: "Flush" }];
    },
    cancel: { type: "Interrupt" },
    sound: (pcm, to) => to.sound(pcm),
    read(m, to) {
      if (m.type === "SpeechMetadata") to.sentenceDone();
      else if (m.type === "Error") to.failed(`Deepgram: ${m.description || m.code}`);
    },
  },

  // Their older voices. They take no feeling, only the loudness and the pauses that are set here, and they swallow a
  // very short sentence now and then ("I know.").
  deepgram: {
    name: "Deepgram", key: "DEEPGRAM_API_KEY", perVoice: true, apart: true,
    url: (voice) => `wss://api.deepgram.com/v1/speak?model=${voice}&encoding=linear16&sample_rate=24000&mip_opt_out=true`,
    headers: (key) => ({ Authorization: `Token ${key}` }),
    say: (voice, [{ text }]) => [{ type: "Speak", text: text + " " }, { type: "Flush" }],
    cancel: { type: "Clear" },
    sound: (pcm, to) => to.sound(pcm),
    read(m, to) {
      if (m.type === "Flushed") to.sentenceDone();
      else if (m.type === "Error" || m.err_msg) to.failed(`Deepgram: ${m.description || m.err_msg || m.err_code}`);
    },
  },

  cartesia: {
    name: "Cartesia", key: "CARTESIA_API_KEY",
    url: "wss://api.cartesia.ai/tts/websocket?cartesia_version=2026-08-14",
    headers: (key) => ({ "X-API-Key": key }),
    // One context carries the delivery from sentence to sentence. Its inputs are joined as they are, hence
    // the space. Whole sentences come in, so the vendor must not hold them back to wait for more.
    // A feeling goes in front of the text it is for, because everything else must stay the same within a context.
    // UNPROVEN: the account has been out of credit since this was written (their docs of December 2026).
    say(voice, [{ text, how }], memo) {
      const mood = CARTESIA[how.moods[0]], felt = how.key && `${mood ? `<emotion value="${mood}"/>` : ""}<speed ratio="${how.speed.toFixed(2)}"/><volume ratio="${how.volume.toFixed(2)}"/>`;
      const tags = felt === (memo.felt || "") ? "" : (felt || '<emotion value="neutral"/><speed ratio="1"/><volume ratio="1"/>') + (how.moods.includes("laugh") ? "[laughter] " : ""); memo.felt = felt;
      return {
        model_id: "sonic-3.6", voice, language: "en", context_id: "u", transcript: tags + text + " ", continue: true,
        max_buffer_delay_ms: 0, add_timestamps: true,
        output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: 24000 },
      };
    },
    cancel: { context_id: "u", cancel: true },
    read(m, to) {
      if (m.type === "chunk") to.sound(Buffer.from(m.data, "base64"));
      else if (m.type === "timestamps") {
        const { words, start, end } = m.word_timestamps;
        to.words(words.map((w, i) => ({ w, s: start[i] * 1000, e: end[i] * 1000 })).filter(({ w }) => !/[<>=[\]]/.test(w)));
      } else if (m.type === "flush_done") to.sentenceDone();
      else if (m.type === "done") to.clockRestarts();  // a context idle for 6 s lapses; the next sentence starts a new one
      else if (m.type === "error") {
        const busy = m.status_code === 429 || m.status_code >= 500;     // worth one more try
        to[busy ? "lost" : "failed"](`Cartesia: ${m.message || m.title}`);
      }
    },
  },

  elevenlabs: {
    name: "ElevenLabs", key: "ELEVENLABS_API_KEY", together: true,
    url: "wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input?model_id=eleven_v4_turbo&output_format=pcm_24000&sync_alignment=true",
    headers: (key) => ({ "xi-api-key": key }),
    hello: (voice) => ({ voices: [voice], voice_settings: { stability: 0.3 } }), // 0.5 when nothing is said; lower lets the voice move more
    alive: { keep_alive: true },                       // it hangs up after 20 s without a message
    say(voice, piece, memo) {                          // every piece is a turn of its own, however many sentences are in it
      const text = piece.map(({ text, how }, i) => {
        const again = how.key === memo.felt; memo.felt = how.key;
        return (again && i ? "" : direction(how, again)) + text + " ";
      }).join("");
      (memo.left ||= []).push(...piece.map((s) => letters(s.text))); (memo.pieces ||= []).push(piece.length);
      return { inputs: [{ text, voice_id: voice }], flush: true };
    },
    read(m, to, memo) {
      if (m.error) return to.failed(`ElevenLabs: ${m.message}`);
      if (m.audio) to.sound(Buffer.from(m.audio, "base64"));
      if (m.alignment?.chars.length) {
        // Letters, not words, and each message counts from where the previous one stopped, not from its own sound.
        const { chars, char_start_times_ms: at, char_durations_ms: long } = m.alignment, ready = [];
        const clock = memo.clock || 0, next = () => { if (memo.word) ready.push(memo.word); memo.word = null; };
        chars.forEach((c, i) => {
          const s = clock + at[i], letter = letters(c);
          if ((letter || c === "[") && !memo.acting && memo.left[0] <= 0 && memo.pieces[0] > 1) { // all of a sentence is said: it ends where this begins
            next(); to.words(ready.splice(0)); memo.left.shift(); memo.pieces[0]--; to.sentenceDone(s);
          }
          if (c === "[") memo.acting = true;           // a direction, which is acted and is not a word
          if (memo.acting || /\s/.test(c)) { next(); if (c === "]") memo.acting = false; return; }
          memo.left[0] -= letter;
          memo.word ||= { w: "", s };
          memo.word.w += c; memo.word.e = s + long[i];
        });
        memo.clock = clock + at.at(-1) + long.at(-1);
        to.words(ready);
      }
      if (m.is_final_audio_for_turn) {
        if (memo.word) to.words([memo.word]);
        memo.word = null; memo.clock = 0; memo.acting = false;
        for (let n = memo.pieces.shift(); n > 0; n--) { memo.left.shift(); to.sentenceDone(); }
        to.clockRestarts();
      }
    },
  },

  openai: { name: "OpenAI", key: "OPENAI_API_KEY", apart: true },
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

// One utterance: what was sent, what has come back, and how it ends. `take` gives it a way to the vendor.
function speak({ take, engine, gain, pace }, on, onOver) {
  const waiting = [];                                  // sentences not sent yet
  const open = [];                                     // sentences sent whose sound is not all here yet
  const words = [];                                    // word times whose sound is not here yet
  let line = null, tail = Buffer.alloc(0), total = 0, since = 0, base = 0, lastEnd = 0, startedAt = 0;
  let finished = false, over = false, retried = false, timer = null, later = null;
  const now = () => total / MS;

  const end = (call, arg) => {
    if (over) return;
    over = true; clearTimeout(timer); clearTimeout(later); line?.hangUp(); onOver();
    if (call) on[call]?.(arg);
  };
  const watch = () => {
    clearTimeout(timer); timer = null;
    if (open.length && !over) timer = setTimeout(() => to.lost("The voice service went silent."), line.patience);
  };
  const emit = (n) => {
    const piece = tail.subarray(0, n); tail = tail.subarray(n);
    if (!n || over) return;
    startedAt ||= Date.now();
    const loud = gain * (engine.apart ? open[0].how.volume : 1); // the others are told, and do it themselves
    if (loud !== 1) for (let i = 0; i < n; i += 2) piece.writeInt16LE(sample(piece.readInt16LE(i) * loud), i);
    on.onAudio?.(piece);
  };
  const keep = (pcm) => {
    total += pcm.length; since += pcm.length;
    tail = tail.length ? Buffer.concat([tail, pcm]) : pcm;
    while (tail.length >= MAX) emit(PIECE);
    if (tail.length >= MIN) emit(tail.length & ~1);
    announce(false);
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

  // The silence at both ends of a sentence that was recorded on its own (0.3 s and more in front, up to 1 s behind) is
  // taken off, and what is left between two sentences is the pause this one asks for. Quiet inside a sentence stays,
  // up to a quarter of a second more than that: it is held back while it may still turn out to be the end.
  let part = Buffer.alloc(0), early = [], held = [], loudly = 0, still = 0, voice = null;
  const shape = (pcm) => {
    const kept = []; part = part.length ? Buffer.concat([part, pcm]) : pcm;
    while (part.length >= BLOCK) {
      const block = part.subarray(0, BLOCK); part = part.subarray(BLOCK);
      let sum = 0; for (let i = 0; i < BLOCK; i += 2) sum += block.readInt16LE(i) ** 2;
      const voiced = sum > (HUSH * HUSH * BLOCK) / 2;
      if (voice) {
        still = voiced ? 0 : still + 10;
        if (voiced) { voice.to = now() + kept.length * 10; kept.push(...held.splice(0).slice(-25), block); }
        else (still <= open[0].pause ? kept : held).push(block);
      } else {
        early.push(block); loudly = voiced ? loudly + 1 : 0;
        if (loudly < 3) { if (early.length > 3 + LEAD / 10) early.shift(); continue; } // a single click is not a voice
        voice = { from: now(), to: now() }; still = 0; kept.push(...early.splice(0));
        for (const { w, s, e } of guess(open[0].text, pace.now)) words.push({ w, s: voice.from + s, e: voice.from + e });
      }
    }
    return Buffer.concat(kept);
  };
  const fresh = () => { part = Buffer.alloc(0); early = []; held = []; loudly = still = 0; voice = null; };
  const round = () => {                                // the sentence is all here: give it its pause, and learn how fast this voice is
    if (voice) {
      if (!still && part.length) keep(part);
      if (still < open[0].pause) keep(Buffer.alloc((open[0].pause - still) * MS));
      if (open[0].text.includes(" ")) pace.now = Math.max(0.6, Math.min(1.7, 0.7 * pace.now + (0.3 * (voice.to - voice.from - LEAD)) / long(open[0].text)));
    }
    fresh();
  };

  // Its words are all out and only silence is still to come. Losing a word would be worse than waiting, so this is only
  // ever said of a sentence with nothing inside it to pause at (a comma was once heard to take 0.85 s), when about as
  // much was said as there is to say and it has then been quiet for longer than anyone pauses between two words.
  const allOut = () => voice && still >= Math.max(450, open[0].pause) && !/[.?!…,:;]/.test(open[0].text.replace(/[\s.?!…"'”’)\]]+$/, "")) && voice.to - voice.from - LEAD > 0.8 * pace.now * long(open[0].text);

  const send = (sentences) => {
    if (!line) { line = take(); line.to = to; base = now(); }
    open.push(...sentences); line.say(sentences);
    if (!timer) watch();                               // sound restarts it, new sentences must not: a dead line would go unnoticed
  };
  // When a sentence goes out. A voice that can take several together gets the first at once, and what is written while
  // that plays in one piece, as late as is safe: one thought sounds meant, sentence after sentence sounds read.
  const pump = () => {
    clearTimeout(later);
    while (waiting.length && !over) {
      if (engine.together && line && !finished) {
        const since = Date.now() - startedAt, left = startedAt ? now() - since : Infinity; // ms of sound still to play
        if (open.length ? left > 250 || since < 300 : left > SOON) { later = setTimeout(pump, open.length ? 100 : left - SOON); return; }
      }
      send(engine.together ? waiting.splice(0) : [waiting.shift()]);
    }
  };
  const ended = (ms, { silent = 0 } = {}) => { for (let i = 0; i <= silent && !over; i++) on.onSentence?.({ ms: Math.round(ms) }); };

  const to = {                                         // what a line reports back
    sound(pcm) {
      if (over || !open.length) return;
      retried = false;
      keep(engine.apart ? shape(pcm) : pcm); watch();
      if (allOut()) line?.enough?.();
    },
    words(list) {
      for (const { w, s, e } of list) words.push({ w, s: base + s, e: base + e });
      announce(false);
    },
    clockRestarts() { base = now(); },
    sentenceDone(at) {                                 // `at`: where on the vendor's clock, when more of the same sound follows
      if (over || !open.length) return;
      if (at === undefined) {
        if (engine.apart) round();
        emit(tail.length & ~1); announce(true);
        tail = tail.subarray(tail.length);             // half a sample left over would turn the next sentence to noise
      }
      const done = open.shift(); since = 0;
      ended(at === undefined ? now() : Math.min(base + at, now()), done);
      if (finished && !open.length && !waiting.length) end("onDone"); else { pump(); watch(); }
    },
    failed(why) { end("onError", new Error(why)); },
    lost(why) {
      if (over) return;
      line?.hangUp(); line = null; clearTimeout(timer); timer = null;
      if (!open.length) return;                        // dropped between sentences: the next push opens a new line
      if (since || retried) return end("onError", new Error(why));
      retried = true; const again = open.splice(0); fresh(); // not a sound of these yet, so say them again on a new line
      if (engine.together) send(again); else for (const s of again) send([s]);
    },
  };

  return {
    push(text, { feel = "" } = {}) {
      if (finished || over) return;
      const said = clean(text), last = waiting.at(-1) || open.at(-1);
      if (!said) return void (last ? (last.silent = (last.silent || 0) + 1) : setImmediate(() => ended(now()))); // nothing to say is over when the one before it is
      const how = deliver(feel);
      waiting.push({ text: said, feel, how, pause: pauseAfter(said, how) }); pump();
    },
    finish() {
      if (finished || over) return;
      finished = true;
      if (waiting.length) pump();
      else if (!open.length) setImmediate(() => end("onDone")); // never before finish() itself has returned
    },
    cancel() { end(); },
  };
}

// A WebSocket to one vendor. While it waits as a spare, `gone` hears of its loss; in use, `to` does.
function socketLine(engine, key, voice, kind) {
  const ws = new WebSocket(typeof engine.url === "function" ? engine.url(voice, kind) : engine.url, { headers: engine.headers(key), perMessageDeflate: false, handshakeTimeout: 5000 });
  const early = [], memo = {};
  let why = "", answered = true, beat = null;
  const send = (o) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); else early.push(o); };
  const line = {
    voice, kind, patience: 3000, to: null, gone: null,
    say: (sentences) => [engine.say(line.voice, sentences, memo)].flat().forEach(send),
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

// Flux makes sound hardly faster than it is spoken, with up to a second of silence behind every sentence. Asked for one
// after the other the sentences would come late, so each goes out at once on a socket of its own and waits its turn
// here. enough() is told when the first in line has nothing left but silence, so the next need not wait for that either.
function sideBySide(take, kind) {
  const lines = new Set(), queue = [];
  const all = { patience: 3000, to: null, enough() { if (queue[0]) queue[0].enough = true; }, hangUp() { all.to = null; for (const l of lines) l.hangUp(); } };
  const ask = (turn) => {
    const want = kind(turn.sentence.how), line = [...lines].find((l) => l.kind === want && !l.busy) || take(want);
    lines.add(line); line.busy = true;
    line.to = {
      sound(pcm) { if (!turn.enough) turn.early.push(pcm); if (queue[0] === turn) pass(); },
      sentenceDone() { line.busy = false; turn.over = true; pass(); },
      failed: (why) => all.to?.failed(why),
      lost(why) {
        lines.delete(line);
        if (!line.busy) return;                        // it had nothing more to say
        if (turn.heard || turn.again) return all.to?.lost(why);
        turn.again = true; turn.early = []; ask(turn); // nobody has heard a sound of it yet
      },
    };
    line.say([turn.sentence]);
  };
  const pass = () => {
    while (queue.length) {
      const turn = queue[0];
      while (turn.early.length && !turn.enough) { turn.heard = true; all.to?.sound(turn.early.shift()); }
      if (!turn.over && !turn.enough) return;
      queue.shift(); all.to?.sentenceDone();
    }
  };
  all.say = ([sentence]) => { const turn = { sentence, early: [] }; queue.push(turn); ask(turn); };
  return all;
}

// Keeps an open socket in hand, one of each kind the engine has, so an utterance never waits for a connection.
function socketSupply(engine, key) {
  const seats = (engine.kinds || [undefined]).map((kind) => socketSeat(engine, key, kind));
  return {
    warm: (v) => seats.map((s) => s.warm(v))[0],       // the first kind is the usual one: it alone is worth waiting for
    take: (v, kind) => seats[Math.max(0, engine.kinds?.indexOf(kind) ?? 0)].take(v),
    cool() { for (const s of seats) s.cool(); },
  };
}
function socketSeat(engine, key, kind) {
  let spare = null, voice = null, fails = 0, timer = null;
  const fits = (v) => spare && (!(engine.hello || engine.perVoice) || spare.voice === v);  // ElevenLabs and Deepgram tie a socket to one voice
  const warm = (v) => {
    voice = v; clearTimeout(timer);
    if (fits(v)) return spare.opened;
    spare?.hangUp();
    spare = socketLine(engine, key, v, kind);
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
      const line = fits(v) ? spare : socketLine(engine, key, v, kind);
      if (line === spare) spare = null;
      line.gone = null; line.voice = v;
      if (voice) warm(voice);
      return line;
    },
    cool() { voice = null; clearTimeout(timer); spare?.hangUp(); spare = null; },
  };
}

// UNPROVEN: written from OpenAI's docs of December 2026, never run against the real service (no key here yet).
// Those docs also say the speech endpoint shuts down on January 6, 2027.
function openaiLine(key, voice) {
  const halt = new AbortController();
  let turn = Promise.resolve();
  const line = {
    patience: 10_000, to: null,
    say([{ text, feel }]) {
      // asked for at once, read in order: the next sentence is on its way while this one is still arriving
      const asked = fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST", signal: halt.signal,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "gpt-4o-mini-tts", voice, input: text, response_format: "pcm",
          instructions: `Warm and close, someone talking with a friend and not reading aloud: the pitch moves, the pace changes.${feel ? ` How they mean this line: ${feel.replace(/[^\p{L}\p{N} ,.'-]/gu, " ").slice(0, 80)}.` : ""}`,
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
    return VOICES.filter((v) => env[ENGINES[v.engine].key] && !(v.until < today)).slice(0, 10).map(({ until, gain, ...v }) => v);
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

  // a way to each vendor: warm(voice) and cool() hold spare lines ready or let them go. An engine billed by the minute
  // would also have begin() and rest(), and be connected only in between
  const supplies = {}, paces = {}, live = new Set(); let talking = false;
  const supply = (e) => supplies[e] ||= e === "openai"
    ? { warm() {}, take: (v) => openaiLine(env.OPENAI_API_KEY, v), cool() {} }
    : socketSupply(ENGINES[e], env[ENGINES[e].key]);
  const use = (e, v) => {
    if (e !== engine) { if (talking) { supply(engine).rest?.(); supply(e).begin?.(); } supply(engine).cool(); }
    engine = e; voice = v; return supply(e).warm(v);
  };

  // a refused key or a dead network shows here, not in the first sentence
  try { await use(engine, voice); } catch (e) { supply(engine).cool(); throw e; }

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
      const from = supply(engine), as = voice, { gain = 1 } = VOICES.find((v) => v.id === as) || {}, { kind } = ENGINES[engine];
      const u = speak({ take: () => (kind ? sideBySide((k) => from.take(as, k), kind) : from.take(as)), engine: ENGINES[engine], gain, pace: (paces[as] ||= { now: 1 }) }, on, () => live.delete(u));
      live.add(u);
      return u;
    },
    begin() { talking = true; return supply(engine).begin?.(); },
    rest() { talking = false; return supply(engine).rest?.(); },
    close() {
      for (const u of live) u.cancel();
      for (const s of Object.values(supplies)) { s.rest?.(); s.cool(); }
    },
  };
}
