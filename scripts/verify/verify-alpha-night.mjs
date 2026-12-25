import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deliverNight, nightLookup, scheduledNight, verifyNightReport } from "../ops/alpha-night-delivery.mjs";
import { logEvidence, updateIncident } from "../ops/alpha-health-auth.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "alpha night fixture "));
const proof = {
  origin: "scheduled",
  runId: "nl-2026-12-23",
  invocation: "2becb317-b334-49d1-bda2-540ec5b1f101",
  started: "2026-12-24T09:15:00.000Z",
  ended: "2026-12-24T09:16:17.000Z",
};
const now = () => Date.parse("2026-12-24T09:16:32Z");
const authMessage = "API Error: 401 {\"error\":{\"type\":\"authentication_error\",\"message\":\"OAuth token has expired\"}}";
const successReport = JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 1, result: "Fixture complete." });
const thought = (id = "9683ab35-f597-4bc6-a9e9-d4ca0dab68df") => [id, Buffer.from("Fictional test output.").toString("base64")];

try {
  const valid = scheduledNight(proof, now());
  assert.ok(valid);
  assert.equal(scheduledNight({ ...proof, origin: "manual" }, now()), null);
  assert.equal(scheduledNight({ ...proof, runId: "nl-2026-12-23' --" }, now()), null);
  assert.equal(scheduledNight({ ...proof, invocation: "untrusted" }, now()), null);
  assert.equal(scheduledNight(proof, now() + 6 * 60_000), null);
  assert.equal(verifyNightReport(successReport, 0), "model-ok");
  assert.equal(verifyNightReport("Failed to authenticate: OAuth session expired and could not be refreshed", 0), "auth-failed");
  assert.equal(verifyNightReport("startup warning\n"+successReport, 0), "model-ok");
  assert.equal(verifyNightReport(successReport+"\n"+successReport, 0), "unverified");
  assert.equal(verifyNightReport(successReport, 1), "unverified");
  assert.equal(verifyNightReport('{"type":"result","subtype":"error_during_execution","is_error":true}', 0), "unverified");
  assert.equal(verifyNightReport(authMessage, 0), "auth-failed");
  assert.equal(verifyNightReport(JSON.stringify({ type: "result", is_error: true, result: authMessage }), 1), "auth-failed");

  const sql = nightLookup("dream", valid);
  assert.match(sql, /source_type = 'dream'/);
  assert.match(sql, /night_loop_run_id' = 'nl-2026-12-23'/);
  assert.ok(sql.includes(proof.invocation));
  assert.ok(sql.includes(proof.started) && sql.includes(proof.ended));
  assert.match(sql, /audience' = 'seats'/);
  assert.match(sql, /LIMIT 2/);
  assert.throws(() => nightLookup("dream'--", valid));

  const logs = [];
  const sends = [];
  const options = {
    proof: valid, receiptDir: join(root, "receipts"), now,
    report: (line) => logs.push(line),
    send: async (text) => { sends.push(text); return { messageId: sends.length }; },
  };
  const typeOf = (sql) => sql.includes("source_type = 'dream'") ? "dream" : "diary";
  assert.equal(await deliverNight({ ...options, query: (sql) => typeOf(sql) === "dream" ? [thought()] : [["stale", ""]] }), false);
  assert.equal(sends.length, 1);
  assert.equal(JSON.parse(readFileSync(join(options.receiptDir, `${proof.runId}.dream.receipt`), "utf8")).messageId, 1);
  assert.match(logs.join("\n"), /diary held/);
  assert.equal(await deliverNight({
    ...options,
    query: (sql) => typeOf(sql) === "dream" ? [thought(), thought()] : [thought()],
    send: async () => { throw new Error("ambiguous send"); },
  }), false);
  assert.match(logs.join("\n"), /held after attempt: inspect Telegram/);
  assert.equal(await deliverNight({ ...options, query: () => [thought()] }), false);
  assert.equal(sends.length, 1);
  assert.equal(await deliverNight({ ...options, receiptDir: join(root, "missing"), query: () => [] }), false);

  const failure = "2026-12-24T04:40:05";
  const service = "genesis-hourly";
  const prior = { incident: null, lastSuccess: "2026-12-23T20:40:00.000Z" };
  const authEvents = logEvidence(service, { text: `${authMessage}\n${failure} hourly waking exit=0\n`, mtimeMs: now() });
  const first = updateIncident(service, authEvents, prior, now() + 60 * 60_000);
  assert.match(first.messages[0], /genesis-hourly model sign-in failed.*last successful run/);
  assert.ok(first.status.incident);
  const held = logEvidence(service, { text: "2026-12-24T05:40:00 skipped: consolidation hour\n", mtimeMs: now() });
  assert.equal(updateIncident(service, held, first.status, now() + 90 * 60_000).messages.length, 0);
  const duplicate = updateIncident(service, authEvents, first.status, now() + 60 * 60_000);
  assert.equal(duplicate.messages.length, 0);
  const wake = "2026-12-24T06:40:20";
  const pulseAt = Date.parse(wake) - 1000;
  const recoveryEvents = logEvidence(service, { text: `${wake} hourly waking exit=0\n`, mtimeMs: pulseAt, pulseAt });
  const recovery = updateIncident(service, recoveryEvents, first.status, pulseAt + 6000);
  assert.match(recovery.messages[0], /model sign-in recovered/);
  assert.equal(recovery.status.incident, null);
  const oldReceipt = logEvidence("alpha-night", { text: `${authMessage}\nsent message_id=123 topic=456\n`, mtimeMs: now() });
  assert.deepEqual(oldReceipt, [{ kind: "failure", at: now(), estimated: true }]);
  const legacy = { text: authMessage + "\nsent message_id=123\nlater night\n", mtimeMs: now() };
  assert.deepEqual(logEvidence("genesis-night", { ...legacy, appended: "" }), []);
  assert.deepEqual(logEvidence("alpha-night", { ...legacy, appended: "later night\n" }), []);
  assert.equal(logEvidence("genesis-night", { ...legacy, appended: authMessage }).length, 1);

  // Rehearse the tracked scheduler's actual action, substituting only the fixture
  // installation path. Local stubs replace orientation and Claude. The real sender
  // verifies the model envelope and exits before opening any credential or DB.
  if (process.platform === "win32") {
    for (const name of ["scripts/ops", "scripts/brains", "scripts/waking", "bin"]) mkdirSync(join(root, name), { recursive: true });
    for (const name of ["runtime-git.ps1", "alpha-night-run.ps1", "send-telegram-alpha.mjs", "alpha-night-delivery.mjs", "alpha-health-auth.mjs"]) {
      copyFileSync(join(repo, "scripts/ops", name), join(root, "scripts/ops", name));
    }
    writeFileSync(join(root, "scripts/brains/db.mjs"), 'export function query() { throw Error("fixture DB called"); }');
    writeFileSync(join(root, "scripts/waking/orient.mjs"), `
      if (process.argv.slice(2).join(" ") !== "--diary-day --being alpha") process.exit(2);
      console.log("run-id: nl-2026-12-23");
    `);
    writeFileSync(join(root, "bin/claude.ps1"), `
      if ($env:EDGEWEAVER_NIGHT_LOOP_ORIGIN -ne 'scheduled' -or $env:EDGEWEAVER_NIGHT_LOOP_RUN_ID -ne 'nl-2026-12-23' -or $env:EDGEWEAVER_NIGHT_LOOP_INVOCATION -notmatch '^[0-9a-f-]{36}$' -or ($args -join ' ') -ne '-p /night-loop-lite-alpha --model claude-sonnet-5 --output-format json') { exit 2 }
      Start-Sleep -Milliseconds 100
      if ($env:FIXTURE_AUTH_FAILURE -eq '1') {
        Write-Output '${authMessage}'
        exit 0
      }
      Write-Output '${successReport}'
      exit 0
    `);
    const task = readFileSync(join(repo, "tasks/edgeweaver-alpha-night-loop.xml"), "utf8");
    const command = task.match(/<Command>([^<]+)<\/Command>/)[1];
    const action = task.match(/<Arguments>([^<]+)<\/Arguments>/)[1];
    assert.match(task, /<Settings>\s*<Enabled>false<\/Enabled>/);
    assert.match(task, /<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/);
    assert.match(action, /^-NoProfile -ExecutionPolicy Bypass -File ".*\\alpha-night-run\.ps1"$/);
    const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "scripts/ops/alpha-night-run.ps1"), "-HoldDelivery"];
    const env = { ...process.env, PATH: `${join(root, "bin")};${process.env.PATH}` };
    const run = (failed) => spawnSync(command, args, { env: { ...env, FIXTURE_AUTH_FAILURE: String(failed) }, encoding: "utf8" });
    const failed = run(1);
    assert.equal(failed.status, 1, failed.stderr);
    const monitor = () => spawnSync(process.execPath, [join(root, "scripts/ops/alpha-health-auth.mjs")], { encoding: "utf8" });
    const outage = monitor();
    assert.equal(outage.status, 0, outage.stdout);
    assert.match(outage.stdout, /alpha-night model sign-in failed; last successful run unknown/);
    assert.equal(monitor().stdout, "");
    const succeeded = run(0);
    assert.equal(succeeded.status, 0, succeeded.stderr);
    const log = readFileSync(join(root, "logs", "alpha-night.log"), "utf8");
    assert.match(log, /nl-2026-12-23 auth-failed/);
    assert.match(log, /nl-2026-12-23 model-ok/);
    assert.match(log, /held: delivery disabled by task action/);
    assert.doesNotMatch(log, /OAuth token|Fixture complete|message_id/);
    assert.match(monitor().stdout, /alpha-night model sign-in recovered/);
    assert.equal(monitor().stdout, "");

    // Legacy task invocations also hold before looking for credentials.
    const old = spawnSync(process.execPath, [join(root, "scripts/ops/send-telegram-alpha.mjs"), "--dream"], { encoding: "utf8" });
    assert.equal(old.status, 1);
    assert.match(old.stdout, /held: scheduled invocation evidence required/);
  }
  console.log("PASS Alpha night: invocation, independent receipts, auth diagnostics and no-send scheduler rehearsal");
} finally {
  rmSync(root, { recursive: true, force: true });
}
