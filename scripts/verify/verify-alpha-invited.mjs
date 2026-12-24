import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openInvitedRehearsal } from "../ops/alpha-invited.mjs";

const job = {
  seatRef: "fixture-seat", promiseRef: "fixture-promise", sourceRef: "fixture-source",
  draftRef: "fixture-draft", grantRef: "fixture-grant",
};
const principal = "fixture-recipient";
const text = "The synthetic promised work is ready.";
const route = { kind: "private", chatRef: "fixture-chat", topicRef: null };

function evidence(queued = job) {
  return {
    member: { active: true, seatRef: queued.seatRef, principal },
    promise: {
      ref: queued.promiseRef, recipientSeatRef: queued.seatRef, sourceRef: queued.sourceRef,
      sourceVerified: true, status: "open", lastOutcome: "unsent", dueAt: "2026-12-24T20:00:00Z",
      choice: { by: "alpha", decision: "send", purpose: "keep-promise", draftRef: queued.draftRef, route, text },
    },
    consent: {
      ref: queued.grantRef, by: principal, seatRef: queued.seatRef, purpose: "keep-promise", route,
      startsAt: "2026-12-24T12:00:00Z", expiresAt: "2026-12-27T12:00:00Z",
      quietHours: { start: "21:00", end: "08:00" },
    },
    contact: { by: principal, decision: "opt-in", grantRef: queued.grantRef },
    audience: {
      route, draftRef: queued.draftRef, privateFactExcluded: true,
      actualPrincipals: [principal], approvedPrincipals: [principal],
    },
  };
}

function scenario(run) {
  const directory = mkdtempSync(join(tmpdir(), "alpha-invited-"));
  const ledgerPath = join(directory, "attempts.db");
  const options = {
    ledgerPath,
    readCurrent: evidence,
    clock: () => Date.parse("2026-12-25T00:59:59Z"),
  };
  const instances = [];
  const sends = [];
  const mockTransport = (payload) => {
    sends.push(payload);
    return { status: "confirmed", receiptRef: "fixture-receipt" };
  };
  function open(overrides) {
    const runner = openInvitedRehearsal({ ...options, mockTransport, ...overrides });
    instances.push(runner);
    return runner;
  }
  try {
    run({ open, sends, ledgerPath, mockTransport });
  } finally {
    instances.forEach((runner) => runner.close());
    rmSync(directory, { recursive: true, force: true });
  }
}

const enabled = { readRehearsalSwitch: () => true };

function expectHeld(result, reason) {
  assert.deepEqual(result, { status: "held", reason });
}

function expectConfirmed(result, queued = job) {
  assert.deepEqual(result, { status: "confirmed", scopedRef: queued.draftRef });
}

scenario(({ open, sends }) => {
  expectHeld(open().runDue(job), "disabled");
  assert.equal(sends.length, 0);
});

const denied = [
  ["member", { active: false }, "seat-unverified"],
  ["consent", undefined, "consent-unverified-or-expired"],
  ["consent", { by: "fixture-operator" }, "consent-unverified-or-expired"],
  ["consent", { purpose: "agreed-practice" }, "consent-unverified-or-expired"],
  ["consent", { expiresAt: "2026-12-25T00:59:59Z" }, "consent-unverified-or-expired"],
  ["consent", { expiresAt: "2026-12-32T12:00:00Z" }, "consent-unverified-or-expired"],
  ["consent", { quietHours: undefined }, "quiet-hours-or-unverified"],
  ["contact", undefined, "contact-suspended-or-unverified"],
  ["contact", { decision: "not-now" }, "contact-suspended-or-unverified"],
  ["contact", { decision: "stop" }, "contact-suspended-or-unverified"],
  ["contact", { grantRef: "fixture-new-grant" }, "contact-suspended-or-unverified"],
  ["promise", { sourceVerified: false }, "promise-unverified-or-not-due"],
  ["promise", { sourceRef: "different-source" }, "promise-unverified-or-not-due"],
  ["promise", { lastOutcome: "kept" }, "promise-unverified-or-not-due"],
  ["promise", { dueAt: "2026-12-25T01:00:00Z" }, "promise-unverified-or-not-due"],
  ["promise", { choice: { decision: "pass" } }, "alpha-choice-unverified"],
  ["audience", { actualPrincipals: [principal, "unexpected-reader"] }, "destination-or-audience-unverified"],
  ["audience", { privateFactExcluded: false }, "destination-or-audience-unverified"],
];
for (const [field, override, reason] of denied) {
  scenario(({ open, sends }) => {
    const current = evidence();
    current[field] = override && { ...current[field], ...override };
    expectHeld(open({ ...enabled, readCurrent: () => current }).runDue(job), reason);
    assert.equal(sends.length, 0);
  });
}

scenario(({ open, sends }) => {
  const current = evidence();
  current.contact.decision = "stop";
  const runner = open({ ...enabled, readCurrent: () => current });
  expectHeld(runner.runDue(job), "contact-suspended-or-unverified");

  const reopted = { ...job, grantRef: "fixture-new-grant" };
  current.consent.ref = reopted.grantRef;
  current.contact = { by: principal, decision: "opt-in", grantRef: reopted.grantRef };
  expectHeld(runner.runDue(job), "consent-unverified-or-expired");
  expectConfirmed(runner.runDue(reopted), reopted);
  assert.equal(sends.length, 1);
});

