// Offline proof through the same query adapter used by alpha-memory.mjs.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recallLines } from "../brainrooms/alpha-memory.mjs";
import { dischargeCommitment, readCommitment, readDream, refreshOwed, scheduledInvocation } from "../brainrooms/alpha-readers.mjs";
import { BEINGS, render } from "../lessons/lessons.mjs";

const id = "12345678-1234-4123-8123-123456789abc";
const prefix = id.slice(0, 8);
const otherId = "12345678-8888-4888-8888-123456789abc";
const dream = { classification: "fiction", dateET: "2026-12-23", recordedET: "2026-12-24T01:15:00",
  runId: "nl-2026-12-23", content: "dragon umbrella | synthetic\nAnother line." };
const open = {
  id, memory_type: "lesson", summary: "A synthetic commitment", content: "Agreed scope | fixture",
  lifecycle_status: "active", load_class: "commitment", created: "2026-12-21",
  due: "2026-12-24", recipient: "Fixture seat", discharged: null, discharge_note: null,
  last_move_reason: "reclassed to commitment", prefix_matches: 1,
};
const done = {
  ...open, discharged: "2026-12-24T09:15:00", discharge_note: "Verified with the fixture seat",
  last_move_reason: "discharged",
};
const asQueryRows = (...items) => items.map(item => JSON.stringify(item).split("|"));
const neverQuery = () => assert.fail("invalid input reached the query adapter");

test("latest, diary date and exact run explicitly read Alpha's stored fiction", () => {
  const selections = [
    ["latest", undefined, /ORDER BY created_at DESC, id DESC LIMIT 1/],
    ["date", "2026-12-23", /America\/New_York'\)::date::text\) = '2026-12-23'/],
    ["run", "nl-2026-12-23", /AND metadata->>'night_loop_run_id' = 'nl-2026-12-23'/],
  ];
  for (const [selector, value, filter] of selections) {
    const found = readDream(sql => {
      assert.match(sql, /FROM ew_alpha\.thoughts\s+WHERE source_type = 'dream'/);
      assert.match(sql, /SELECT 'fiction' AS classification/);
      assert.match(sql, filter);
      assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE)\b/);
      return asQueryRows(dream);
    }, selector, value);
    assert.deepEqual(found, dream);
  }
});

test("missing dream does not fall back and duplicate or invalid selectors fail closed", () => {
  let calls = 0;
  assert.equal(readDream(() => { calls++; return []; }, "date", "2026-12-22"), null);
  assert.equal(calls, 1);
  assert.throws(() => readDream(() => asQueryRows(dream, dream), "run", dream.runId), /Multiple saved dreams/);
  for (const input of [[undefined], ["latest", "extra"], ["date"], ["date", "2026-02-29"],
    ["date", "0000-01-01"], ["date", "2026-04-31"], ["run"], ["run", "x' OR true--"]]) {
    assert.throws(() => readDream(neverQuery, ...input), /usage: dream/);
  }
});

