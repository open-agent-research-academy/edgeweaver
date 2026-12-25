import { closeSync, fsyncSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TYPES = ["dream", "diary"];
const RUN_ID = /^nl-\d{4}-\d{2}-\d{2}$/;
const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const THOUGHT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MAX_RUN_MS = 2 * 60 * 60 * 1000;
const MAX_HANDOFF_MS = 5 * 60 * 1000;

// Recognize leading CLI diagnostics, not arbitrary mentions of login in a night report.
export function modelAuthError(text) {
  return String(text ?? "").split(/\r?\n/).some((line) =>
    /^(?:(?:claude(?:\.exe)?\s*:\s*|Error:\s*)*)(?:Failed to authenticate: OAuth session expired|API Error:\s*401\b|HTTP(?: Error)?\s*401\b|(?:Not logged in|Please (?:run \/login|log in))\b|(?:OAuth (?:access )?token|Authentication (?:token|credentials?)).*\b(?:expired|invalid|revoked)\b|(?:authentication_error|invalid_grant)\b)/i.test(line.trim()));
}

export function verifyNightReport(reportText, cliExit) {
  let report;
  try { report = JSON.parse(reportText); } catch {
    // Native PowerShell may fold stderr startup warnings into the JSON stream.
    const lines = reportText.trim().split(/\r?\n/);
    const json = lines.filter(line => line.trim().startsWith("{"));
    if (json.length === 1 && json[0] === lines.at(-1) && !modelAuthError(reportText)) {
      try { report = JSON.parse(json[0]); } catch {}
    }
  }
  const diagnostic = report?.result ?? reportText;
  if (modelAuthError(diagnostic) || (report?.is_error === true && /\b(?:authentication_error|invalid_grant|401 Unauthorized)\b/i.test(diagnostic))) {
    return "auth-failed";
  }
  if (cliExit !== 0 || report?.type !== "result" || report.subtype !== "success" || report.is_error !== false
      || !Number.isInteger(report.num_turns) || report.num_turns < 1 || typeof report.result !== "string" || !report.result.trim()) {
    return "unverified";
  }
  return "model-ok";
}

export function scheduledNight({ origin, runId, invocation, started, ended }, now) {
  if (origin !== "scheduled" || !RUN_ID.test(runId) || !UUID_V4.test(invocation)
      || !ISO_UTC.test(started) || !ISO_UTC.test(ended)) return null;
  const first = Date.parse(started);
  const last = Date.parse(ended);
  if (!Number.isFinite(first) || !Number.isFinite(last) || now < last
      || now - last > MAX_HANDOFF_MS || last <= first || last - first > MAX_RUN_MS) return null;
  return { runId, invocation, started, ended };
}

export function nightLookup(type, proof) {
  if (!TYPES.includes(type) || !RUN_ID.test(proof.runId) || !UUID_V4.test(proof.invocation)
      || !ISO_UTC.test(proof.started) || !ISO_UTC.test(proof.ended)) throw new Error("invalid night lookup");
  // Count any records of the same type for this run, including older or ambiguous writes.
  // Content only leaves the database if it matches the scheduled launch and existing audience.
  return `SELECT id, CASE
  WHEN metadata->>'night_loop_invocation' = '${proof.invocation}' AND metadata->>'audience' = 'seats'
    AND created_at >= TIMESTAMPTZ '${proof.started}' AND created_at <= TIMESTAMPTZ '${proof.ended}'
  THEN replace(encode(convert_to(content, 'UTF8'), 'base64'), E'\\n', '')
  ELSE '' END
FROM ew_alpha.thoughts
WHERE source_type = '${type}' AND metadata->>'night_loop_run_id' = '${proof.runId}'
LIMIT 2`;
}

function reserve(file, row, now) {
  let fd;
  try {
    fd = openSync(file, "wx", 0o600);
    writeFileSync(fd, JSON.stringify({ ...row, attemptedAt: new Date(now()).toISOString() }));
    fsyncSync(fd);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function deliverNight({ proof, receiptDir, query, send, report, now = Date.now }) {
  mkdirSync(receiptDir, { recursive: true });
  let allSent = true;
  for (const type of TYPES) {
    const label = `${proof.runId} ${type}`;
    let rows;
    try {
      rows = await query(nightLookup(type, proof));
    } catch {
      report(`${label} held: output lookup failed`);
      allSent = false;
      continue;
    }
    const [thoughtId, encoded] = rows[0] ?? [];
    const content = encoded ? Buffer.from(encoded, "base64").toString("utf8") : "";
    if (rows.length !== 1 || !THOUGHT_ID.test(thoughtId) || !content.trim()) {
      report(`${label} held: expected one fresh matching output, found ${rows.length}`);
      allSent = false;
      continue;
    }

    // Exclusive, durable claim before the side effect. A crash, bad response or uncertain
    // delivery keeps the claim and requires reconciliation. Separate claims per output type.
    const attempt = join(receiptDir, `${proof.runId}.${type}.attempt`);
    const row = { runId: proof.runId, invocation: proof.invocation, type, thoughtId };
    try {
      reserve(attempt, row, now);
    } catch (error) {
      report(`${label} held: ${error.code === "EEXIST" ? "already attempted; check its receipt" : "cannot reserve delivery"}`);
      allSent = false;
      continue;
    }

    const title = type === "dream" ? `Alpha dreamed (${proof.runId}):` : `Alpha night loop (${proof.runId}) - diary:`;
    try {
      const { messageId } = await send(`${title}\n\n${content}`);
      if (!Number.isSafeInteger(messageId) || messageId <= 0) throw new Error("missing message receipt");
      reserve(join(receiptDir, `${proof.runId}.${type}.receipt`), { ...row, messageId }, now);
      report(`${label} delivered message_id=${messageId}`);
    } catch {
      report(`${label} held after attempt: inspect Telegram and reconcile without retrying`);
      allSent = false;
    }
  }
  return allSent;
}
