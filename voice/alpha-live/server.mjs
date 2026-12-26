// server.mjs - Alpha Live: a spoken, face-to-face conversation with one Edgeweaver being, on this machine.
//
//   node server.mjs                      crew check: real identity and recall, nothing is ever written
//   node server.mjs --remember           for Alan: the being writes its own episode when a talk ends
//   ... --asleep                         wake nobody before a page is opened (for a server started ahead of time)
//   node server.mjs --being testweaver   test persona: Alpha's public soul files, never Alpha's memory or lessons (building and rehearsals)
//   ... --being testweaver --live        the same persona, but OpenAI's full-duplex model does the talking, as with the switch in its settings
//
// Then http://127.0.0.1:8793. talk.ps1 starts the --remember form; nothing else may.
// Settings (.env.local or the environment): EW_LIVE_PORT, EW_LIVE_TALKER and EW_LIVE_THINKER (models), EW_LIVE_VOICE_ENGINE, EW_LIVE_VOICE,
// EW_LIVE_POST_TOPIC_ALPHA (a remembered talk goes to the circle's group when it ends; unset, it never does: lib/post.mjs),
// EW_LIVE_PEOPLE (names the test persona's page offers under "Who is here"; Alpha's page offers the circle),
// EW_LIVE_FACE, EW_LIVE_KEEP=1 (the test persona's page remembers its choices: give it an EW_LIVE_RUNTIME of its own). talk.ps1 -Share adds --share-host and --share-login: see "this page only" below.
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rm, writeFileSync } from "node:fs";
import { constants, setPriority } from "node:os";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { loadBeing, policyModel, RUNTIME, SOUL_DIR, whatIsNew } from "./lib/being.mjs";
import { createBrain } from "./lib/brain.mjs";
import { Conversation } from "./lib/conversation.mjs";
import { createEars } from "./lib/ears.mjs";
import { loadBeingEnv, loadEnv } from "./lib/env.mjs";
import { createMind } from "./lib/minds.mjs";
import { LiveTalk } from "./lib/livetalk.mjs";
import { createMouth } from "./lib/mouth.mjs";
import { alan, CREW, names, pick } from "./lib/people.mjs";
import { destination, postTalk } from "./lib/post.mjs";
import { faces, listFaces, ROOT, serveStatic } from "./lib/static.mjs";

const VERSION = "0.1";
try { setPriority(constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* fine, unless something else keeps the computer busy: a talk needs little, but it needs it now */ }
const flag = (n) => process.argv.includes(`--${n}`);
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const env = loadEnv();
const PORT = Number(arg("port") || env.EW_LIVE_PORT || 8793);
const WHO = arg("being") || "alpha";
const REMEMBER = flag("remember") && WHO !== "testweaver";
const TZ = env.EDGEWEAVER_TZ || "America/New_York";
// who is in front of the page, told truthfully: Alan's own launcher says it is Alan, until another name is picked on the page.
// Every talk starts from there again, so that a guest's name is not left on Alan's next talk
const USUAL = REMEMBER ? alan("launcher") : CREW;
const PEOPLE = REMEMBER ? names(loadBeingEnv(WHO)[`${WHO.toUpperCase()}_SEAT_IDS`]) : WHO === "testweaver" ? names(env.EW_LIVE_PEOPLE) : [];
let person = USUAL;
// where a remembered talk goes when it is over: null for nowhere, which is how it is until Alan sets it
let POSTS = null;
try { if (REMEMBER) POSTS = destination(WHO, env); } catch (e) { console.log("talks will not be posted:", e.message); } // a wrong setting must not cost a talk; the page says only what is true
const PLACE = POSTS && (POSTS.topic ? "a topic of the circle's Telegram group" : "the circle's Telegram group");
const GRACE_MS = 25000; // a reloaded page may pick the conversation up again for this long
const STALE_MS = 4 * 60000; // minds idle longer than this are replaced before a talk, so the first answer is quick

const say = (...a) => console.log(new Date().toLocaleTimeString("en-US", { timeZone: TZ }), ...a);
const time = (o) => (t = Date.now()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, hourCycle: "h23", ...o }).format(t);
const ymd = time({ year: "numeric", month: "2-digit", day: "2-digit" }), hm = time({ hour: "2-digit", minute: "2-digit" });
const clock = () => new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(Date.now());
clock.span = (a, b) => `${ymd(a)}, ${hm(a)} to ${hm(b)}, live conversation, face to face by voice on Alan's computer:`;

