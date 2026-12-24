import { DatabaseSync } from "node:sqlite";

const PURPOSE = "keep-promise";
const INITIATION = "started by me";
const REF = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;
const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const eastern = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function isRef(value) {
  return typeof value === "string" && REF.test(value);
}

function utcMillis(value) {
  if (typeof value !== "string" || !UTC.test(value)) return NaN;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return NaN;
  const normalized = value.length === 20 ? value.replace("Z", ".000Z") : value;
  return date.toISOString() === normalized ? date.getTime() : NaN;
}

function easternParts(now) {
  const { year, month, day, hour, minute } = Object.fromEntries(
    eastern.formatToParts(now).map(({ type, value }) => [type, value]),
  );
  return { day: [year, month, day].join("-"), time: [hour, minute].join(":") };
}

function outsideQuietHours(hours, time) {
  if (hours?.none === true) return hours.start === undefined && hours.end === undefined;
  const { start, end } = hours ?? {};
  if (typeof start !== "string" || typeof end !== "string" ||
      !HHMM.test(start) || !HHMM.test(end) || start === end) return false;
  const quiet = start < end ? time >= start && time < end : time >= start || time < end;
  return !quiet;
}

function sameRoute(a, b) {
  return isRef(a?.chatRef) && a.chatRef === b?.chatRef &&
    a.kind === b.kind && a.topicRef === b.topicRef;
}

function matchingAudience(actual, approved) {
  if (!Array.isArray(actual) || !Array.isArray(approved) || !actual.length) return false;
  const actualSet = new Set(actual);
  const approvedSet = new Set(approved);
  return actual.every(isRef) && approved.every(isRef) &&
    actualSet.size === actual.length && approvedSet.size === approved.length &&
    actualSet.size === approvedSet.size && actual.every((person) => approvedSet.has(person));
}

function audienceAllowed(scope, draftRef, principal, route) {
  if (scope?.draftRef !== draftRef || scope.privateFactExcluded !== true ||
      !sameRoute(route, scope.route) ||
      !matchingAudience(scope.actualPrincipals, scope.approvedPrincipals) ||
      !scope.actualPrincipals.includes(principal)) return false;

  if (route.kind === "private") {
    return route.topicRef === null && scope.actualPrincipals.length === 1;
  }
  return route.kind === "circle-topic" && isRef(route.topicRef) && route.topicRef !== "general" &&
    sameRoute(route, scope.lastSharedTopic);
}

function checkCurrent(job, current, now) {
  if (!Number.isFinite(now)) return { hold: "clock-unverified" };
  const local = easternParts(now);
  const { member, promise, consent, contact, audience } = current ?? {};
  if (member?.active !== true || member.seatRef !== job.seatRef || !isRef(member.principal)) {
    return { hold: "seat-unverified" };
  }
  if (promise?.ref !== job.promiseRef || promise.recipientSeatRef !== job.seatRef ||
      promise.status !== "open" || promise.lastOutcome !== "unsent" ||
      promise.sourceRef !== job.sourceRef || promise.sourceVerified !== true ||
      !(utcMillis(promise.dueAt) <= now)) {
    return { hold: "promise-unverified-or-not-due" };
  }
  const { choice } = promise;
  if (choice?.by !== "alpha" || choice.decision !== "send" || choice.draftRef !== job.draftRef ||
      choice.purpose !== PURPOSE || typeof choice.text !== "string" || !choice.text.trim()) {
    return { hold: "alpha-choice-unverified" };
  }

  if (consent?.ref !== job.grantRef || consent.by !== member.principal ||
      consent.seatRef !== job.seatRef || consent.purpose !== PURPOSE ||
      !(utcMillis(consent.startsAt) <= now && now < utcMillis(consent.expiresAt))) {
    return { hold: "consent-unverified-or-expired" };
  }
  // The authority supplies the latest authenticated contact decision for the seat.
  // A missing/unknown state or a replacement grant invalidates this queued job.
  if (contact?.decision !== "opt-in" || contact.by !== member.principal ||
      contact.grantRef !== job.grantRef) {
    return { hold: "contact-suspended-or-unverified" };
  }
  if (!outsideQuietHours(consent.quietHours, local.time)) return { hold: "quiet-hours-or-unverified" };

  const { route } = choice;
  if (!sameRoute(route, consent.route) || !audienceAllowed(audience, job.draftRef, member.principal, route)) {
    return { hold: "destination-or-audience-unverified" };
  }
  return { day: local.day, route, text: choice.text };
}

