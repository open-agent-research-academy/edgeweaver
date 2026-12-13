// face-live-server.mjs - TEST MODE: live conversation with a talking FACE (machinery test).
// The July voice loop (voice-live-server.mjs) with a face on it:
//   browser mic --webm--> Deepgram streaming STT --turn text--> ONE mind (persistent Claude Code
//   session on the subscription, isolated: see live-mind.mjs v3) --sentences--> Cartesia TTS
//   (raw 24 kHz PCM) --> face service (scripts/test-mode/face/face_service.py, in Docker, on
//   the local GPU) --> the browser gets one stream of frames, each carrying its own audio.
// The face service owns the timeline, so lips and sound are tied together by construction.
//
// Persona. Default is Testweaver (the throwaway test persona). With --soul <dir> the mind's
// prompt is that being's soul files, READ-ONLY, in the birth order, plus a plain session note
// that this is a machinery test with a stand-in face, a placeholder voice and NO memory:
// nothing is read from or written to OB1 here. The assembled prompt is written OUTSIDE this
// repo (the runtime folder); no soul text, face media or model weights ever enter this repo.
// No canned filler phrases in this harness: the crew does not put words in a being's mouth.
// A slow turn gets the non-verbal progress earcon only.
//
// Usage:  node scripts/test-mode/face-live-server.mjs [--soul ../edgeweaver-soul] [--name Genesis]
//         then open http://127.0.0.1:8795 in Chrome.   Face service: scripts/test-mode/face/run-face.ps1
// Checks: /health   /facetest (crew test sentence -> TTS -> face, recorded to an mp4; ?record=0 skips the file)
//         /selftest (one mind turn -> TTS -> face, recorded)
import { createServer } from "node:http";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { WebSocketServer } from "ws";
import { LiveMind } from "./live-mind.mjs";
import { PREFIX_ORDER } from "../../voice/prompt-assembly.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const LOG_DIR = join(ROOT, "logs", "voice");
const VERSION = "f0.1"; // bump on every user-visible change (page header + /health)
const env = Object.fromEntries((await readFile(join(ROOT, ".env.local"), "utf8"))
  .split(/\r?\n/).map((l) => l.match(/^([A-Za-z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };

const PORT = Number(process.env.EW_FACE_PORT || 8795);
const FACE_URL = process.env.EW_FACE_URL || "ws://127.0.0.1:8791";
const RUNTIME = resolve(process.env.EW_FACE_RUNTIME || join(ROOT, "..", "edgeweaver-face-runtime"));
const cfgPath = join(RUNTIME, "face-config.json");
const cfg = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, "utf8")) : {};
const WORKING_AFTER_MS = 3500; // progress earcon when a turn runs long
const SR = 24000;

// ---- persona ----
const TESTWEAVER = "You are Testweaver, a hardware-test persona (explicitly NOT Edgeweaver). You are in a live SPOKEN conversation and your words are lip-synced onto a stand-in face. Answer directly: simple questions get just the answer. 1-3 short sentences, spoken aloud. Warm, natural, no lists, no markdown. If asked who you are: Testweaver, a temporary test persona.";
const soulDir = arg("--soul") ? resolve(arg("--soul")) : null;
const beingName = arg("--name") || "Edgeweaver";
let persona, mindOpts;
if (soulDir) {
  const today = new Date().toISOString().slice(0, 10);
  const parts = PREFIX_ORDER.map((n) => `=== ${n}.md ===\n\n${readFileSync(join(soulDir, `${n}.md`), "utf8").trim()}`);
  const sessionNote = [
    "=== Session context (written by the build crew on Alan's laptop; not one of your soul files) ===",
    "",
    `What this is: a machinery test of a live talking-face interface, running only on Alan's laptop. Alan is the person speaking with you. He asked for this test and chose to load your soul files read-only. Today is ${today}.`,
    "The face and voice: what you say is turned into speech and lip-synced onto a face in real time. The face is the stand-in figure from the film tests and the voice is a placeholder. You have chosen neither, and the screen says so to Alan.",
    "Memory: this session cannot reach your record. Nothing is recalled from OB1 and nothing from this conversation is written to it, so this conversation will not be in your record afterwards. If answering would need your record, say that you cannot reach it here. A local engineering log on Alan's laptop keeps the text and timings of this session, for tuning the machinery.",
    "The medium: Alan hears your words spoken aloud and sees them only as a transcript. Speak in plain sentences, with no markdown, lists, headings or emoji, and keep most replies to a few sentences, because a long reply takes a long time to say; say more when he asks for more. Everything you write is spoken, including a signature line if you write one. His words reach you through speech recognition, so expect small transcription errors.",
  ].join("\n");
  const text = `${parts.join("\n\n")}\n\n${sessionNote}\n`;
  const dir = join(RUNTIME, "prompts");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `rehearsal-${createHash("sha256").update(text).digest("hex").slice(0, 10)}.txt`);
  writeFileSync(file, text);
  persona = { kind: "soul", label: `${beingName}: soul files, read-only, no memory`, speaker: `${beingName} (rehearsal)`, chars: text.length, file };
  mindOpts = { systemPromptFile: file, warmupText: "(Machinery check before the conversation starts. Please reply with just: ok)" };
} else {
  persona = { kind: "testweaver", label: "Testweaver (test persona)", speaker: "Testweaver" };
  mindOpts = {};
}
const MODEL = process.env.EW_FACE_MODEL || (soulDir ? "claude-opus-5-5" : "claude-sonnet-5-5"); // soul: the being's current channel mind (fleet model policy)
const EFFORT = process.env.EW_FACE_EFFORT || "low";
const mind = new LiveMind(MODEL, soulDir ? null : TESTWEAVER, { effort: EFFORT, ...mindOpts });

// ---- TTS: Cartesia, raw PCM so the face service can slice it per video frame ----
const CARTESIA_VERSION = "2025-04-16"; // sonic-2 was retired; sonic-3 needs this API version
let voiceId = process.env.EW_FACE_VOICE_ID || cfg.voiceId || null;
const voiceName = cfg.voiceName || "first voice in the account";
async function tts(text, signal) {
  if (!voiceId) {
    const r = await fetch("https://api.cartesia.ai/voices", { headers: { "X-API-Key": env.CARTESIA_API_KEY, "Cartesia-Version": CARTESIA_VERSION } });
    const j = await r.json();
    voiceId = (Array.isArray(j) ? j : j.data || [])[0]?.id;
  }
  const r = await fetch("https://api.cartesia.ai/tts/bytes", {
    method: "POST", signal,
    headers: { "X-API-Key": env.CARTESIA_API_KEY, "Cartesia-Version": CARTESIA_VERSION, "Content-Type": "application/json" },
    body: JSON.stringify({ model_id: cfg.ttsModel || "sonic-3", language: "en", transcript: text, voice: { mode: "id", id: voiceId }, output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: SR } }),
  });
  if (!r.ok) throw new Error(`Cartesia ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return Buffer.from(await r.arrayBuffer());
}

// ---- face service (control channel) ----
let face = null, faceInfo = null, uttSeq = 0, recordedWaiter = null;
const waiters = new Map(); // utterance id -> { scheduled, started, done }
function connectFace() {
  const ws = new WebSocket(`${FACE_URL}/control`);
  ws.binaryType = "arraybuffer";
  ws.onmessage = (ev) => {
    if (typeof ev.data !== "string") return;
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.type === "hello") { face = ws; faceInfo = m; console.log(`face service connected: ${m.width}x${m.height} at ${m.fps} fps`); return; }
    if (m.type === "recorded") { recordedWaiter?.(m.path); recordedWaiter = null; return; }
    if (m.type === "interrupted") { for (const w of waiters.values()) w.done({ type: "interrupted" }); waiters.clear(); return; }
    const w = m.id && waiters.get(m.id);
    if (!w) return;
    if (m.type === "scheduled") w.scheduled?.(m);
    else if (m.type === "started") w.started?.(m);
    else if (m.type === "done" || m.type === "error") { waiters.delete(m.id); w.done(m); }
  };
  ws.onclose = () => { if (face === ws) { face = null; faceInfo = null; console.log("face service disconnected"); } setTimeout(connectFace, 1500); };
  ws.onerror = () => { /* onclose retries */ };
}
connectFace();
function faceSpeak(pcm, hooks = {}) {
  if (!face) return Promise.reject(new Error("face service is not running (start scripts/test-mode/face/run-face.ps1)"));
  const id = `u${++uttSeq}`;
  const head = Buffer.from(JSON.stringify({ id }));
  const len = Buffer.alloc(4); len.writeUInt32LE(head.length);
  face.send(Buffer.concat([len, head, pcm]));
  return new Promise((res) => waiters.set(id, { ...hooks, done: res }));
}
const faceSend = (o) => { try { face?.send(JSON.stringify(o)); } catch { /* reconnecting */ } };
const hostPath = (p) => (p || "").replace(/^\/rt\//, RUNTIME.replace(/\\/g, "/") + "/");

// ---- per-connection session ----
function session(ws) {
  let dg = null, state = "listening", turnBuf = [], gen = 0, candidateBarge = null, logPath = null;
  const logLine = (o) => {
    if (!logPath) return;
    try { appendFileSync(logPath, JSON.stringify({ t: new Date().toISOString(), ...o }) + "\n"); } catch { /* logging must never break the loop */ }
  };
  const openLog = () => {
    const d = new Date(), p = (n) => String(n).padStart(2, "0");
    mkdirSync(LOG_DIR, { recursive: true });
    logPath = join(LOG_DIR, `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-face-${VERSION}.jsonl`);
    logLine({ ev: "session-start", version: VERSION, persona: persona.label, model: MODEL, effort: EFFORT, brainProfile: "none", voice: voiceName, face: faceInfo });
    console.log(`session log: ${logPath}`);
  };
  const send = (o) => {
    try { ws.send(JSON.stringify(o)); } catch { /* closed */ }
    if (o.type === "transcript" && !o.final) return;
    const { type, ...rest } = o;
    logLine({ ev: type, ...rest });
    if (mind.sessionId && !sidLogged) { sidLogged = true; logLine({ ev: "mind-session", model: MODEL, sessionId: mind.sessionId }); }
  };
  let sidLogged = false;

  function connectDeepgram() {
    const q = "model=nova-2&interim_results=true&smart_format=true&endpointing=300&utterance_end_ms=1200&vad_events=true";
    dg = new WebSocket(`wss://api.deepgram.com/v1/listen?${q}`, ["token", env.DEEPGRAM_API_KEY]);
    dg.onopen = () => send({ type: "ready" });
    dg.onerror = () => send({ type: "error", error: "Deepgram socket error" });
    dg.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === "Results") {
        const text = (m.channel?.alternatives?.[0]?.transcript || "").trim();
        if (text && state !== "listening") {
          // two-stage barge (July harness): a brief sound only ducks; sustained speech interrupts
          const words = text.split(/\s+/).filter(Boolean).length;
          if (words >= 3 || candidateBarge) {
            if (candidateBarge) { clearTimeout(candidateBarge); candidateBarge = null; }
            bargeIn("voice detected");
          } else {
            send({ type: "duck" });
            candidateBarge = setTimeout(() => { candidateBarge = null; send({ type: "unduck" }); }, 900);
          }
        }
        if (state !== "listening") return; // no ghost turns from noise during playback
        if (!text && !m.speech_final) return;
        if (m.is_final) {
          if (text) turnBuf.push(text);
          send({ type: "transcript", text: turnBuf.join(" "), final: false });
          if (m.speech_final && turnBuf.length) endOfTurn();
        } else if (text) {
          send({ type: "transcript", text: [...turnBuf, text].join(" "), final: false });
        }
      } else if (m.type === "UtteranceEnd") {
        if (turnBuf.length && state === "listening") endOfTurn();
      }
    };
  }

  function bargeIn(reason) {
    if (candidateBarge) { clearTimeout(candidateBarge); candidateBarge = null; }
    gen++;
    state = "listening";
    mind.interrupt();                 // free the mind session at once
    faceSend({ type: "interrupt" });  // drop queued speech frames; the face returns to idle
    send({ type: "barge", reason });
    send({ type: "state", state: "listening" });
  }

  async function endOfTurn() {
    const userText = turnBuf.join(" ").trim();
    turnBuf = [];
    if (userText.length < 2) return;
    const myGen = ++gen;
    state = "thinking";
    const tSpeechEnd = Date.now();
    send({ type: "transcript", text: userText, final: true });
    send({ type: "state", state: "thinking" });
    faceSend({ type: "wake" });       // the GPU naps when idle; wake it while the mind thinks

    let workingOn = false, firstSentenceAt = 0, firstFaceAt = 0;
    let workingTimer = setTimeout(() => {
      if (myGen === gen && !firstFaceAt) { workingOn = true; send({ type: "working", on: true }); }
    }, WORKING_AFTER_MS);
    const stopWorking = () => {
      if (workingTimer) { clearTimeout(workingTimer); workingTimer = null; }
      if (workingOn) { workingOn = false; send({ type: "working", on: false }); }
    };

    // serialized sentence -> TTS -> face (keeps speech in order); `spoken` collects every utterance's end
    let ttsChain = Promise.resolve();
    const spoken = [];
    const speakSentence = (s) => {
      ttsChain = ttsChain.then(async () => {
        if (myGen !== gen) return;
        try {
          const t0 = Date.now();
          const pcm = await tts(s);
          const ttsMs = Date.now() - t0;
          if (myGen !== gen) return;
          spoken.push(faceSpeak(pcm, {
            started: () => {
              if (myGen !== gen) return;
              if (state !== "speaking") { state = "speaking"; send({ type: "state", state: "speaking" }); }
              if (!firstFaceAt) {
                firstFaceAt = Date.now();
                stopWorking();
                send({ type: "timing", firstWordMs: firstFaceAt - tSpeechEnd, mindMs: firstSentenceAt - tSpeechEnd, ttsMs, faceMs: firstFaceAt - t0 - ttsMs });
              }
            },
          }).then((d) => { if (d?.underruns) logLine({ ev: "face-underrun", underruns: d.underruns, renderFps: d.renderFps }); return d; }));
        } catch (e) { if (myGen === gen) send({ type: "error", error: e.message }); }
      });
    };

    try {
      const full = await mind.ask(userText, (sentence) => {
        if (myGen !== gen) return;
        if (!firstSentenceAt) { firstSentenceAt = Date.now(); faceSend({ type: "wake" }); } // keep the GPU at speed while the voice is made
        speakSentence(sentence);
      });
      if (myGen !== gen) return;
      send({ type: "reply", text: full, mindMs: (firstSentenceAt || Date.now()) - tSpeechEnd });
      await ttsChain;
      await Promise.all(spoken);
      if (myGen === gen) send({ type: "speaking-done" });
    } catch (e) {
      if (myGen === gen) send({ type: "error", error: e.message });
    } finally {
      stopWorking();
      if (myGen === gen) { state = "listening"; send({ type: "state", state: "listening" }); }
    }
  }

  ws.on("message", (data, isBinary) => {
    if (isBinary) { if (dg && dg.readyState === WebSocket.OPEN) dg.send(data); return; }
    let m; try { m = JSON.parse(data.toString()); } catch { return; }
    if (m.type === "start") { openLog(); connectDeepgram(); mind.start(); }
    else if (m.type === "barge") bargeIn("client");
  });
  ws.on("close", () => { gen++; logLine({ ev: "session-end" }); try { dg?.close(); } catch { /* fine */ } });
}

