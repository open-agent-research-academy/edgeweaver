// ears.mjs - streaming speech to text with turn detection, for a person who may talk at any moment.
// Deepgram's conversational model (Flux, /v2/listen) hears the words and judges when a thought is done.
// This file adds patience around pauses, a connection that can drop without losing words, and a clean end.
//
// What the caller sees for every turn: start, interim..., any number of (eager, resumed), then exactly
// one end. eager is "probably done, start thinking" and is the fast one; end is "done, answer". If no
// resumed came between them the words are the same (punctuation may differ), so a reply begun at eager is
// still the right one. open and close each come once: a dropped connection is repaired silently. error is
// a sentence for a person to read; the ears keep trying after it unless close follows.
import WebSocket from "ws";

// Set by trying them on 58 sentences in three Windows voices, 34 with a one-second pause inside. Those voices are
// flatter than people are, so expect a person's clear ending to be recognised sooner than theirs.
export const MODEL = "flux-general-en-v1.5"; // pinned: the plain name still serves v1.0, weaker on names and short replies
export const EAGER_EOT_THRESHOLD = 0.3; // probably done: worth starting to think. 0.4 was slower and saved almost no false starts
export const EOT_THRESHOLD = 0.9; // surely done: ends at once. At 0.85 a one-second pause was still cut now and then
export const QUIET_EOT_THRESHOLD = 0.6; // done if the voice has also been gone for QUIET_MS. Unfinished thoughts mostly stay below this
export const QUIET_MS = 1200; // a one-second pause fits inside it, even in some noise. Longer is more patient and answers later
export const EOT_TIMEOUT_MS = 4000; // a thought left hanging ("and then, um") stays open this long, no longer
const HOLD_S = 5; // seconds of audio kept, so a new connection can hear again what the old one may have missed
const DEAD_MS = 3000; // no answer to a ping for this long: the connection is gone, whatever the socket says

const FORCE_END = JSON.stringify({ type: "ForceEndTurn" }), CLOSE = JSON.stringify({ type: "CloseStream" });
const REFUSED = { // answers that trying again cannot change
  400: "The speech recogniser rejected its settings: too many names to listen for, or a model it no longer has.",
  401: "The speech recogniser did not accept the key (DEEPGRAM_API_KEY).",
  402: "The speech recogniser's account has run out of credit.",
  403: `The speech recogniser's key may not use the model ${MODEL}.`,
};
const bare = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(); // the words alone

// Is there a voice in this frame? Judged against the quietest and the loudest of late, so it suits any microphone
// and any steady noise without a setting. Lower than this and a fan counts as a voice; higher and soft word ends do not.
function voiceGate() {
  let floor = Infinity, peak = 0;
  return (pcm) => {
    let sum = 0;
    for (let i = 0; i + 1 < pcm.length; i += 2) sum += Math.abs(pcm.readInt16LE(i));
    const level = 1 + (2 * sum) / pcm.length;
    floor = Math.min(level, floor * 1.02);
    peak = Math.max(level, peak * 0.995);
    return level > Math.max(2.5 * floor, 0.02 * peak);
  };
}

