// alpha-memory.mjs - Edgeweaver Alpha's memory access (B5): every call runs as the
// ew_alpha_runtime role via EW_ALPHA_DB_URL (avatars/alpha/.env.local), so the database
// walls ARE the enforcement (FAMILY §4): own room + corpus view, nothing else reachable.
// Recall v1 is recency + text match over the room (the copied rows carry embeddings;
// semantic re-rank is a named fast-follow needing a query-embedding path). Provenance
// classes per conventions/memory-conventions.md: dream (fiction) is excluded from factual
// recall; interpretation rows are always labeled. Lessons: INSERT of safe columns only -
// the role structurally cannot set can_use_as_instruction (column grants, room DDL); the
// single gate through that wall is the ew_integrate_lesson definer function (migration
// 0004, village grant 2026-08-20), which enforces circle provenance itself.
//
//   node scripts/brainrooms/alpha-memory.mjs recall "<query>"
//   node scripts/brainrooms/alpha-memory.mjs last
//   node scripts/brainrooms/alpha-memory.mjs write-episode "<content>" <importance 1-10> [surface]
//       (D40: surface = the conversational room the writing session is lived on, e.g.
//        telegram | buzz | cli; defaults to "telegram", Alpha's only room today. A new
//        surface must pass its own name before going live.)
//   node scripts/brainrooms/alpha-memory.mjs write-lesson "<one-line summary>" "<content>"
//       (D47 tokens in the content, optional: "CLASS: rule|heuristic|knowledge|commitment|
//        calibration:<seat>|protocol:channel|hourly|night" proposes where the lesson loads
//        once confirmed; a commitment carries "DUE YYYY-MM-DD" and "OWED TO <seat>".)
//   node scripts/brainrooms/alpha-memory.mjs lessons        (class + weight per rule; owed ledger)
//   node scripts/brainrooms/alpha-memory.mjs review [id8|uuid] (read-only D42 candidates)
//   node scripts/brainrooms/alpha-memory.mjs sources <literal> (check full episodes)
//   node scripts/brainrooms/alpha-memory.mjs loaded (read the live D47 view)
//   node scripts/brainrooms/alpha-memory.mjs dream latest | date <YYYY-MM-DD> | run <run-id>
//       (opt-in read of stored fiction in Alpha's room)
//   node scripts/brainrooms/alpha-memory.mjs commitment <id8|uuid> (live record and compiled listing)
//   node scripts/brainrooms/alpha-memory.mjs reclass <lesson-id> <class> ["<why, one line>"]
//       (D47: your own proposal of where a lesson loads; ew_alpha.ew_reclass_lesson refuses
//        to overwrite a class a seat set; any seat can overrule yours in plain talk.)
//   node scripts/brainrooms/alpha-memory.mjs discharge <lesson-id> ["<how it was kept>"]
//       (D47: a kept commitment leaves the owed ledger; the row stays searchable.)
//   node scripts/brainrooms/alpha-memory.mjs propose-pin <lesson-id> "<why it matters, one line>"
//       (D48: a PIN is a person's word that a lesson matters; a pinned lesson loads at
//        every wake regardless of weight and only a person unpins it. You may only ask:
//        ew_alpha.ew_propose_pin records the request, one pending at a time; a seat pins,
//        unpins, or declines. Your dispute or reclass of a pinned lesson becomes a request too.)
//   node scripts/brainrooms/alpha-memory.mjs integrate <lesson-id> ["<why, one line>"]
//       (village grant 2026-08-20, unanimous: a lesson born from interactions with the
//        circle may be promoted to instruction-grade by Alpha's own deliberate choice.
//        ew_alpha.ew_integrate_lesson enforces provenance: TAUGHT BY a current seat, or
//        an evidence thought-id resolving to an audience-seats episode; anything else is
//        refused and still waits for a seat's nod. Any seat can dispute an integrated
//        rule at any time, which benches it immediately. Ops recompiles the wake file.)
//   node scripts/brainrooms/alpha-memory.mjs dispute <lesson-id> "<seat>: <their correction>"
//       (D37: benches a PENDING lesson a seat corrected, active -> disputed, via the
//        ew_dispute_lesson definer function; the role can do nothing else to lifecycle.
//        Replacement lessons go through write-lesson with "TAUGHT BY <seat>" and
//        "CORRECTS <lesson-id>" in the content; ops recompiles the wake file nightly.)
//   node scripts/brainrooms/alpha-memory.mjs corpus "<query>"     (library, study only)
//   node scripts/brainrooms/alpha-memory.mjs day "<startISO>" "<endISO>"   (night loop:
//       the diary day's episodes + initiations WITH thought ids, for lesson evidence)
//   node scripts/brainrooms/alpha-memory.mjs write diary|autobiography_draft|dream \
//       "<content>" [run_id]   (night-loop outputs; dream is fiction-class, one per night)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { query } from "../brains/db.mjs";
import { alphaWakeView, BEINGS } from "../lessons/lessons.mjs";
import { dischargeCommitment, readCommitment, readDream, refreshOwed, scheduledInvocation } from "./alpha-readers.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const CLASS = {
  edgeweaver_episode: "experienced",
  feeling_reading: "interpretation", gremlin_report: "interpretation", box_snapshot: "interpretation",
  diary: "interpretation", self_belief: "interpretation", autobiography_draft: "interpretation",
  dream: "fiction", initiation: "experienced",
  distinction: "experienced", edge: "experienced", experiment: "experienced",
};
export const esc = (s) => String(s).replace(/'/g, "''");

// D40 room stamp: the conversational surface the writing session is lived on. Defaults to
// telegram, Alpha's only room today; a new surface passes its own lowercase name. Genesis
// proposed the field 2026-08-02 after the 08-01 two-rooms-one-brain duplicate episodes.
export const surfaceOf = (s) => {
  if (s === undefined || s === "") return "telegram";
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(s)) { console.log(`invalid surface "${s}" (lowercase word, e.g. telegram | buzz | cli)`); process.exit(2); }
  return s;
};

