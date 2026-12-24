// Offline only. Synthetic rows use the same four columns as db.query().
import { alphaRecallEvidence } from "../test-mode/being-memory.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { recallLines, recallSql, recallWords } from "../brainrooms/alpha-memory.mjs";

const memory = [["diary", "2026-12-01 12:30", "pre_birth", "PM article"]];
function simulate(q, ...responses) {
  const queries = [];
  const lines = recallLines(q, sql => {
    queries.push(sql);
    assert.match(sql, /FROM ew_alpha\.thoughts/);
    assert.doesNotMatch(sql, /'dream'/);
    return responses.shift();
  });
  assert.equal(responses.length, 0);
  return { lines, queries };
}

test("short terms survive conversational framing and repetition", () => {
  assert.deepEqual(recallWords("Can you please tell me what we talked about when Jo said PM article? PM"), ["jo", "pm", "article"]);
  assert.deepEqual(recallWords("É 中 42"), ["é", "中", "42"]);
  assert.deepEqual(recallWords("it"), ["it"]);
  assert.deepEqual(recallWords("one two three four five six seven eight nine ten"),
    ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]);
  const sql = recallSql("PM O'Brien a_b");
  assert.ok(sql.includes("ARRAY['pm', 'o''brien', 'a_b']"));
  assert.ok(sql.includes("'\\m' || term || '\\M'"));
  assert.doesNotMatch(sql, /ILIKE/);
});

test("short searches permit literal fragments and favor standalone words", () => {
  const short = recallSql("PM");
  assert.ok(short.includes("strpos(lower(content), 'pm')"));
  assert.ok(short.includes("ORDER BY (content ~* '\\mpm\\M')::int DESC"));
  for (const q of ["a%", "_a", "\\a"]) {
    const sql = recallSql(q);
    assert.ok(sql.includes("strpos(lower(content), '" + q + "')"));
    assert.doesNotMatch(sql, /ILIKE|~\*/);
  }
});

test("missing or punctuation-only input never queries the room", () => {
  for (const q of [undefined, "", "   ", "%_\\", "'--"]) {
    assert.throws(() => recallSql(q), /needs a word/);
    assert.deepEqual(simulate(q).queries, []);
  }
});

test("all terms rank by proximity and frequency, with excerpts near the hit", () => {
  const { lines, queries } = simulate("PM article", memory);
  assert.match(lines[0], /^All terms matched/);
  assert.match(lines[1], /^\[.*interpretation.*era: pre_birth\] PM article$/);
  assert.match(queries[0], /hits = 2/);
  assert.match(queries[0], /hits DESC, nearby DESC, span ASC, occurrences DESC, created_at DESC LIMIT 8/);
  assert.match(queries[0], /substr\(content, greatest\(1, first_hit - 100\), 400\)/);
});

test("partial matches remain bracketed, recent-only fallback cannot masquerade as a hit", () => {
  const partial = simulate("PM rain", [], memory);
  assert.match(partial.queries[1], /hits > 0/);
  assert.match(partial.lines[0], /^Partial matches only/);
  assert.match(partial.lines[1], /^\[/);
  assert.match(alphaRecallEvidence(partial.lines.join("\n")), /^- Partial match: \[/);
  const recent = simulate("Jo", [], memory);
  assert.match(recent.queries[1], /ORDER BY created_at DESC LIMIT 8/);
  assert.match(recent.lines[0], /^No match/);
  assert.match(recent.lines[1], /^Recent only/);
  assert.equal(alphaRecallEvidence(recent.lines.join("\n")), "");
  assert.equal(recent.lines.some(l => l.startsWith("[")), false);
});