export function createEars({ apiKey, sampleRate = 16000, keyterms = [], on = {} }) {
  const url = "wss://api.deepgram.com/v2/listen?" + new URLSearchParams([
    ["model", MODEL], ["encoding", "linear16"], ["sample_rate", sampleRate],
    ["eager_eot_threshold", EAGER_EOT_THRESHOLD], ["eot_threshold", EOT_THRESHOLD], ["eot_timeout_ms", EOT_TIMEOUT_MS],
    ["mip_opt_out", "true"], // the audio is neither kept nor trained on
    ["redact_usage", "true"], // keyterms are people's names: keep them out of the account's usage records
    ...keyterms.slice(0, 100).map((term) => ["keyterm", term]),
  ]);
  // Positions are seconds of audio since the first write, whichever connection carried it.
  const tape = []; // the last HOLD_S seconds, as { at, pcm }
  let written = 0, heard = 0, base = 0; // audio so far; how far it has been understood; where this connection began
  let turn = null, endedAt = 0, caughtUp = 0; // the open turn; where the last one ended; where a new connection is level again
  let ws, live = false, opened = false, closing = false, tries = 0, retry, fed = 0;
  const voiced = voiceGate();
  let voicedAt = 0; // when the microphone last had a voice in it

  function put(pcm) {
    tape.push({ at: written, pcm });
    written += pcm.length / 2 / sampleRate;
    while (tape.length > 1 && written - tape[0].at > HOLD_S) tape.shift();
    if (voiced(pcm)) voicedAt = written;
    if (!live) return;
    ws.send(pcm);
    settle();
  }

  // The model alone cannot tell a flat ending from a pause, and its silence clock is loose. So quiet is measured
  // here, to the frame, and counts only while the model leans to done and has heard everything so far.
  function settle() {
    if (!turn || turn.eager === null || turn.forced || turn.sure < QUIET_EOT_THRESHOLD || written - heard > 0.6) return;
    // A sentence left hanging is written without a full stop, often with a dash: it gets longer, as does a room that is never quiet.
    const reads = /[.?!]$/.test(turn.text), quiet = written - voicedAt >= QUIET_MS / 1000;
    if ((reads && quiet) || written - turn.eagerAt >= (2 * QUIET_MS) / 1000) { turn.forced = true; ws.send(FORCE_END); }
  }

  function finish(text, confidence) {
    turn = null;
    endedAt = heard;
    on.end?.(text, confidence);
  }

  function hear({ event, transcript, words, audio_window_end, end_of_turn_confidence: sure }) {
    heard = base + audio_window_end;
    if (!transcript) { // a turn carried over from a dropped connection, and nothing followed: it was complete
      if (turn && heard > caughtUp + 1) finish(turn.text, turn.sure);
      return;
    }
    if (!turn) { turn = { kept: "", text: "", eager: null, last: { to: 0 } }; on.start?.(); }
    const text = turn.kept ? `${turn.kept} ${transcript}` : transcript, last = words.at(-1);
    turn.sure = sure;
    if (last) turn.last = { from: base + last.start, to: base + last.end, before: [turn.kept, ...words.slice(0, -1).map((w) => w.word)].join(" ").trim() };
    if (turn.eager !== null && bare(text) !== turn.eager) { turn.eager = null; turn.forced = false; on.resumed?.(); }
    if (event === "EndOfTurn") return finish(text, sure);
    if (text !== turn.text) on.interim?.(turn.text = text);
    if (event === "EagerEndOfTurn" && turn.eager === null) { turn.eager = bare(text); turn.eagerAt = heard; on.eager?.(text, sure); }
    settle();
  }

  // Where a new connection should start listening. A word that was still being said when the old one dropped
  // is heard again from its beginning; everything before it is kept as text.
  function rejoin() {
    if (!turn) return Math.max(endedAt, heard - 0.5); // a word may have begun and not been reported yet
    const { from, to, before } = turn.last, again = heard - to < 0.4 && from >= tape[0].at;
    turn.kept = again ? before : turn.text;
    turn.forced = false;
    return again ? from + 0.08 : heard; // its word times run about 80 ms early
  }

  function connect() {
    const born = Date.now();
    let seen = born, pulse, refused;
    ws = new WebSocket(url, { headers: { Authorization: `Token ${apiKey}` }, handshakeTimeout: 4000 });
    ws.on("open", () => {
      const from = rejoin(), missed = tape.filter((p) => p.at + p.pcm.length / 2 / sampleRate > from);
      base = missed[0]?.at ?? written;
      caughtUp = written;
      for (const p of missed) ws.send(p.pcm);
      live = true;
      pulse = setInterval(() => {
        if (Date.now() - seen > DEAD_MS) return ws.terminate();
        ws.ping(); // this endpoint has no KeepAlive message; pings hold it open through silence
        if (turn && Date.now() - fed > 900) put(Buffer.alloc(sampleRate * 2)); // its clock is audio: with no frames a turn would never end
      }, 1000);
      if (!opened) { opened = true; on.open?.(); }
    });
    ws.on("pong", () => { seen = Date.now(); });
    ws.on("message", (data) => {
      seen = Date.now();
      const message = JSON.parse(data);
      if (message.type === "TurnInfo") hear(message); // after an Error the server hangs up, and close repairs it
    });
    ws.on("error", (err) => { refused = REFUSED[/response: (\d+)/.exec(err.message)?.[1]]; });
    ws.on("close", () => {
      live = false;
      clearInterval(pulse);
      if (closing) return done();
      if (refused) { closing = true; on.error?.(new Error(refused)); return done(); }
      tries = Date.now() - born > 10000 ? 0 : tries + 1; // a healthy connection that drops is replaced at once
      retry = setTimeout(connect, tries && Math.min(4000, 125 * 2 ** tries) * (0.75 + Math.random() / 2));
      // last, because the caller may well hang up on hearing this
      if (tries === 4) on.error?.(new Error("The connection to the speech recogniser is down. Still trying; words said meanwhile may be lost."));
    });
  }

  function done() {
    if (turn) finish(turn.text, turn.sure);
    on.close?.();
  }

  connect();
  return {
    write(pcm) {
      if (closing || !pcm.length) return;
      fed = Date.now();
      put(pcm);
    },
    // Words still in flight arrive first, as a last end; then close is called.
    close() {
      if (closing) return;
      closing = true;
      clearTimeout(retry);
      if (ws.readyState === WebSocket.CLOSED) return done();
      if (!live) return ws.terminate();
      if (turn) ws.send(FORCE_END);
      ws.send(CLOSE);
      setTimeout(() => ws.terminate(), 1500).unref();
    },
  };
}
