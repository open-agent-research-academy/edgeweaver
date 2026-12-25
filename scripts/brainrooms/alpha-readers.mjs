import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const PREFIX = /^[a-f0-9]{8}$/i;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const RUN_ID = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;
const DREAM_USAGE = "usage: dream latest | dream date <YYYY-MM-DD> | dream run <run-id>";

const readJson = rows => rows.map(row => JSON.parse(row.join("|")));

function validDay(value) {
  if (!ISO_DAY.test(value ?? "") || value.startsWith("0000")) return false;
  const day = new Date(value);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

export function scheduledInvocation(runId, env) {
  const invocation = env.EDGEWEAVER_NIGHT_LOOP_INVOCATION;
  if (env.EDGEWEAVER_NIGHT_LOOP_ORIGIN === "scheduled" && runId &&
      runId === env.EDGEWEAVER_NIGHT_LOOP_RUN_ID && UUID_V4.test(invocation ?? "")) return invocation;
  return undefined;
}

export function readDream(run, mode, value) {
  if (!(mode === "latest" && value === undefined) &&
      !(mode === "date" && validDay(value)) &&
      !(mode === "run" && RUN_ID.test(value ?? ""))) throw new Error(DREAM_USAGE);

  // The standard run tag identifies the diary day. Older rows without that
  // tag are date-searchable by their Eastern recording date.
  const date = "COALESCE(substring(metadata->>'night_loop_run_id' from '^nl-([0-9]{4}-[0-9]{2}-[0-9]{2})$'), (created_at AT TIME ZONE 'America/New_York')::date::text)";
  const filter = mode === "date" ? "AND " + date + " = '" + value + "'"
    : mode === "run" ? "AND metadata->>'night_loop_run_id' = '" + value + "'" : "";
  const rows = readJson(run([
    "SELECT row_to_json(d) FROM (",
    "  SELECT 'fiction' AS classification, " + date + ' AS "dateET",',
    '         created_at AT TIME ZONE \'America/New_York\' AS "recordedET",',
    '         metadata->>\'night_loop_run_id\' AS "runId", content',
    "  FROM ew_alpha.thoughts",
    "  WHERE source_type = 'dream' " + filter,
    "  ORDER BY created_at DESC, id DESC LIMIT " + (mode === "latest" ? "1" : "2"),
    ") d",
  ].join("\n")));
  if (rows.length > 1) throw new Error("Multiple saved dreams match this selection. The record needs review before choosing one.");
  return rows[0] ?? null;
}

// Preserve operator-only sections and the nightly pass report. Never promote
// the runtime view to the whole compiled file or write anything to memory.
export function refreshOwed(path, load) {
  const before = readFileSync(path, "utf8");
  const live = load();
  const section = /^## Owed \([^\r\n]*\)\r?\n[\s\S]*?(?=^## )/gm;
  const [old, extra] = before.match(section) ?? [];
  const [fresh, duplicate] = live.match(section) ?? [];
  const stamp = live.match(/^Generated (\S+)\. Build artifact/m)?.[1];
  if (!old || extra || !fresh || duplicate || !stamp || !Number.isFinite(Date.parse(stamp)))
    throw Error("Could not identify one compiled Owed section.");
  const updated = before.replace(old, () => fresh.replace(/\r?\n/, line => line + "Owed refreshed " + stamp + line));
  const temp = path + "." + process.pid + ".tmp";
  writeFileSync(temp, updated, { flag: "wx" });
  try {
    if (readFileSync(path, "utf8") !== before) throw Error("Compiled file changed during refresh.");
    renameSync(temp, path);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
  return (fresh.match(/^- \[id /gm) ?? []).length;
}

function compiledOwed(path, prefix, prefixMatches) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { status: "unavailable", generatedAt: null };
  }
  const owedSection = text.split(/^## Owed \([^\r\n]*\)\r?$/m)[1]?.split(/^## /m)[0];
  const generatedAt = owedSection?.match(/^Owed refreshed (\S+)/m)?.[1] ?? text.match(/^Generated (\S+)\. Build artifact/m)?.[1] ?? null;
  if (owedSection === undefined) return { status: "unavailable", generatedAt };
  const listed = owedSection.split(/\r?\n/).some(line => line.startsWith("- [id " + prefix + " |"));
  const status = listed ? (prefixMatches > 1 ? "ambiguous prefix" : "listed by prefix") : "absent";
  return { status, generatedAt };
}

export function readCommitment(run, input, compiledPath) {
  if (!UUID.test(input ?? "") && !PREFIX.test(input ?? "")) {
    throw new Error("commitment needs an eight-character prefix or full lesson UUID");
  }
  const id = input.toLowerCase();
  const prefix = id.slice(0, 8);
  const filter = id.length === 8 ? "left(m.id::text, 8) = '" + id + "'" : "m.id = '" + id + "'::uuid";
  // Check whether the prefix is unique before considering class or lifecycle.
  // A stale Owed entry can share a prefix with a reclassified or resolved row.
  const rows = readJson(run([
    "SELECT row_to_json(c) FROM (",
    "  SELECT m.id, m.memory_type, m.summary, m.content, m.lifecycle_status, w.load_class,",
    "         (m.created_at AT TIME ZONE 'America/New_York')::date::text AS created,",
    "         w.due_at::date::text AS due, w.owed_to AS recipient,",
    "         w.discharged_at AT TIME ZONE 'America/New_York' AS discharged,",
    "         w.discharge_note, w.last_move_reason,",
    "         (SELECT count(*) FROM ew_alpha.agent_memories a",
    "          WHERE left(a.id::text, 8) = '" + prefix + "') AS prefix_matches",
    "  FROM ew_alpha.agent_memories m",
    "  LEFT JOIN ew_alpha.ew_lesson_weights w ON w.memory_id = m.id",
    "  WHERE " + filter,
    "  LIMIT 2",
    ") c",
  ].join("\n")));
  if (rows.length > 1) throw new Error("Ambiguous prefix. Use the full commitment UUID.");
  const item = rows[0];
  if (!item || item.memory_type !== "lesson" || (item.load_class !== "commitment" && !item.discharged)) return null;

  const liveOwed = item.lifecycle_status === "active" && item.load_class === "commitment" && !item.discharged;
  return {
    id: item.id,
    summary: item.summary,
    evidence: item.content,
    createdDateET: item.created,
    // Match the existing Owed view's calendar-date representation.
    dueDate: item.due,
    recipient: item.recipient,
    lifecycle: item.lifecycle_status,
    class: item.load_class,
    lastRecordedMove: item.last_move_reason,
    recordedOutcome: item.discharged ? "discharged" : liveOwed ? "open" : "inactive",
    dischargedAtET: item.discharged,
    dischargeNote: item.discharge_note,
    deliveryPermission: "Unverified by this record. Check the recipient's agreement and the permitted route separately.",
    liveOwed,
    compiledOwed: compiledOwed(compiledPath, prefix, item.prefix_matches),
  };
}

export function dischargeCommitment(run, input, note) {
  if (!UUID.test(input ?? "")) throw new Error('usage: discharge <lesson-uuid> ["<how it was kept, one line>"]');
  const id = input.toLowerCase();
  const arg = note ? ", E'" + note.replace(/\\/g, "\\\\").replace(/'/g, "''") + "'" : "";
  // A transaction-scoped lock serializes CLI discharges for one UUID. The live
  // recheck is a separate statement after the lock, so it sees a prior CLI commit.
  // The existing definer function remains the only write path used here.
  const rows = run([
    "BEGIN ISOLATION LEVEL READ COMMITTED;",
    "SELECT pg_advisory_xact_lock(hashtext('ew_alpha.discharge'), hashtext('" + id + "'));",
    "SELECT row_to_json(r) FROM (SELECT COALESCE((",
    "  SELECT CASE WHEN w.discharged_at IS NOT NULL",
    "              THEN 'already discharged ' || to_char(w.discharged_at AT TIME ZONE 'America/New_York', 'YYYY-MM-DD')",
    "              WHEN m.lifecycle_status = 'active' AND w.load_class = 'commitment'",
    "              THEN ew_alpha.ew_discharge_commitment(m.id" + arg + ")",
    "              ELSE 'refused: not a live open commitment' END",
    "  FROM ew_alpha.agent_memories m JOIN ew_alpha.ew_lesson_weights w ON w.memory_id = m.id",
    "  WHERE m.id = '" + id + "'::uuid AND m.memory_type = 'lesson'",
    "), 'refused: no matching commitment') AS result) r;",
    "COMMIT;",
  ].join("\n"));
  const [receipt] = readJson(rows.filter(row => row[0].startsWith("{")));
  if (!receipt) throw new Error("Discharge returned no receipt. Check the live record before trying again.");
  return receipt.result;
}