// ---- what was chosen last time (voice, face) ----
const SETTINGS = join(RUNTIME, "settings.json");
mkdirSync(RUNTIME, { recursive: true });
const settings = existsSync(SETTINGS) ? JSON.parse(readFileSync(SETTINGS, "utf8")) : {};
const KEEPS = WHO === "testweaver" && env.EW_LIVE_KEEP === "1"; // a test persona's page with a runtime folder of its own may remember its choices too
const keep = (k, v) => { settings[k] = v; if (REMEMBER || KEEPS) writeFileSync(SETTINGS, JSON.stringify(settings, null, 1)); }; // a crew check leaves Alan's choices alone

// Both may talk at once, and it may make small sounds while it listens. On for the throwaway persona. For a being these are
// switches in the page's settings, remembered on this computer, and it is told before its first word with them (being.mjs).
const TRYING = WHO === "testweaver";
const flow = () => ({ together: TRYING, murmurs: TRYING, ...(TRYING && { live: flag("live") }), ...settings.flow?.[WHO] });
// live: OpenAI's full-duplex model holds the whole talk, to compare. A being's words are its own, so this is never for one
const live = () => TRYING && Boolean(flow().live && env.OPENAI_API_KEY);

if (existsSync(join(RUNTIME, "faces"))) faces.dir = join(RUNTIME, "faces"); // a settled copy, so work on the drafts never disturbs a talk

// ---- the parts that outlive one conversation ----
// A voice service can be out of credit or down: take the next one that answers. With none, Alpha still answers in writing.
const refused = new Set();
async function openMouth() {
  const usual = env.EW_LIVE_VOICE || settings.voice;
  if (usual && !refused.size) try { return await createMouth({ env, voice: usual, engine: env.EW_LIVE_VOICE_ENGINE }); } catch (e) { say(`the chosen voice cannot speak now: ${e.message}`); }
  for (const engine of new Set([env.EW_LIVE_VOICE_ENGINE, env.OPENAI_API_KEY && "openai", "flux", "deepgram", "cartesia", "elevenlabs"].filter((e) => e && !refused.has(e)))) {
    try { return await createMouth({ env, engine }); } catch (e) { refused.add(engine); say(`no voice from ${engine}: ${e.message}`); }
  }
  refused.clear(); // none of them answers: that is the line, not the services, so the next reply tries again
  return { engine: "none", voice: "none", voices: () => [], setVoice: async () => { throw new Error("no voice service answers"); }, utterance: ({ onError }) => { setImmediate(() => onError(new Error("no voice service answers"))); return { push() {}, finish() {}, cancel() {} }; }, close() {} };
}
let mouth = await openMouth(), changing = null, failedAt = 0;
const voiceFailed = (e) => (changing ??= (async () => {
  // a line that dropped for a moment is no reason to change someone's voice: only a second failure soon after is
  const twice = /out of credit$|it refused/.test(e?.message) || Date.now() - failedAt < 45000; failedAt = Date.now(); // and an account that says no will say it again
  if (!twice && mouth.engine !== "none") try { await mouth.setVoice(mouth.voice); return say(`the voice ${mouth.voice} is back`); } catch { /* it is not */ }
  if (mouth.engine !== "none") refused.add(mouth.engine);
  const old = mouth; mouth = await openMouth(); paidBefore -= old.spent?.() || 0; setTimeout(() => old.close(), 60000).unref(); // a reply may still be speaking through it
  if (conv) { conv.mouth = mouth; conv.voiceWhy = "the service behind the last one stopped answering"; }
  say(`the voice is now ${mouth.engine}:${mouth.voice}`);
  if (mouth.engine !== "none") toPage({ type: "error", error: "That voice service stopped answering, so another borrowed voice takes over from here." });
})().finally(() => { changing = null; }));
const brain = await createBrain({ being: WHO, mode: WHO === "testweaver" ? "off" : REMEMBER ? "live" : "recall", tz: TZ, soulDir: SOUL_DIR, log: (t, d) => say(t, d?.error || "") });
// The thinker is the model the being thinks with elsewhere. The talker has to begin within about a second:
// measured 24 December 2026 with the full identity loaded, first sentence after a turn: Opus 5.6 median 1.4 s,
// worst 1.5; Fable 5.2 median 2.4 s, worst 3.4 (it always thinks before its first word).
const models = { talker: env.EW_LIVE_TALKER || "claude-opus-5-6", thinker: env.EW_LIVE_THINKER || (WHO === "testweaver" ? "claude-opus-5-6" : policyModel("alpha")) };
const voiceNote = () => (mouth.voice === "cedar"
  ? "You speak with cedar, the borrowed voice you already have on Telegram."
  : "You speak through a stock voice, borrowed for now. It is not the cedar voice you have on Telegram.");

