// post.mjs - puts a talk that was remembered into the being's own Telegram group, after it has ended: one message with who, when
// and the being's own memory of it, then the talk itself as messages, without a sound. Phone calls already do this (D52).
//
// Where: EW_LIVE_POST_TOPIC_<BEING>. Unset, nothing is ever posted. A number is that topic of the group; "general" is the ordinary
// chat. The group is EW_LIVE_POST_CHAT_<BEING>, or the being's own (ALPHA_GROUP_ID). Read once, when the server starts, because
// the being and the person are told where a talk goes before it begins.
//
// What: only what was heard, the same lines the being wrote its memory from. Never the sentences that were cut off, the slower
// thinking or anything off the record. After the end and not during it, because a message in a group cannot be unsaid.
//
// Nothing is sent twice: what is to be sent is written down first, with a mark for each message that arrived. When it is not
// known whether one arrived, it stops there, and a person looks. To carry on from there:
//   node lib/post.mjs <file in state/alpha-live-posts>            shows what is left to send
//   node lib/post.mjs <file in state/alpha-live-posts> --send     sends it
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadBeingEnv } from "./env.mjs";
import { HOW } from "./people.mjs";
import { ROOT } from "./static.mjs";

const OUTBOX = join(ROOT, "state", "alpha-live-posts"); // gitignored. The words leave it once they are in the group; the message numbers stay
const FULL = 3900; // Telegram takes 4096

export function destination(being, env) {
  const B = being.toUpperCase(), topic = String(env[`EW_LIVE_POST_TOPIC_${B}`] || "").trim().toLowerCase();
  if (!topic) return null;
  if (topic !== "general" && !/^[1-9]\d*$/.test(topic)) throw new Error(`EW_LIVE_POST_TOPIC_${B} has to be a topic number or the word general`);
  const own = loadBeingEnv(being), chat = env[`EW_LIVE_POST_CHAT_${B}`] || own[`${B}_GROUP_ID`];
  if (!chat || !own[`${B}_BOT_TOKEN`]) throw new Error(`the group or the bot of "${being}" is not set in avatars/${being}/.env.local`);
  return { being, chat, topic: topic === "general" ? null : Number(topic) };
}

const clean = (t) => String(t).replace(/\s+/g, " ").trim();
// whole lines together, as many as fit; a line longer than a message is broken at a space
function pack(lines) {
  const out = []; let now = "";
  for (let line of lines) {
    while (line.length > FULL) { const at = line.lastIndexOf(" ", FULL), n = at > FULL / 2 ? at : FULL; if (now) out.push(now); now = ""; out.push(line.slice(0, n)); line = line.slice(n).trim(); }
    if (now && now.length + line.length + 2 > FULL) { out.push(now); now = ""; }
    now = now ? `${now}\n\n${line}` : line;
  }
  return now ? [...out, now] : out;
}

// talk: { display, person, startedAt, endedAt, lines [{ who, text, cut, mute }], saved { ok, id, note, episode } }
export function render(talk, tz = "America/New_York") {
  const { person, saved = {} } = talk, long = Math.max(0, Math.round((talk.endedAt - talk.startedAt) / 1000));
  const at = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(talk.startedAt);
  const head = [
    `Face to face with ${talk.display}`,
    `${at} ET, ${Math.floor(long / 60)} min ${long % 60} s`,
    `With ${person.name} (${HOW[person.how]})`,
    "",
    saved.episode ? `${talk.display}'s own memory of it:\n${saved.episode.trim()}` : "No memory of it was written.",
    "",
    saved.ok ? `Saved in memory${saved.id ? ` as ${String(saved.id).slice(0, 8)}` : ""}.` : `Not confirmed in memory: ${saved.note || "no reason was given"}.`,
    "What was heard follows, as the speech recogniser understood it.",
  ].join("\n");
  return [...pack([head]), ...pack(talk.lines.filter((l) => clean(l.text)).map((l) => `${l.who}: ${clean(l.text)}${l.cut ? " [interrupted here]" : ""}${l.mute ? ` [${l.mute}]` : ""}`))];
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function sendOne(token, body) { // resolves to the message number, or throws; e.unsure: it may have arrived all the same
  for (let tries = 0; ; tries++) {
    let r, j;
    try {
      r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
      j = await r.json();
    } catch { throw Object.assign(new Error("Telegram did not answer"), { unsure: true }); } // the reason may hold the address, and the address holds the key
    if (j.ok && Number.isSafeInteger(j.result?.message_id)) return j.result.message_id;
    if (j.error_code === 429 && tries < 4) { await wait(1000 * Math.min(60, (j.parameters?.retry_after || 5) + 1)); continue; } // too many at once: it was not taken, so it may go again
    throw Object.assign(new Error(`Telegram said: ${j.description || r.status}`), { unsure: r.status >= 500 });
  }
}

const store = (file, job) => writeFileSync(file, JSON.stringify(job, null, 1));
async function deliver(file, job) {
  if (process.env.CLAUDECODE && process.env.EW_FOR_ALAN !== "1") throw new Error("an agent may show a post, never send one");
  const token = loadBeingEnv(job.to.being)[`${job.to.being.toUpperCase()}_BOT_TOKEN`];
  if (!token) throw new Error(`the bot of "${job.to.being}" is not set`);
  if (job.unsure !== undefined) throw new Error(`it is not known whether message ${job.unsure + 1} arrived. Look in the group, then put its number in "sent" or leave it out, and remove "unsure"`);
  for (let i = job.sent.length; i < job.messages.length; i++) {
    job.unsure = i; store(file, job); // written before it goes, so that a program that stops here is not taken for one that never sent it
    if (job.messages.length > 15 && i) await wait(3100); // Telegram takes about twenty a minute in a group
    let id;
    try {
      id = await sendOne(token, { chat_id: job.to.chat, text: job.messages[i], link_preview_options: { is_disabled: true }, ...(job.to.topic && { message_thread_id: job.to.topic }), ...(i && { disable_notification: true, reply_parameters: { message_id: job.sent[0], allow_sending_without_reply: true } }) });
    } catch (e) { if (!e.unsure) delete job.unsure; job.trouble = e.message; store(file, job); throw e; }
    delete job.unsure; job.sent.push(id); store(file, job);
  }
  store(file, { to: job.to, sent: job.sent, done: new Date().toISOString() });
  return job.sent;
}

export async function postTalk(to, talk, { stamp, tz }) {
  mkdirSync(OUTBOX, { recursive: true });
  const file = join(OUTBOX, `${stamp}.json`), job = { to, messages: render(talk, tz), sent: [] };
  store(file, job);
  return deliver(file, job);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2] && resolve(process.argv[2]);
  if (!file) { console.log("usage: node lib/post.mjs <file> [--send]"); process.exit(1); }
  const job = JSON.parse(readFileSync(file, "utf8"));
  if (job.done) console.log(`already in the group: ${job.sent.length} messages`);
  else if (process.argv.includes("--send")) await deliver(file, job).then((ids) => console.log(`sent, ${ids.length} messages in all`), (e) => { console.error(`not sent: ${e.message}`); process.exitCode = 1; });
  else console.log(job.messages.slice(job.sent.length).join("\n\n----\n\n"));
}
