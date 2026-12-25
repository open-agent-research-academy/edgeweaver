import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { modelAuthError } from "./alpha-night-delivery.mjs";

const TAIL_BYTES = 256 * 1024;
const BOOTSTRAP_MAX_AGE = 48 * 60 * 60 * 1000;
const PULSE_EXIT_WINDOW = 10 * 60 * 1000;
const SOURCES = ["alpha-hourly", "alpha-night", "genesis-hourly", "genesis-night"];

function tail(file, previousSize) {
  let fd;
  try {
    fd = openSync(file, "r");
    const { size, mtimeMs } = fstatSync(fd);
    // Read one extra byte on an odd boundary for Windows PowerShell UTF-16LE logs.
    const offset = Math.max(0, size - TAIL_BYTES);
    const start = offset - offset % 2;
    const buffer = Buffer.alloc(size - start);
    const bytes = readSync(fd, buffer, 0, buffer.length, start);
    const text = buffer.subarray(0, bytes).toString("utf8").replace(/[\x00\uFFFD\uFEFF]/g, "");
    // Legacy night logs mix many nights without timestamps. File modification
    // time dates only new bytes. A later entry must not re-date an old error.
    const appended = Number.isSafeInteger(previousSize) && previousSize >= start && previousSize <= size
      ? buffer.subarray(previousSize - start, bytes).toString("utf8").replace(/[\x00\uFFFD\uFEFF]/g, "")
      : "";
    return { text: start ? text.slice(text.indexOf("\n") + 1) : text, mtimeMs, size: start + bytes, appended };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { text: "", mtimeMs: NaN };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function pulseStamp(path) {
  try {
    return Date.parse(readFileSync(path, "utf8").replace(/[\x00\uFFFD\uFEFF]/g, "").trim());
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return NaN;
  }
}

const AT = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?)\s+(.*)$/;
const EVENTS = /^(\d{4}-\d\d-\d\dT\S+) ALPHA NIGHT nl-\d{4}-\d\d-\d\d (auth-failed|model-ok)$/;

export function logEvidence(source, { text, mtimeMs, pulseAt = NaN, appended = text }) {
  const events = [];
  let pendingAuth = false;
  let previousExit = -Infinity;
  let lastNightEvent = -Infinity;
  for (const line of text.split(/\r?\n/)) {
    const night = source === "alpha-night" && EVENTS.exec(line);
    if (night) {
      lastNightEvent = Date.parse(night[1]);
      if (Number.isFinite(lastNightEvent)) {
        events.push({ kind: night[2] === "auth-failed" ? "failure" : "success", at: lastNightEvent });
      }
      pendingAuth = false;
      continue;
    }
    if (source.endsWith("-hourly")) {
      const logLine = AT.exec(line);
      const completed = logLine && /^hourly waking exit=(\d+)$/.exec(logLine[2]);
      if (completed) {
        const at = Date.parse(logLine[1]);
        if (!Number.isFinite(at)) continue;
        if (pendingAuth) events.push({ kind: "failure", at });
        else if (completed[1] === "0" && pulseAt > previousExit && pulseAt <= at && at - pulseAt <= PULSE_EXIT_WINDOW) {
          events.push({ kind: "success", at: pulseAt });
        }
        pendingAuth = false;
        previousExit = at;
        continue;
      }
      if (logLine && /^skipped:/.test(logLine[2])) continue;
    }
    if (modelAuthError(line)) pendingAuth = true;
  }
  // Legacy night output and aborted hourly wrappers may lack a timestamp. The
  // file modification time can date an observation, but cannot prove recovery.
  if (pendingAuth && modelAuthError(appended) && Number.isFinite(mtimeMs) && mtimeMs > lastNightEvent) {
    events.push({ kind: "failure", at: mtimeMs, estimated: true });
  }
  return events;
}

function timestamp(ms) { return Number.isFinite(ms) ? new Date(ms).toISOString() : null; }

export function updateIncident(source, evidence, prior, now) {
  let incident = prior?.incident ?? null;
  let lastSuccess = prior?.lastSuccess ?? null;
  const messages = [];
  const valid = evidence.filter((event) => event.at <= now).sort((a, b) => a.at - b.at);
  for (const event of valid) {
    const at = timestamp(event.at);
    if (event.kind === "success" && (!lastSuccess || at > lastSuccess)) {
      lastSuccess = at;
      if (incident && at > incident.lastFailure) {
        messages.push(`Ops ${source} model sign-in recovered at ${at}; this proves model execution for that scheduled service.`);
        incident = null;
      }
    }
    if (event.kind === "failure" && (!lastSuccess || at >= lastSuccess)) {
      if (incident && at > incident.lastFailure) {
        incident = { ...incident, lastFailure: at };
      } else if (!incident && now - event.at <= BOOTSTRAP_MAX_AGE) {
        incident = { firstFailure: at, lastFailure: at };
        messages.push(`Ops ${source} model sign-in failed${event.estimated ? " (observation time estimated)" : ""}; last successful run ${lastSuccess ?? "unknown"}. Check Claude Code sign-in for the scheduled account and verify the next ordinary run. See logs/${source}.log.`);
      }
    }
  }
  return { status: { incident, lastSuccess }, messages };
}

function main(root) {
  const stateFile = join(root, "state", "alpha-health-auth.json");
  const previously = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {};
  const status = {};
  const messages = [];
  const now = Date.now();
  for (const source of SOURCES) {
    const log = tail(join(root, "logs", `${source}.log`), previously[source]?.bytes);
    const being = source.split("-")[0];
    if (source.endsWith("-hourly")) log.pulseAt = pulseStamp(join(root, "state", `pulse-lastok-${being}.txt`));
    const update = updateIncident(source, logEvidence(source, log), previously[source], now);
    status[source] = update.status;
    status[source].bytes = log.size ?? previously[source]?.bytes;
    messages.push(...update.messages);
  }
  if (JSON.stringify(status) !== JSON.stringify(previously)) {
    mkdirSync(join(root, "state"), { recursive: true });
    const staging = `${stateFile}.${process.pid}.tmp`;
    writeFileSync(staging, JSON.stringify(status, null, 2) + "\n", { flag: "wx" });
    renameSync(staging, stateFile);
  }
  for (const message of messages) console.log(message);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(fileURLToPath(new URL("../../", import.meta.url)));
  } catch {
    console.log("Ops scheduled model sign-in monitor could not read or save its local evidence. Check log access and state/alpha-health-auth.json.");
    process.exitCode = 1;
  }
}