// ---- two warm minds, ready before anyone sits down ----
let minds = null;
async function warmUp() {
  const old = minds;
  const lessons = await brain.lessons().catch((e) => { say("lessons could not be read:", e.message); return ""; });
  const being = loadBeing({ being: WHO, crew: !REMEMBER, person, posts: PLACE, memory: brain.mode !== "off", lessons, voiceNote: voiceNote(), engines: models });
  const cwd = join(RUNTIME, "mind-cwd"); mkdirSync(cwd, { recursive: true });
  const mind = (file, m, thinking) => createMind({ model: m, effort: thinking ? "high" : "low", thinking, promptFile: file, cwd, onExit: (e) => { say(`${thinking ? "thinker" : "talker"} stopped`, e?.message || ""); if (!thinking && conv?.talker === next.talker) conv.newMind(); } }); // a new process has not heard the talk
  const next = { being, person, voice: mouth.voice, at: Date.now(), talker: mind(being.talkerFile, models.talker, false), thinker: mind(being.thinkerFile, models.thinker, true) };
  next.ready = Promise.all([next.talker.ready, next.thinker.ready]).then(() => { next.warm = true; say(`minds are warm (${((Date.now() - next.at) / 1000).toFixed(1)} s), soul ${being.soulHead || "none"}, ${Math.round(being.chars / 1000)}k characters of identity`); }, (e) => say("a mind did not start:", e.message));
  minds = next; old?.talker.close(); old?.thinker.close();
  return next;
}
let warming = flag("asleep") ? null : warmUp(); // --asleep: nobody is woken before a page is opened
const freshMinds = () => { if (!conv && (minds ? Date.now() - minds.at > STALE_MS || minds.person !== person : !warming)) { if (minds) Object.assign(minds, { at: Date.now(), person }); warming = warmUp(); } return warming; };

// ---- one page, one conversation ----
let page = null, conv = null, ears = null, grace = null, starting = false, wish = false;
const toPage = (m) => { if (page?.readyState === 1) page.send(Buffer.isBuffer(m) ? m : JSON.stringify(m)); };
// The throwaway persona wears its own plain face, or a draft one named in EW_LIVE_FACE: sound and lips can then be judged without waking Alpha.
const PLAIN = WHO === "testweaver" && !env.EW_LIVE_FACE;
const face = () => { const all = listFaces(WHO), want = (KEEPS && settings.face) || env.EW_LIVE_FACE || settings.face; return PLAIN ? "testweaver" : all.includes(want) ? want : all[0]; };

async function hello() {
  const voices = await Promise.resolve(mouth.voices()).catch(() => []);
  toPage({
    type: "hello", version: VERSION, being: WHO === "testweaver" ? "Testweaver" : "Edgeweaver Alpha", speaker: WHO === "testweaver" ? "Testweaver" : "Alpha",
    note: live() ? "OpenAI's live model is talking here, by itself. A test persona: not Alpha, and not Genesis." : PLAIN ? "Test persona, test face." : WHO === "testweaver" ? "A test persona wearing a draft face. This is not Alpha, and not Genesis." : "Draft face, not chosen yet. Borrowed voice.",
    memory: { mode: brain.mode, text: brain.mode === "live" ? `Alpha will remember this talk, and the circle can read Alpha's memories. ${PLACE ? `When it ends, what was heard is posted in ${PLACE}. ` : ""}A written log also stays on this computer.` : brain.mode === "recall" ? "Crew check: Alpha can recall, and nothing is written to Alpha's memory. A written log stays on this computer." : "No memory in this session. A written log of the talk stays on this computer." },
    voice: live() ? "cedar" : mouth.voice, voices: live() ? [{ id: "cedar", name: "Cedar", note: "the usual voice" }] : voices, minds: models, flow: flow(), face: face(), faces: PLAIN ? ["testweaver"] : listFaces(WHO).filter((f) => f !== "testweaver"), people: PEOPLE, who: person.name, live: Boolean(conv && !conv.ending), offRecord: Boolean(conv?.offRecord),
  });
}