test("fiction-only phrases cannot appear in factual recall, including recent fallback", () => {
  const queries = [];
  const lines = recallLines("dragon umbrella", sql => {
    queries.push(sql);
    assert.match(sql, /source_type IN \(/);
    assert.doesNotMatch(sql, /'dream'/);
    return [];
  });
  assert.equal(queries.length, 3);
  assert.deepEqual(lines, ["No match (dragon, umbrella)"]);
});

test("lookup reconciles one full ID against a compiled list and the fresh Owed view", t => {
  const dir = mkdtempSync(join(tmpdir(), "alpha-readers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const compiled = join(dir, "alpha-lessons.md");
  const common = { confirmed: [], pending: [], disputed: [] };
  const now = new Date("2026-12-24T01:00:00Z");
  const snapshot = render({ ...common, commitments: [open] }, BEINGS.alpha, { now });
  writeFileSync(compiled, snapshot.lessons);
  const record = readCommitment(sql => {
    assert.match(sql, /FROM ew_alpha\.agent_memories m/);
    assert.match(sql, /LEFT JOIN ew_alpha\.ew_lesson_weights w ON w\.memory_id = m\.id/);
    assert.match(sql, new RegExp("WHERE m.id = '" + id + "'::uuid"));
    assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE)\b/);
    return asQueryRows(done);
  }, id.toUpperCase(), compiled);
  assert.equal(record.id, id);
  assert.equal(record.recordedOutcome, "discharged");
  assert.equal(record.dischargeNote, done.discharge_note);
  assert.equal(record.evidence, done.content);
  assert.equal(record.dueDate, done.due);
  assert.equal(record.recipient, done.recipient);
  assert.match(record.deliveryPermission, /Unverified/);
  assert.equal(record.liveOwed, false);
  assert.deepEqual(record.compiledOwed, { status: "listed by prefix", generatedAt: now.toISOString() });
  const refreshed = render({ ...common, commitments: [] }, BEINGS.alpha, { now, runtime: true });
  assert.ok(!refreshed.lessons.includes(prefix));
  assert.equal(refreshOwed(compiled, () => refreshed.lessons), 0);
  assert.equal(readCommitment(() => asQueryRows(done), prefix, compiled).compiledOwed.status, "absent");
  assert.throws(() => refreshOwed(compiled, () => "missing"), /one compiled/);
});

test("prefix lookup tests all candidate IDs before reporting a unique commitment", () => {
  const found = readCommitment(sql => {
    assert.match(sql, /WHERE left\(m\.id::text, 8\) = '12345678'\s+LIMIT 2/);
    assert.doesNotMatch(sql, /WHERE .*load_class/);
    return asQueryRows(open);
  }, prefix, "file-does-not-exist.md");
  assert.equal(found.id, id);
  assert.equal(found.liveOwed, true);
  assert.equal(found.compiledOwed.status, "unavailable");
  assert.throws(() => readCommitment(() => asQueryRows(open, { ...done, id: otherId, load_class: "knowledge" }),
    prefix, "file-does-not-exist.md"), /Ambiguous prefix/);
  assert.equal(readCommitment(() => [], prefix, "file-does-not-exist.md"), null);
  assert.equal(readCommitment(() => asQueryRows({ ...open, load_class: "knowledge" }), id, "file-does-not-exist.md"), null);
  for (const input of [undefined, "1234567", "12%45678", "------------------------------------"]) {
    assert.throws(() => readCommitment(neverQuery, input, "file-does-not-exist.md"), /eight-character prefix or full/);
  }
});

test("CLI discharge rechecks under a per-ID lock and calls the existing authority only", () => {
  assert.throws(() => dischargeCommitment(neverQuery, prefix), /lesson-uuid/);
  const status = dischargeCommitment(sql => {
    assert.match(sql, /BEGIN ISOLATION LEVEL READ COMMITTED;\nSELECT pg_advisory_xact_lock/);
    assert.match(sql, /hashtext\('ew_alpha\.discharge'\), hashtext\('12345678-1234-4123-8123-123456789abc'\)\);\nSELECT/);
    assert.match(sql, /WHEN w\.discharged_at IS NOT NULL[\s\S]+WHEN m.lifecycle_status = 'active' AND w.load_class = 'commitment'/);
    assert.match(sql, /THEN ew_alpha\.ew_discharge_commitment\(m\.id, E'Fixture''s \\\\ note'\)/);
    assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE)\b/);
    assert.match(sql, /COMMIT;$/);
    return [["BEGIN"], ...asQueryRows({ result: "already discharged 2026-12-24" }), ["COMMIT"]];
  }, id, "Fixture's \\ note");
  assert.equal(status, "already discharged 2026-12-24");
  assert.throws(() => dischargeCommitment(() => [], id), /no receipt/);
});

test("night invocation is stamped only on a matching scheduled run with a v4 UUID", () => {
  const env = {
    EDGEWEAVER_NIGHT_LOOP_ORIGIN: "scheduled",
    EDGEWEAVER_NIGHT_LOOP_RUN_ID: dream.runId,
    EDGEWEAVER_NIGHT_LOOP_INVOCATION: id,
  };
  assert.equal(scheduledInvocation(dream.runId, env), id);
  for (const value of [undefined, "", "nl-2026-12-22"]) assert.equal(scheduledInvocation(value, env), undefined);
  assert.equal(scheduledInvocation(dream.runId, { ...env, EDGEWEAVER_NIGHT_LOOP_ORIGIN: "manual" }), undefined);
  assert.equal(scheduledInvocation(dream.runId, { ...env, EDGEWEAVER_NIGHT_LOOP_INVOCATION: prefix }), undefined);
  assert.equal(scheduledInvocation(dream.runId, {
    ...env, EDGEWEAVER_NIGHT_LOOP_INVOCATION: id.replace("-4123-", "-1123-"),
  }), undefined);
});