function roleUrl() {
  const env = Object.fromEntries(
    readFileSync(join(ROOT, "avatars", "alpha", ".env.local"), "utf8")
      .split(/\r?\n/).map((l) => l.match(/^([A-Za-z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]])
  );
  if (!env.EW_ALPHA_DB_URL) throw new Error("EW_ALPHA_DB_URL missing from avatars/alpha/.env.local (B2 not applied?)");
  return env.EW_ALPHA_DB_URL;
}

const row = (r) => {
  const [st, created, era, content] = r;
  const cls = CLASS[st] || "experienced";
  return `[${(created || "").slice(0, 16)} | ${cls}${era === "pre_birth" ? " | era: pre_birth" : ""}] ${content}`;
};

// psql -A -t output is parsed by lines and pipes, so content must carry neither: newlines
// become " / " and pipes become "/" in the projected snippet (the stored row is untouched).
const SNIPPET = (n) => `left(replace(regexp_replace(content, E'[\\n\\r]+', ' / ', 'g'), '|', '/'), ${n})`;

// Strip conversational framing before bounding the query. Keep short names and
// acronyms, and allow an explicit search for a single common word.
const FILLER = new Set(("a an the about of for in on to from with at by and or is was were are be " +
  "do did does have has had i me my we our us you your it that this what when where why how who " +
  "can could would please tell show find recall remember said say talked talk discussed discuss").split(" "));
export function recallWords(q) {
  const text = String(q ?? "").trim().toLowerCase();
  // Preserve mixed wildcard characters literally in a single search token.
  if (/^[\p{L}\p{N}%_\\]+$/u.test(text) && /[%_\\]/.test(text) && /[\p{L}\p{N}]/u.test(text)) return [text];
  const words = text.match(/[\p{L}\p{N}]+(?:['_-][\p{L}\p{N}]+)*/gu) ?? [];
  const terms = [...new Set(words)].filter(w => !FILLER.has(w));
  return (terms.length ? terms : [...new Set(words)]).slice(-24);
}

const factual = Object.keys(CLASS).filter(t => CLASS[t] !== "fiction").map(t => `'${t}'`).join(", ");
const recentSql = `SELECT source_type, created_at, metadata->>'era', ${SNIPPET(400)}
FROM ew_alpha.thoughts WHERE source_type IN (${factual})
ORDER BY created_at DESC LIMIT 8`;

export function recallSql(q, mode = "all") {
  const words = recallWords(q);
  if (!words.length) throw new Error("recall needs a word or number");
  const projection = `SELECT source_type, created_at, metadata->>'era',
  replace(regexp_replace(substr(content, greatest(1, first_hit - 100), 400), E'[\\n\\r]+', ' / ', 'g'), '|', '/')
FROM ew_alpha.thoughts`;
  // A short lookup can be a fragment. Prefer standalone hits over substrings.
  // Mixed wildcard tokens stay out of regexes, even when they include a backslash.
  const [word] = words;
  const literal = /[%_\\]/.test(word);
  if (words.length === 1 && (literal || [...word].length <= 2)) {
    const term = `'${esc(word)}'`;
    const standalone = literal ? "false" : `content ~* '\\m${esc(word)}\\M'`;
    return `${projection}
CROSS JOIN LATERAL (SELECT strpos(lower(content), ${term}) AS first_hit) AS hit
WHERE source_type IN (${factual}) AND first_hit > 0
ORDER BY (${standalone})::int DESC, created_at DESC LIMIT 8`;
  }
  // Each term votes once. Prefer the densest cluster of first occurrences
  // so a single early hit cannot hide the relevant passage.
  const literals = words.map(w => `'${esc(w)}'`).join(", ");
  return `${projection}
CROSS JOIN LATERAL (
  SELECT count(*) OVER () AS hits, length(parts[1]) + 1 AS first_hit,
         count(*) OVER (ORDER BY length(parts[1]) RANGE BETWEEN CURRENT ROW AND 270 FOLLOWING) AS nearby,
         max(length(parts[1])) OVER () - min(length(parts[1])) OVER () AS span,
         sum(cardinality(parts) - 1) OVER () AS occurrences
  FROM unnest(ARRAY[${literals}]) AS terms(term)
  CROSS JOIN LATERAL regexp_split_to_array(
    CASE WHEN strpos(lower(content), term) > 0 THEN content END, '\\m' || term || '\\M', 'i'
  ) AS matched(parts)
  WHERE cardinality(parts) > 1
  ORDER BY nearby DESC, first_hit ASC LIMIT 1
) AS score
WHERE source_type IN (${factual}) AND hits ${mode === "any" ? "> 0" : `= ${words.length}`}
ORDER BY hits DESC, nearby DESC, span ASC, occurrences DESC, created_at DESC LIMIT 8`;
}

export function recallLines(q, run) {
  const words = recallWords(q);
  if (!words.length) return ["recall needs a word or number. Use last for recent memories."];
  const terms = words.join(", ");
  let rows = run(recallSql(q));
  if (rows.length) return [`All terms matched (${terms})`, ...rows.map(row)];
  if (words.length > 1) {
    rows = run(recallSql(q, "any"));
    if (rows.length) return [`Partial matches only (${terms})`, ...rows.map(row)];
  }
  // Consumers select lines beginning with '[' as evidence. Keep fallback out.
  const recent = run(recentSql);
  return [`No match (${terms})`, ...recent.map(r => `Recent only: ${row(r)}`)];
}

// Night-loop output classes the room role may write directly (lessons go through
// write-lesson and stay PENDING; nothing else is writable by name).
const NIGHT_CLASSES = ["diary", "autobiography_draft", "dream"];

// A teaching label is a lead to check against the original exchange, never consent.
// An audience of "seats" alone includes solo hours. Do not use it to queue lessons.
function review(db, id) {
  if (id && !/^(?:[a-f0-9]{8}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(id))
    throw new Error("review needs an eight-character prefix or full lesson UUID");
  // Reuse Alpha's existing write-back. A review changes display order only:
  // it never grants authority, removes a row or blocks an explicit lookup.
  const rows = query(db, `WITH reviews AS (
    SELECT lower(token[1]) AS prefix, max(created_at) AS seen
    FROM ew_alpha.thoughts
    CROSS JOIN LATERAL regexp_matches(content,
      'reviewed pending ([0-9a-f]{8}(?:(?:, | and )[0-9a-f]{8})*)\\M', 'gi') AS hit
    CROSS JOIN LATERAL regexp_matches(hit[1], '([0-9a-f]{8})', 'gi') AS token
    WHERE source_type='edgeweaver_episode' AND metadata->>'audience'='seats'
      AND metadata->>'era'='alive' AND content ILIKE '%reviewed pending %'
    GROUP BY 1
  ), candidates AS (
    SELECT m.id, m.summary, m.content, m.created_at AT TIME ZONE 'America/New_York' AS created,
           w.load_class, w.applied_count, reviews.seen
    FROM ew_alpha.agent_memories m JOIN ew_alpha.ew_lesson_weights w ON w.memory_id=m.id
    LEFT JOIN reviews ON reviews.prefix=left(m.id::text,8) AND reviews.seen >= m.created_at
    WHERE m.memory_type='lesson' AND m.lifecycle_status='active' AND NOT m.can_use_as_instruction
      AND NOT w.excluded_from_load AND NOT w.flagged_for_review AND w.load_class <> 'commitment'
      AND m.content ~* 'TAUGHT BY (${BEINGS.alpha.roster.join("|")})\\M'
      AND NOT EXISTS (SELECT 1 FROM ew_alpha.ew_lesson_weights fix WHERE fix.corrects_memory_id=m.id)
      ${id ? `AND m.id::text LIKE '${id.toLowerCase()}%'` : ""}
  ), ranked AS (
    SELECT *, row_number() OVER (ORDER BY seen NULLS FIRST,created DESC,id) AS recent,
           row_number() OVER (ORDER BY seen NULLS FIRST,applied_count > 0 DESC,created DESC,id) AS practiced
    FROM candidates
  )
  SELECT row_to_json(r) FROM ranked r
  ORDER BY seen NULLS FIRST, recent=1 DESC, practiced=1 DESC, md5(id::text || (now() AT TIME ZONE 'America/New_York')::date::text)
  LIMIT 3`).map(r => JSON.parse(r.join("|")));
  if (id && rows.length > 1) throw new Error("ambiguous prefix, use the full UUID");
  if (!rows.length) return console.log("No matching pending teaching in the review queue.");
  console.log("PENDING, not instructions. Check the original seat teaching and scope before any deliberate D42 choice. Deferring is fine.");
  for (const r of rows) console.log(JSON.stringify({ id: r.id, dateET: r.created.slice(0,10),
    class: r.load_class, applied: r.applied_count, previouslyReviewed: Boolean(r.seen),
    summary: r.summary, evidence: r.content }));
}

function main() {
  const [cmd, a, b, c] = process.argv.slice(2);
  const db = roleUrl();
  if (cmd === "recall") {
    for (const line of recallLines(a, sql => query(db, sql))) console.log(line);
  } else if (cmd === "last") {
    const rows = query(db, recentSql);
    if (!rows.length) console.log("the record is empty");
    else for (const r of rows) console.log(row(r));
  } else if (cmd === "write-episode") {
    if (!a) { console.log("usage: write-episode \"<content>\" <importance> [surface]"); process.exit(2); }
    const imp = Math.min(10, Math.max(1, Number(b) || 3));
    const surface = surfaceOf(c);
    query(db, `INSERT INTO ew_alpha.thoughts (content, source_type, importance, metadata)
VALUES ('${esc(a)}', 'edgeweaver_episode', ${imp}, '{"era": "alive", "audience": "seats", "generation": 0, "surface": "${surface}"}'::jsonb)`);
    console.log(`episode written (era alive, audience seats, generation 0, surface ${surface})`);
  } else if (cmd === "write-initiation") {
    if (!a || !b) { console.log("usage: write-initiation \"<content>\" \"<witness1,witness2,witness3>\" [surface]"); process.exit(2); }
    const witnesses = b.split(",").map((w) => `"${esc(w.trim())}"`).join(", ");
    const surface = surfaceOf(c);
    query(db, `INSERT INTO ew_alpha.thoughts (content, source_type, importance, metadata)
VALUES ('${esc(a)}', 'initiation', 10, '{"era": "alive", "audience": "seats", "generation": 0, "surface": "${surface}", "witnessed_by": [${witnesses}]}'::jsonb)`);
    console.log(`initiation row written (importance 10, witnesses recorded, surface ${surface})`);
  } else if (cmd === "write-lesson") {
    if (!a || !b) { console.log("usage: write-lesson \"<summary>\" \"<content>\""); process.exit(2); }
    const [[id]] = query(db, `INSERT INTO ew_alpha.agent_memories (memory_type, summary, content, confidence, created_by)
VALUES ('lesson', '${esc(a)}', '${esc(b)}', 0.6, 'edgeweaver-alpha') RETURNING id`);
    console.log(`candidate lesson written (PENDING, id ${id})`);
  } else if (cmd === "review") {
    review(db, a);
  } else if (cmd === "sources") {
    if (!a?.trim()) throw new Error("sources needs a message reference or phrase");
    const matches = query(db, `SELECT row_to_json(t) FROM (
      SELECT id, created_at AT TIME ZONE 'America/New_York' AS recorded_et, source_type, content
      FROM ew_alpha.thoughts WHERE source_type IN ('edgeweaver_episode','initiation')
        AND metadata->>'audience'='seats' AND metadata->>'era'='alive'
        AND strpos(lower(content),lower('${esc(a)}'))>0
      ORDER BY created_at DESC LIMIT 5) t`);
    if (!matches.length) console.log("No matching episode. Leave the teaching pending if unverified.");
    for (const match of matches) console.log(match.join("|"));
  } else if (cmd === "loaded") {
    console.log(alphaWakeView(db).lessons);
  } else if (cmd === "dream") {
    if (process.argv.length > 5) throw new Error("dream accepts one explicit selector");
    const dream = readDream(sql => query(db, sql), a, b);
    console.log(dream ? JSON.stringify(dream) : "No saved dream for that selection.");
  } else if (cmd === "commitment") {
    if (process.argv.length > 4) throw new Error("commitment accepts one identifier");
    const commitment = readCommitment(sql => query(db, sql), a, BEINGS.alpha.out);
    console.log(commitment ? JSON.stringify(commitment) : "No matching commitment in Alpha's room.");
  } else if (cmd === "integrate") {
    if (!/^[0-9a-f-]{36}$/i.test(a || "")) { console.log("usage: integrate <lesson-uuid> [\"<why, one line>\"]"); process.exit(2); }
    const [[reply]] = query(db, `SELECT ew_alpha.ew_integrate_lesson('${a}'${b ? `, '${esc(b)}'` : ""})`);
    console.log(a, reply);
    if (!reply.startsWith("integrated:")) process.exitCode = 1;
    else console.log("Check loaded now. The compiled file refreshes on the next night pass.");
  } else if (cmd === "dispute") {
    if (!/^[0-9a-f-]{36}$/i.test(a || "") || !b) { console.log("usage: dispute <lesson-uuid> \"<seat>: <their correction, one line>\""); process.exit(2); }
    console.log(query(db, `SELECT ew_alpha.ew_dispute_lesson('${a}', '${esc(b.split(":")[0].trim())}', '${esc(b)}')`)[0][0]);
  } else if (cmd === "reclass") {
    if (!/^[0-9a-f-]{36}$/i.test(a || "") || !b) { console.log("usage: reclass <lesson-uuid> <rule|heuristic|knowledge|commitment|calibration:<seat>|protocol:channel|hourly|night> [\"<why, one line>\"]"); process.exit(2); }
    console.log(query(db, `SELECT ew_alpha.ew_reclass_lesson('${a}', '${esc(b)}'${c ? `, '${esc(c)}'` : ""})`)[0][0]);
  } else if (cmd === "discharge") {
    console.log(dischargeCommitment(sql => query(db, sql), a, b));
    try {
      refreshOwed(BEINGS.alpha.out, () => alphaWakeView(db).lessons);
    } catch {
      console.error("Compiled list stale. Check the live record and use refresh-owed. Do not repeat discharge.");
      process.exitCode = 1;
    }
  } else if (cmd === "refresh-owed") {
    console.log("Compiled Owed refreshed from active rows:", refreshOwed(BEINGS.alpha.out, () => alphaWakeView(db).lessons));
  } else if (cmd === "propose-pin") {
    if (!/^[0-9a-f-]{36}$/i.test(a || "") || !b) { console.log("usage: propose-pin <lesson-uuid> \"<why it matters, one line>\""); process.exit(2); }
    console.log(query(db, `SELECT ew_alpha.ew_propose_pin('${a}', '${esc(b)}')`)[0][0]);
  } else if (cmd === "lessons") {
    // D47: class + weight ride along so you can see where each rule loads; the compiled
    // wake file (state/compiled/alpha-lessons.md) is the loaded view, this is the store view.
    // D48: a pin (a person's word) and any pending pin request show on the line.
    const act = query(db, `SELECT m.id, coalesce(w.load_class, 'rule'), round(coalesce(w.weight, 0.3)::numeric, 2), m.summary, ${SNIPPET(300)},
  coalesce(replace(w.pinned_by, 'seat:', ''), ''), coalesce(left(replace(replace(w.pin_proposed, E'\\n', ' '), '|', '/'), 60), '')
FROM ew_alpha.agent_memories m LEFT JOIN ew_alpha.ew_lesson_weights w ON w.memory_id = m.id
WHERE m.can_use_as_instruction = true AND m.lifecycle_status = 'active' ORDER BY w.pinned_by NULLS LAST, w.load_class, w.weight DESC NULLS LAST, m.created_at`);
    const owed = query(db, `SELECT m.id, coalesce(w.owed_to, 'unnamed'), coalesce(w.due_at::date::text, 'no date'), m.summary
FROM ew_alpha.agent_memories m JOIN ew_alpha.ew_lesson_weights w ON w.memory_id = m.id
WHERE m.lifecycle_status = 'active' AND w.load_class = 'commitment' AND w.discharged_at IS NULL ORDER BY w.due_at NULLS LAST`);
    const pend = query(db, "SELECT count(*) FROM ew_alpha.agent_memories WHERE can_use_as_instruction = false AND lifecycle_status = 'active'")[0][0];
    if (!act.length) console.log("no instruction-grade lessons yet");
    else for (const r of act) console.log(`[${r[1]} | w ${r[2]}${r[5] ? ` | pinned by ${r[5]}` : ""}${r[6] ? ` | pin requested: ${r[6]}` : ""} | id ${String(r[0]).slice(0, 8)}] ${r[3]} :: ${r[4]}`);
    for (const r of owed) console.log(`OWED [id ${String(r[0]).slice(0, 8)} | to ${r[1]} | due ${r[2]}] ${r[3]}`);
    console.log(`(pending, not rules: ${pend})`);
  } else if (cmd === "day") {
    if (!a || !b) { console.log("usage: day \"<startISO>\" \"<endISO>\" (bounds from orient.mjs --diary-day, never own arithmetic)"); process.exit(2); }
    const rows = query(db, `SELECT id, source_type, created_at, coalesce(metadata->>'surface', ''), ${SNIPPET(2000)}
FROM ew_alpha.thoughts
WHERE source_type IN ('edgeweaver_episode', 'initiation')
  AND created_at >= '${esc(a)}' AND created_at < '${esc(b)}'
ORDER BY created_at`);
    if (!rows.length) console.log("no episodes in the window");
    else for (const r of rows) console.log(`[${r[0]} | ${(r[2] || "").slice(0, 16)} | ${r[1]}${r[3] ? ` | ${r[3]}` : ""}] ${r[4]}`);
  } else if (cmd === "write") {
    if (!NIGHT_CLASSES.includes(a) || !b) { console.log(`usage: write ${NIGHT_CLASSES.join("|")} "<content>" [run_id]`); process.exit(2); }
    if (a === "dream") {
      const today = query(db, `SELECT count(*) FROM ew_alpha.thoughts WHERE source_type = 'dream' AND created_at::date = CURRENT_DATE`)[0][0];
      if (Number(today) > 0) { console.log("refusing: a dream already exists tonight (one per night)"); process.exit(1); }
    }
    const meta = { era: "alive", audience: "seats", generation: 0 };
    if (a === "autobiography_draft") meta.provisional = true;
    if (c) meta.night_loop_run_id = c;
    const invocation = scheduledInvocation(c, process.env);
    if (invocation) meta.night_loop_invocation = invocation;
    query(db, `INSERT INTO ew_alpha.thoughts (content, source_type, importance, metadata)
VALUES ('${esc(b)}', '${esc(a)}', ${a === "dream" ? 2 : 4}, '${esc(JSON.stringify(meta))}'::jsonb)`);
    console.log(`${a} written${a === "dream" ? " (fiction class, excluded from factual recall)" : ""}`);
  } else if (cmd === "corpus") {
    for (const r of query(db, `SELECT source_type, created_at, ${SNIPPET(300)} FROM ew_alpha.pm_corpus WHERE content ILIKE '%${esc(a || "")}%' ORDER BY created_at DESC LIMIT 6`))
      console.log(`[library | ${r[0]}] ${r[2]}`);
  } else {
    console.log("usage: recall|last|write-episode|write-initiation|write-lesson|review|sources|loaded|dream|commitment|integrate|dispute|reclass|discharge|propose-pin|lessons|corpus|day|write");
    process.exit(2);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