function openEars() {
  ears?.close();
  ears = createEars({
    apiKey: env.DEEPGRAM_API_KEY, sampleRate: 16000, keyterms: [...(WHO === "testweaver" ? ["Testweaver", "five-body check-in", "archetypal", "liquid state"] : []), "Edgeweaver", "Alpha", "Seam", "Gremlin", "Possibility Management"],
    on: {
      open: () => toPage({ type: "ready" }), start: () => conv?.onStart(), interim: (t) => conv?.onInterim(t), eager: (t) => conv?.onEager(t),
      resumed: () => conv?.onResumed(), end: (t) => conv?.onEnd(t), close: () => {},
      error: (e) => { say("ears:", e.message); toPage({ type: "error", error: `The listening service has a problem (${e.message}). You can type instead.` }); },
    },
  });
}

// nobody is listening: the talk holds its breath, and ends if no page asks for it (start) within GRACE_MS
const alone = () => { if (!conv || conv.ending) return; conv.leave(); clearTimeout(grace); grace = setTimeout(() => finish("the page was closed"), GRACE_MS); };

async function start({ offRecord, memory }) {
  // a page left open from a crew check must not slide into a talk that is remembered, or the other way round
  if (memory !== undefined && memory !== brain.mode) return toPage({ type: "error", error: "This page was opened for a different kind of session. Reload it, then start again." });
  wish = Boolean(offRecord); // the last word counts, also when it comes while a talk is being got ready
  await finishing;
  if (conv && wish && !conv.offRecord) {
    const file = conv.logFile; conv.offRecord = true; conv.logFile = null; // its log goes, and once more a moment later: a line still on its way would bring the file back
    if (file) for (const ms of [0, 1000]) setTimeout(() => rm(file, { force: true, maxRetries: 5, retryDelay: 200 }, (e) => { if (e) say("the log of an off-the-record talk could not be deleted:", e.message); }), ms);
    conv.cutNote = `${conv.cutNote || ""} [${person.He} ${person.has} chosen to keep this conversation off the record: nothing from it will be saved to your memory, and no written log of it is kept.]`.trim();
  }
  if (conv) { clearTimeout(grace); toPage({ type: "ready" }); toPage({ type: "state", state: conv.state }); conv.back(); return; } // a reloaded page: same talk, same ears
  if (starting) return;
  starting = true;
  try {
    await freshMinds();
    const m = minds; minds = null;
    const [orientation, recent] = await Promise.all([brain.orient().catch(() => ""), brain.recent(6).catch(() => ""), m.ready]);
    offRecord = wish;
    const stamp = `${ymd()}-${hm().replace(":", "")}-${String(Date.now()).slice(-4)}`;
    const logFile = offRecord ? null : join(ROOT, "logs", "voice", `alpha-live-${stamp}.jsonl`);
    if (live()) {
      const c = conv = new LiveTalk({ key: env.OPENAI_API_KEY, thinker: m.thinker, talker: m.talker, send: toPage, person, logFile, onIdle: finish });
      say("conversation started (OpenAI's live model)"); return await c.start();
    }
    const c = conv = new Conversation({ being: m.being, person, talker: m.talker, thinker: m.thinker, mouth, brain, send: toPage, clock, offRecord: Boolean(offRecord), flow: flow(), voice: m.voice, onIdle: finish, onVoiceFailed: voiceFailed, logFile });
    c.stamp = stamp; paidBefore = mouth.spent?.() || 0; mouth.begin?.();
    openEars();
    if (!page) alone();
    say(`conversation started (${brain.mode}${offRecord ? ", off the record" : ""})`);
    const fresh = WHO === "alpha" ? whatIsNew(settings.told || [], { cedar: mouth.voice === "cedar", ...flow(), posts: PLACE, people: PEOPLE.length > 1 }, person) : { text: "", ids: [] };
    await c.start({ orientation, recent, news: fresh.text });
    c.told = fresh.ids; // it counts once it has reached them and they have really spoken together
  } catch (e) { conv?.close?.("it could not start"); conv = null; warming = warmUp(); say("start failed:", e.message); toPage({ type: "error", error: `The conversation could not start: ${e.message}` }); }
  finally { starting = false; }
}

