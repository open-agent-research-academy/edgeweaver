#!/usr/bin/env node
// Inventory only. No file is publishable by timestamp, extension, or inbox membership.
// A new export needs a verified room source and separate review of every asset.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { classifyAlpha } from "./alpha-room-proof.mjs";
if (process.argv.length !== 3 || process.argv[2] !== "--dry") {
  console.error("Media publication paused. Use --dry for a count-only review.");
  process.exit(1);
}
const root = join(import.meta.dirname, "../..");
const group = readFileSync(join(root,"avatars/alpha/.env.local"),"utf8").match(/^ALPHA_GROUP_ID=(.+)$/m)?.[1].trim();
const live = join(homedir(), ".claude", "projects", root.replace(/[^A-Za-z0-9]/g,"-"));
const seen = new Set();
const totals = {groupIn:0,groupOut:0,outsideIn:0,outsideOut:0,unknown:0,media:0,mixedSessions:0,published:0};
for (const dir of [live, join(root,"state/transcripts")]) {
  if (!existsSync(dir)) continue;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".jsonl") || seen.has(name)) continue;
    seen.add(name);
    const raw=readFileSync(join(dir,name),"utf8");
    if (!raw.slice(0,8000).includes("wake-edgeweaver-alpha")) continue;
    const {count,mixed}=classifyAlpha(raw,group);
    if (mixed) totals.mixedSessions++;
    for (const [k,v] of Object.entries(count)) totals[k]+=v;
  }
}
console.log(JSON.stringify(totals));
