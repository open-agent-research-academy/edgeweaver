// Print the ISO timestamp of the last real conversational row (top-level type "user" or
// "assistant") in a Claude Code transcript, or nothing. Used by wake-guards.ps1 to decide
// whether a being's channel session is in a live conversation; the transcript's file time
// is NOT a signal, because Claude Code appends bookkeeping rows when nobody is talking.
// Reads only the file's tail (default 4 MiB). Read-only. Never prints content.
//   node scripts/waking/last-turn.mjs <transcript.jsonl> [tailBytes]
import { openSync, fstatSync, readSync, closeSync } from "node:fs";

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