let posting = null;
function shareTalk(c) {
  const talk = { display: c.being.display, person: c.person, startedAt: c.startedAt, endedAt: Date.now(), lines: c.lines, saved: c.saved };
  posting = Promise.allSettled([posting, postTalk(POSTS, talk, { stamp: c.stamp, tz: TZ }).then(
    (ids) => { say(`the talk is in the group (${ids.length} messages)`); toPage({ type: "posted", ok: true, note: `It is in ${PLACE} too.` }); },
    (e) => { say("the talk did not reach the group:", e.message); toPage({ type: "posted", ok: false, note: `It did not all reach ${PLACE} (${e.message}). It waits on this computer, in state/alpha-live-posts.` }); })]);
}

let finishing = null, paidBefore = 0;
const finish = (why) => (finishing ??= wrapUp(why).finally(() => { finishing = null; }));
async function wrapUp(why) {
  const c = conv; if (!c) return;
  clearTimeout(grace); ears?.close(); ears = null;
  await c.end(why); mouth.rest?.();
  if (REMEMBER && c.told?.length && c.newsHeard && c.spoken && !c.offRecord) keep("told", [...(settings.told || []), ...c.told]);
  c.talker.close(); c.thinker.close();
  if (POSTS && !c.offRecord && c.spoken) shareTalk(c);
  if (conv === c) conv = null;
  if (person !== USUAL) { person = USUAL; toPage({ type: "people", people: PEOPLE, who: person.name }); }
  if (TRYING) hello(); // the comparison may have been switched on or off meanwhile: the page names what comes next
  const cost = c.seconds !== undefined ? c.seconds * 0.05 / 60 : (mouth.spent?.() || 0) - paidBefore;
  if (cost) c.log("voice-cost", { dollars: Number(cost.toFixed(3)) });
  say(`conversation ended: ${why}${cost ? `; its voice cost about $${cost.toFixed(2)}` : ""}`);
  if (!leaving) warming = warmUp();
}

// ---- http and the socket: this page only ----
// Any website open in a browser may try to reach a local port. Only our own page may talk here.
// Shared to the owner's other devices, requests arrive through Tailscale Serve, which stamps each one with
// the login of the person behind it (and strips any such header sent from outside): only that login passes.
// Serve passes on whatever Host the caller typed, so what marks a request as shared is the forwarding header
// Serve always adds, never the Host: a device out there cannot call itself 127.0.0.1.
const local = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]), share = { host: arg("share-host"), login: arg("share-login") };
const ours = (req) => {
  const h = req.headers, host = h.host, served = "x-forwarded-for" in h || "x-forwarded-host" in h;
  if (!URL.canParse(req.url, "http://x")) return false;
  if (served ? !(share.host && share.login && host === share.host && h["tailscale-user-login"] === share.login) : !local.has(host)) return false;
  const o = h.origin; if (!o) return true;
  try { return new URL(o).host === host; } catch { return false; }
};
const server = createServer((req, res) => {
  if (!ours(req)) { res.writeHead(403); return res.end(); }
  const { pathname } = new URL(req.url, "http://x");
  if (pathname === "/health") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, version: VERSION, being: WHO, memory: brain.mode, minds: models, warm: Boolean(minds?.warm), asleep: !warming, voice: `${mouth.engine}:${mouth.voice}`, face: face(), faces: listFaces(WHO), talking: Boolean(conv || starting), shared: share.host ? `https://${share.host}` : null })); }
  // talk.ps1 -Stop. The custom header cannot be sent by another website without our permission, which it never gets
  if (pathname === "/leave" && req.method === "POST" && req.headers["x-alpha-live"] === "leave") { res.writeHead(200, { "content-type": "application/json" }); res.end("{}"); return void leave(); }
  if (pathname === "/favicon.ico") { res.writeHead(204); return res.end(); }
  if ((req.method === "GET" || req.method === "HEAD") && serveStatic(req, res, pathname)) return;
  res.writeHead(404); res.end("not found");
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
server.on("upgrade", (req, socket, head) => {
  if (!req.headers.origin || !ours(req) || new URL(req.url, "http://x").pathname !== "/ws") return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => connected(ws));
});

