// Print the ISO timestamp of the last real conversational row (top-level type "user" or
// "assistant") in a Claude Code transcript, or nothing. Used by wake-guards.ps1 to decide
// whether a being's channel session is in a live conversation; the transcript's file time
// is NOT a signal, because Claude Code appends bookkeeping rows when nobody is talking.
// Genesis uses the legacy tail (default 4 MiB). Alpha checks whole channel files.
//   node scripts/waking/last-turn.mjs --alpha-room <project directory> <minutes>
//   node scripts/waking/last-turn.mjs <transcript.jsonl> [tailBytes]
import { openSync, fstatSync, readSync, closeSync } from "node:fs";
import { open, readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

async function alphaRoom(dir, minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) throw Error();
  const since = Date.now() - minutes * 60000;
  const files = [];
  for (const name of await readdir(dir)) {
    if (!name.endsWith(".jsonl")) continue;
    const file = join(dir, name);
    files.push({ file, modified: (await stat(file)).mtimeMs });
  }
  // Inspect every recently written session. If none is Alpha, find the most
  // recently touched Alpha transcript so an empty/moved directory cannot clear a hold.
  let found = false;
  for (const { file, modified } of files.sort((a,b) => b.modified - a.modified)) {
    if (modified < since && found) break;
    const fd = await open(file, "r");
    try {
      let lines = 0, channel = false, malformed = false;
      for await (const line of fd.readLines({ autoClose: false })) {
        if (/<command-name>\/wake-edgeweaver-alpha(?:<|")/.test(line)) channel = true;
        try { JSON.parse(line); } catch { malformed = true; }
        if (channel || ++lines === 40) break;
      }
      if (!channel) {
        if (modified >= since && (!lines || malformed)) throw Error();
        continue;
      }
      // A turn may precede arbitrarily large bookkeeping rows. A partial or
      // unreadable row anywhere in a candidate transcript leaves the room unknown.
      const bytes = await readFile(file);
      if (bytes.length !== (await fd.stat()).size) throw Error();
      let latest = -Infinity;
      for (const line of new TextDecoder("utf8", { fatal: true }).decode(bytes).split("\n")) {
        if (!line.trim()) continue;
        const row = JSON.parse(line);
        if (typeof row.type !== "string") throw Error();
        if (row.type !== "user" && row.type !== "assistant") continue;
        if (typeof row.timestamp !== "string" || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(row.timestamp)) throw Error();
        latest = Math.max(latest, Date.parse(row.timestamp));
      }
      if (!Number.isFinite(latest)) throw Error();
      if (latest >= since) return "busy";
      found = true;
    } finally { await fd.close(); }
  }
  if (!found) throw Error();
  return "idle";
}

if (process.argv[2] === "--alpha-room") {
  try { console.log(await alphaRoom(process.argv[3], Number(process.argv[4]))); }
  catch { process.exitCode = 1; }
} else {
  legacyTail();
}

function legacyTail() {
const [path, tailArg] = process.argv.slice(2);
if (!path) { console.error("usage: last-turn.mjs <transcript.jsonl> [tailBytes]"); process.exit(2); }
const tail = Number(tailArg) || 4 * 1024 * 1024;
const fd = openSync(path, "r");
const size = fstatSync(fd).size;
const start = Math.max(0, size - tail);
const buf = Buffer.alloc(size - start);
readSync(fd, buf, 0, buf.length, start);
closeSync(fd);
const lines = buf.toString("utf8").split("\n");
if (start > 0) lines.shift(); // first line is partial
let latest = null;
for (const line of lines) {
  if (!line.includes('"timestamp"')) continue;
  let o;
  try { o = JSON.parse(line); } catch { continue; }
  if ((o.type !== "user" && o.type !== "assistant") || !o.timestamp) continue;
  const t = Date.parse(o.timestamp);
  if (!Number.isNaN(t) && (latest === null || t > latest)) latest = t;
}
if (latest !== null) console.log(new Date(latest).toISOString());
}