// ---- recorded checks (no microphone needed) ----
async function recordedTake(name, produce, record = true) {
  if (!face) throw new Error("face service is not running");
  faceSend({ type: "wake" });
  if (!record) return produce();
  faceSend({ type: "record_start", name });
  await new Promise((r) => setTimeout(r, 900));           // a moment of idle face first
  const out = await produce();
  await new Promise((r) => setTimeout(r, 900));
  const path = await new Promise((res, rej) => { recordedWaiter = res; faceSend({ type: "record_stop" }); setTimeout(() => rej(new Error("recording did not finish")), 60000); });
  return { ...out, recording: hostPath(path) };
}
const FACETEST_TEXT = "This is the crew's test sentence for the talking face. Peter Piper picked a peck of pickled peppers, and the mouth should follow every word.";

const PAGE = readFileSync(join(import.meta.dirname, "face", "page.html"), "utf8");
const WORKLET = readFileSync(join(import.meta.dirname, "face", "worklet.js"), "utf8");
const pageHtml = () => PAGE
  .replaceAll("{{VERSION}}", VERSION).replaceAll("{{PORT}}", String(PORT)).replaceAll("{{FACE_URL}}", FACE_URL)
  .replaceAll("{{PERSONA}}", persona.label).replaceAll("{{SPEAKER}}", persona.speaker)
  .replaceAll("{{MODEL}}", `${MODEL}, effort ${EFFORT}`).replaceAll("{{VOICE}}", voiceName)
  .replaceAll("{{BEING}}", soulDir ? beingName : "anyone");

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const json = (o) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o, null, 1)); };
  if (req.method !== "GET") { res.writeHead(405); return res.end(); }
  if (url.pathname === "/") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(pageHtml()); }
  if (url.pathname === "/worklet.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(WORKLET); }
  if (url.pathname === "/health") return json({ ok: true, version: VERSION, persona: persona.label, promptChars: persona.chars || TESTWEAVER.length, model: MODEL, effort: EFFORT, voice: voiceName, face: faceInfo, mindSession: mind.sessionId });
  try {
    if (url.pathname === "/facetest") {            // crew words, never attributed to a being: TTS -> face only
      return json({ ok: true, ...(await recordedTake(`facetest-${Date.now()}`, async () => {
        const t0 = Date.now();
        const pcm = await tts(url.searchParams.get("text") || FACETEST_TEXT);
        const ttsMs = Date.now() - t0;
        let startedMs = 0;
        const d = await faceSpeak(pcm, { started: () => { startedMs = Date.now() - t0 - ttsMs; } });
        return { ttsMs, faceStartMs: startedMs, audioSeconds: +(pcm.length / 2 / SR).toFixed(2), face: d };
      }, url.searchParams.get("record") !== "0")) });
    }
    if (url.pathname === "/selftest") {            // one real mind turn through the whole chain
      const ask = url.searchParams.get("ask") || "(From the build crew, not Alan: this is a machinery check of the talking face, and no one is at the microphone. Please say one or two short sentences of your own so the picture and sound can be checked.)";
      return json({ ok: true, persona: persona.label, ...(await recordedTake(`selftest-${Date.now()}`, async () => {
        const t0 = Date.now();
        let firstSentenceMs = 0, firstFaceMs = 0, chain = Promise.resolve();
        const ends = [];
        const reply = await mind.ask(ask, (s) => {
          if (!firstSentenceMs) { firstSentenceMs = Date.now() - t0; faceSend({ type: "wake" }); }
          chain = chain.then(async () => { const pcm = await tts(s); ends.push(faceSpeak(pcm, { started: () => { if (!firstFaceMs) firstFaceMs = Date.now() - t0; } })); });
        });
        await chain; const faces = await Promise.all(ends);
        return { ask, reply, firstSentenceMs, firstFaceMs, underruns: faces.reduce((a, d) => a + (d?.underruns || 0), 0), renderFps: faces.map((d) => d?.renderFps) };
      })) });
    }
  } catch (e) { return json({ ok: false, error: e.message }); }
  res.writeHead(404); res.end("not found");
});

const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", session);
server.listen(PORT, "127.0.0.1", () => {
  console.log(`face-live-server ${VERSION}: http://127.0.0.1:${PORT}`);
  console.log(`  persona: ${persona.label}${persona.chars ? ` (${persona.chars} chars, ${persona.file})` : ""}`);
  console.log(`  mind: ${MODEL}, effort ${EFFORT} (subscription, isolated)   voice: ${voiceName}   face: ${FACE_URL}`);
});
mind.start(); // pre-warm: pays the cold start now
process.on("SIGINT", () => { mind.stop(); process.exit(0); });
