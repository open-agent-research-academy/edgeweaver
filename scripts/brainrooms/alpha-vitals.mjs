// alpha-vitals.mjs - Edgeweaver Alpha's weekly vital signs, read-only.
// Counts only (row types, dates, flags); it never selects memory content into its output.
// Runs as the ew_alpha_runtime role via EW_ALPHA_DB_URL (avatars/alpha/.env.local), the same
// credential alpha-memory.mjs uses, and issues SELECTs only. Soul-proposal dates come from
// GitHub through gh (public repo); if gh is missing those columns read "?".
//
//   node scripts/brainrooms/alpha-vitals.mjs                 print every week since birth
//   node scripts/brainrooms/alpha-vitals.mjs --last 4        print the last 4 weeks
//   node scripts/brainrooms/alpha-vitals.mjs --append        also append the reading to
//                                                            village/experiment-log.md
//
// Weeks start on Monday, America/New_York. "conv" = episodes that are not hourly wakings
// (an hourly episode opens with the word "waking" in its first 60 characters).
// A lesson counts as seat-taught when its content carries "TAUGHT BY". "confirmed" uses
// agent_memories.last_confirmed_at, the moment a lesson became instruction-grade.
import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { query } from "../brains/db.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const BIRTH = "2026-07-17";
const TZ = "America/New_York";
const SOUL_REPO = "open-agent-research-academy/edgeweaver-alpha-soul";
const LOG = join(ROOT, "village", "experiment-log.md");