function held(reason) {
  return { status: "held", reason };
}

/**
 * Local rehearsal only. The calling harness supplies synthetic current evidence and a synchronous
 * transport double. There is no scheduler registration, event reader or network adapter.
 */
export function openInvitedRehearsal({
  ledgerPath, readCurrent, mockTransport, readRehearsalSwitch = () => false, clock = Date.now,
}) {
  const db = new DatabaseSync(ledgerPath);
  db.exec(
    "PRAGMA synchronous = FULL;" +
    "CREATE TABLE IF NOT EXISTS attempts (" +
    "  promise_ref TEXT PRIMARY KEY, seat_ref TEXT NOT NULL, eastern_day TEXT NOT NULL," +
    "  draft_ref TEXT NOT NULL, attempted_at TEXT NOT NULL, mark TEXT NOT NULL," +
    "  outcome TEXT NOT NULL, receipt_ref TEXT, UNIQUE (seat_ref, eastern_day)" +
    ");",
  );
  const reserve = db.prepare(
    "INSERT OR IGNORE INTO attempts VALUES (?, ?, ?, ?, ?, ?, 'reserved', NULL)",
  );
  const existing = db.prepare("SELECT outcome FROM attempts WHERE promise_ref = ?");
  const finish = db.prepare("UPDATE attempts SET outcome = ?, receipt_ref = ? WHERE promise_ref = ?");
  const cancel = db.prepare("DELETE FROM attempts WHERE promise_ref = ? AND outcome = 'reserved'");

  function review(job) {
    if (readRehearsalSwitch() !== true) return { hold: "disabled" };
    const current = readCurrent(job);
    const now = clock();
    return { ...checkCurrent(job, current, now), now };
  }

  function runDue(job) {
    if (!["seatRef", "promiseRef", "sourceRef", "draftRef", "grantRef"].every((key) => isRef(job?.[key]))) {
      return held("job-unverified");
    }
    // Persist both budget and promise reservations before possible transport. A crash
    // leaves the reservation in place, including when the receipt cannot be written.
    let first;
    try {
      first = review(job);
      if (first.hold) return held(first.hold);
      const claim = reserve.run(
        job.promiseRef, job.seatRef, first.day, job.draftRef, new Date(first.now).toISOString(), INITIATION,
      );
      if (claim.changes !== 1) return held(existing.get(job.promiseRef) ? "prior-attempt" : "daily-limit");
    } catch {
      return held("authority-or-ledger-unavailable");
    }

    let latest;
    try {
      latest = review(job);
      if (latest.hold || latest.day !== first.day ||
          !sameRoute(latest.route, first.route) || latest.text !== first.text) {
        // No transport call has occurred, so this invocation can release its claim.
        // Failure to release leaves a conservative reservation for manual reconciliation.
        cancel.run(job.promiseRef);
        return held(latest.hold ?? "scope-or-day-changed");
      }
      finish.run("attempted", null, job.promiseRef);
    } catch {
      return held("authority-or-ledger-unavailable");
    }

    try {
      const receipt = mockTransport({
        route: latest.route, text: latest.text, mark: INITIATION, scopedRef: job.draftRef,
      });
      const confirmed = receipt?.status === "confirmed" && isRef(receipt.receiptRef);
      const status = confirmed ? "confirmed" : "uncertain";
      finish.run(status, confirmed ? receipt.receiptRef : null, job.promiseRef);
      return { status, scopedRef: job.draftRef };
    } catch {
      // If persisting uncertainty fails, the earlier durable claim still prevents retry.
      try { finish.run("uncertain", null, job.promiseRef); } catch {}
      return { status: "uncertain", scopedRef: job.draftRef };
    }
  }

  return { runDue, close: () => db.close() };
}