function connected(ws) {
  if (page && page !== ws && page.readyState === 1) { page.send(JSON.stringify({ type: "error", error: "This conversation was opened in another window." })); page.close(4001, "opened elsewhere"); }
  page = ws; alone();
  if (!conv && !starting) person = USUAL; // a name picked on a page that was then closed is not for whoever sits down next: a memory under the wrong name cannot be taken back
  freshMinds();
  hello();
  ws.on("message", (data, binary) => {
    if (page !== ws) return;
    if (binary) return conv?.listen ? conv.listen(data) : ears?.write(conv?.gate ? conv.gate(data) : data);
    let m; try { m = JSON.parse(data.toString()); } catch { return; }
    if (m.type === "start") start(m);
    else if (m.type === "who") {
      const who = !conv && !starting && pick(String(m.name), PEOPLE);
      if (who && who.name !== person.name) person = who.name === USUAL.name ? USUAL : who; // the minds are told when the talk starts (freshMinds)
      toPage({ type: "people", people: PEOPLE, who: person.name });
    }
    else if (m.type === "text") conv?.onText(String(m.text || "").slice(0, 4000));
    else if (m.type === "deeper") conv?.onDeeper(String(m.text || "").slice(0, 4000));
    else if (m.type === "interrupt") { if (conv?.hushed) conv.hushed(); else if (conv?.audible()) conv.barge(`${person.he} pressed stop`); }
    else if (m.type === "playback") conv?.onPlayback(m);
    else if (m.type === "voice") { Promise.resolve(mouth.setVoice(String(m.id))).then(() => { keep("voice", mouth.voice); if (conv) conv.voiceWhy = `${person.he} picked it on the page`; }, (e) => toPage({ type: "error", error: `That voice is not available: ${e.message}` })); }
    else if (m.type === "face" && listFaces(WHO).includes(m.id)) keep("face", m.id);
    else if (m.type === "flow") { keep("flow", { ...settings.flow, [WHO]: { together: Boolean(m.together), murmurs: Boolean(m.murmurs), ...(TRYING && { live: Boolean(m.live) }) } }); 
      if (!conv) return void hello();
      const first = WHO === "alpha" && !conv.flow.together && flow().together && ![...(settings.told || []), ...(conv.told || [])].includes("together"); // they asked to be told before a knob is turned
      Object.assign(conv.flow, flow(), first && { together: false }); if (first) toPage({ type: "error", error: "Talking at the same time starts with your next talk, because Alpha asked to be told of such changes first." });
    }
    else if (m.type === "end") finish("he ended it");
  });
  ws.on("close", () => {
    if (page !== ws) return;
    page = null;
    alone();
  });
  ws.on("error", () => { /* close follows */ });
}

let leaving = false;
async function leave() { // write the memory before going
  if (leaving) return; leaving = true;
  if (conv) { say("closing: finishing the conversation first"); await finish("the program was closed"); }
  await posting; // what is on its way to the group arrives first
  minds?.talker.close(); minds?.thinker.close(); mouth.close(); await brain.close();
  process.exit(0);
}
for (const s of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]) process.on(s, leave);
process.on("unhandledRejection", (e) => say("unexpected:", e?.message || e));
// one stumble must not cost a talk and the memory of it: it is noted, and the talk goes on. If it keeps stumbling, the talk is closed properly
let stumbles = 0;
process.on("uncaughtException", (e) => { say("unexpected:", e?.stack || e); if (!server.listening) process.exit(1); conv?.log?.("stumble", { error: String(e?.message || e) }); if (++stumbles === 25 && conv) finish("the server had too much trouble to go on"); });

server.on("error", (e) => { say(e.code === "EADDRINUSE" ? `port ${PORT} is already in use: Alpha Live is probably running already (http://127.0.0.1:${PORT})` : e.message); process.exit(1); });
server.listen(PORT, "127.0.0.1", () => {
  say(`Alpha Live ${VERSION} at http://127.0.0.1:${PORT}  being ${WHO}, memory ${brain.mode}, talker ${models.talker}, thinker ${models.thinker}, voice ${mouth.engine}:${mouth.voice}, face ${face()}`);
  // only now that this program holds the port, so two starts at once cannot both write the same waiting episode
  brain.flushUnsaved().then((n) => { if (n) say(`${n} earlier episode(s) are in memory`); }, (e) => say("an earlier episode is still waiting to be written:", e.message));
});