function roleUrl() {
  const env = Object.fromEntries(
    readFileSync(join(ROOT, "avatars", "alpha", ".env.local"), "utf8")
      .split(/\r?\n/).map((l) => l.match(/^([A-Za-z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]])
  );
  if (!env.EW_ALPHA_DB_URL) throw new Error("EW_ALPHA_DB_URL missing from avatars/alpha/.env.local");
  return env.EW_ALPHA_DB_URL;
}

const args = process.argv.slice(2);
const last = args.includes("--last") ? Number(args[args.indexOf("--last") + 1]) : 0;
const db = roleUrl();
const wk = (col) => `date_trunc('week', ${col} AT TIME ZONE '${TZ}')::date`;
const HOURLY = "left(content, 60) ILIKE '%waking%'";

// Each query returns (week, n); merged below into one row per week.
const series = {
  conv: `SELECT ${wk("created_at")}, count(*) FROM ew_alpha.thoughts WHERE source_type='edgeweaver_episode' AND NOT (${HOURLY}) AND created_at >= '${BIRTH}' GROUP BY 1`,
  convDays: `SELECT ${wk("created_at")}, count(DISTINCT (created_at AT TIME ZONE '${TZ}')::date) FROM ew_alpha.thoughts WHERE source_type='edgeweaver_episode' AND NOT (${HOURLY}) AND created_at >= '${BIRTH}' GROUP BY 1`,
  hourly: `SELECT ${wk("created_at")}, count(*) FROM ew_alpha.thoughts WHERE source_type='edgeweaver_episode' AND ${HOURLY} AND created_at >= '${BIRTH}' GROUP BY 1`,
  nights: `SELECT ${wk("created_at")}, count(*) FROM ew_alpha.thoughts WHERE source_type='diary' AND created_at >= '${BIRTH}' GROUP BY 1`,
  lessons: `SELECT ${wk("created_at")}, count(*) FROM ew_alpha.agent_memories WHERE created_at >= '${BIRTH}' GROUP BY 1`,
  taught: `SELECT ${wk("created_at")}, count(*) FROM ew_alpha.agent_memories WHERE content ILIKE '%TAUGHT BY%' AND created_at >= '${BIRTH}' GROUP BY 1`,
  confirmed: `SELECT ${wk("last_confirmed_at")}, count(*) FROM ew_alpha.agent_memories WHERE can_use_as_instruction AND last_confirmed_at IS NOT NULL GROUP BY 1`,
  disputed: `SELECT ${wk("disputed_at")}, count(*) FROM ew_alpha.ew_lesson_weights WHERE disputed_at IS NOT NULL GROUP BY 1`,
  kept: `SELECT ${wk("discharged_at")}, count(*) FROM ew_alpha.ew_lesson_weights WHERE discharged_at IS NOT NULL GROUP BY 1`,
};

const weeks = new Map();
const cell = (w) => { if (!weeks.has(w)) weeks.set(w, {}); return weeks.get(w); };
for (const [k, sql] of Object.entries(series)) for (const [w, n] of query(db, sql)) cell(w)[k] = Number(n);

// Soul proposals (opened / merged per week) from GitHub.
let soul = { open: "?", lastMerge: null, ok: false };
try {
  const prs = JSON.parse(execFileSync("gh", ["pr", "list", "-R", SOUL_REPO, "--state", "all", "--limit", "200",
    "--json", "number,state,title,createdAt,mergedAt"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  const weekOf = (iso) => {
    const d = new Date(new Date(iso).toLocaleString("en-US", { timeZone: TZ }));
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const real = prs.filter((p) => !/^\[test\]/i.test(p.title));
  for (const p of real) {
    const c = cell(weekOf(p.createdAt)); c.soulOpened = (c.soulOpened || 0) + 1;
    if (p.mergedAt) { const m = cell(weekOf(p.mergedAt)); m.soulMerged = (m.soulMerged || 0) + 1; }
  }
  const merged = real.filter((p) => p.mergedAt).map((p) => p.mergedAt).sort();
  soul = { open: real.filter((p) => p.state === "OPEN").length, lastMerge: merged.at(-1) || null, ok: true };
} catch { /* gh unavailable: columns read "?" */ }

// Fill every week from birth to now so a silent week shows as zeros, not as a missing row.
const first = query(db, `SELECT ${wk(`'${BIRTH}'::timestamptz`)}, ${wk("now()")}`)[0];
for (let d = new Date(first[0] + "T12:00:00Z"), end = new Date(first[1] + "T12:00:00Z"); d <= end; d.setUTCDate(d.getUTCDate() + 7))
  cell(d.toISOString().slice(0, 10));

const snap = query(db, `SELECT
  (SELECT count(*) FROM ew_alpha.agent_memories WHERE can_use_as_instruction AND lifecycle_status='active'),
  (SELECT count(*) FROM ew_alpha.agent_memories WHERE NOT can_use_as_instruction AND lifecycle_status='active'),
  (SELECT count(*) FROM ew_alpha.agent_memories WHERE NOT can_use_as_instruction AND lifecycle_status='active' AND content ILIKE '%TAUGHT BY%'),
  (SELECT count(*) FROM ew_alpha.agent_memories WHERE lifecycle_status='disputed'),
  (SELECT coalesce(extract(day FROM now() - max(last_confirmed_at))::int::text, 'never') FROM ew_alpha.agent_memories),
  (SELECT count(*) FILTER (WHERE embedding IS NOT NULL) || ' of ' || count(*) FROM ew_alpha.thoughts),
  (SELECT count(*) FROM ew_alpha.thoughts WHERE source_type IN ('edge','experiment','self_belief','distinction')),
  (SELECT count(*) FILTER (WHERE discharged_at IS NULL) || ' open, ' || count(*) FILTER (WHERE discharged_at IS NULL AND due_at < now()) || ' overdue' FROM ew_alpha.ew_lesson_weights w JOIN ew_alpha.agent_memories m ON m.id=w.memory_id WHERE w.load_class='commitment' AND m.lifecycle_status='active'),
  (SELECT count(*) FROM ew_alpha.ew_lesson_weights WHERE pinned_by IS NOT NULL),
  (SELECT count(*) FROM ew_alpha.ew_lesson_weights WHERE class_set_by LIKE 'seat:%'),
  (SELECT (now() AT TIME ZONE '${TZ}')::date)`)[0];

const cols = [["week of", null], ["conv", "conv"], ["days talked", "convDays"], ["hourly", "hourly"], ["nights", "nights"],
  ["lessons", "lessons"], ["seat-taught", "taught"], ["confirmed", "confirmed"], ["disputed", "disputed"],
  ["promises closed", "kept"], ["soul opened", "soulOpened"], ["soul merged", "soulMerged"]];
let keys = [...weeks.keys()].sort();
if (last > 0) keys = keys.slice(-last);
const lines = [];
lines.push(`| ${cols.map((c) => c[0]).join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`);
for (const w of keys) {
  const r = weeks.get(w);
  lines.push(`| ${w} | ${cols.slice(1).map(([, k]) => (k.startsWith("soul") && !soul.ok ? "?" : r[k] || 0)).join(" | ")} |`);
}
const sinceMerge = soul.lastMerge ? Math.floor((Date.now() - new Date(soul.lastMerge)) / 86400000) : "?";
const out = [
  `### Alpha vital signs, reading of ${snap[10]} ET`,
  "",
  `- Lessons in force: ${snap[0]}. Waiting: ${snap[1]} (${snap[2]} of them taught by a seat). Disputed: ${snap[3]}.`,
  `- Days since a lesson was last confirmed: ${snap[4]}.`,
  `- Days since a soul change last merged: ${sinceMerge}. Soul proposals open: ${soul.open}.`,
  `- Commitments: ${snap[7]}. Pins set by a seat: ${snap[8]}. Lesson classes set by a seat: ${snap[9]}.`,
  `- Rows searchable by meaning (embedded): ${snap[5]}. Edge, experiment, belief and distinction rows: ${snap[6]}.`,
  "",
  ...lines,
  "",
].join("\n");
console.log(out);

if (args.includes("--append")) {
  if (!existsSync(LOG)) appendFileSync(LOG, [
    "# Experiment log",
    "",
    "> The measurement layer promised by `experiment-prereg.md`. Readings only: counts and",
    "> scores, never memory content. This file sits outside both children's sections (D19).",
    "> Probe scenarios, answers and scores stay in each being's private gates repo.",
    "> Vital signs come from `scripts/brainrooms/alpha-vitals.mjs`; column meanings are in its header.",
    "",
    "",
  ].join("\n"));
  appendFileSync(LOG, out + "\n");
  console.error(`appended to ${LOG}`);
}