scenario(({ open, sends }) => {
  const current = evidence();
  const topic = { kind: "circle-topic", chatRef: "fixture-circle", topicRef: "fixture-topic" };
  current.promise.choice.route = topic;
  current.consent.route = topic;
  current.audience = {
    ...current.audience, route: topic, lastSharedTopic: { ...topic, topicRef: "wrong-topic" },
    actualPrincipals: [principal, "other-fixture-seat"],
    approvedPrincipals: [principal, "other-fixture-seat"],
  };
  const runner = open({ ...enabled, readCurrent: () => current });
  expectHeld(runner.runDue(job), "destination-or-audience-unverified");
  current.audience.lastSharedTopic = topic;
  expectConfirmed(runner.runDue(job));
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].route, topic);
});

scenario(({ open, sends }) => {
  let checks = 0;
  const runner = open({
    ...enabled,
    readCurrent: () => {
      const current = evidence();
      if (++checks === 2) current.contact.decision = "stop";
      return current;
    },
  });
  expectHeld(runner.runDue(job), "contact-suspended-or-unverified");
  assert.equal(sends.length, 0);
});

scenario(({ open, sends }) => {
  let checks = 0;
  const runner = open({ readRehearsalSwitch: () => ++checks === 1 });
  expectHeld(runner.runDue(job), "disabled");
  assert.equal(sends.length, 0);
});

scenario(({ open, sends }) => {
  const clock = () => Date.parse("2026-12-25T02:00:00Z");
  expectHeld(open({ ...enabled, clock }).runDue(job), "quiet-hours-or-unverified");
  assert.equal(sends.length, 0);
});

scenario(({ open, sends, mockTransport, ledgerPath }) => {
  const secondJob = { ...job, promiseRef: "second-promise", draftRef: "second-draft" };
  let now = Date.parse("2026-12-25T04:59:59Z");
  const options = {
    ...enabled,
    clock: () => now,
    readCurrent: (queued) => {
      const current = evidence(queued);
      current.consent.quietHours = { none: true };
      return current;
    },
  };
  const restarted = open(options);
  const firstWake = open({
    ...options,
    mockTransport: (payload) => {
      // Separate database handle sees the durable reservation during transport.
      expectHeld(restarted.runDue(job), "prior-attempt");
      expectHeld(restarted.runDue(secondJob), "daily-limit");
      return mockTransport(payload);
    },
  });
  expectConfirmed(firstWake.runDue(job));
  expectHeld(restarted.runDue(secondJob), "daily-limit");
  now = Date.parse("2026-12-25T05:00:00Z");
  expectHeld(restarted.runDue(job), "prior-attempt");
  expectConfirmed(restarted.runDue(secondJob), secondJob);
  assert.deepEqual(sends[0], { route, text, mark: "started by me", scopedRef: job.draftRef });

  const db = new DatabaseSync(ledgerPath, { readOnly: true });
  try {
    const records = db.prepare(
      "SELECT eastern_day, mark, draft_ref, outcome, receipt_ref FROM attempts ORDER BY eastern_day",
    ).all();
    assert.deepEqual(records.map((record) => ({ ...record })), [
      { eastern_day: "2026-12-24", mark: "started by me", draft_ref: "fixture-draft",
        outcome: "confirmed", receipt_ref: "fixture-receipt" },
      { eastern_day: "2026-12-25", mark: "started by me", draft_ref: "second-draft",
        outcome: "confirmed", receipt_ref: "fixture-receipt" },
    ]);
  } finally {
    db.close();
  }
});

scenario(({ open, sends }) => {
  const options = {
    ...enabled,
    readCurrent: (queued) => {
      const current = evidence(queued);
      current.consent.quietHours = { none: true };
      return current;
    },
  };
  let reads = 0;
  const runner = open({
    ...options,
    clock: () => Date.parse(++reads === 1 ? "2026-12-25T04:59:59Z" : "2026-12-25T05:00:00Z"),
  });
  expectHeld(runner.runDue(job), "scope-or-day-changed");
  assert.equal(sends.length, 0);
  expectConfirmed(open(options).runDue(job));
});

for (const mockTransport of [
  () => ({ status: "confirmed" }),
  () => { throw new Error("synthetic transport failure"); },
]) {
  scenario(({ open, sends, ledgerPath }) => {
    const runner = open({ ...enabled, mockTransport });
    assert.deepEqual(runner.runDue(job), { status: "uncertain", scopedRef: job.draftRef });
    const database = new DatabaseSync(ledgerPath, { readOnly: true });
    try {
      assert.deepEqual({ ...database.prepare("SELECT outcome, receipt_ref FROM attempts").get() },
        { outcome: "uncertain", receipt_ref: null });
    } finally {
      database.close();
    }
    const nextWake = open(enabled);
    expectHeld(nextWake.runDue(job), "prior-attempt");
    const secondJob = { ...job, promiseRef: "second-promise", draftRef: "second-draft" };
    expectHeld(nextWake.runDue(secondJob), "daily-limit");
    assert.equal(sends.length, 0);
  });
}

console.log("Alpha invited delivery rehearsal passed (synthetic transport and ledger only).");
