#!/usr/bin/env node
// Alpha operations notices go to General. Only run-alpha-night.ps1 supplies the
// invocation and completion evidence for a dream/diary in Alpha's configured night topic.
// Diary and dream are read using Alpha's room role.
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { query } from "../brains/db.mjs";
import { deliverNight, scheduledNight, verifyNightReport } from "./alpha-night-delivery.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const force = args.includes("--force");
const rest = args.filter((arg) => arg !== "--force");
const isNight = rest[0] === "--complete-night";
const oldNight = rest.some((arg) => arg === "--dream" || arg === "--diary");

function nightStatus(status) {
  console.log(`${new Date().toISOString()} ALPHA NIGHT ${status}`);
}

async function main() {
  if (oldNight) {
    nightStatus("held: scheduled invocation evidence required for dream or diary");
    return 1;
  }
  if (!rest.length) {
    console.error('usage: send-telegram-alpha.mjs [--force] "ops message text"');
    return 1;
  }
  let proof;
  if (isNight) {
    const [,, started, ended, mode] = rest;
    proof = scheduledNight({
      origin: process.env.EDGEWEAVER_NIGHT_LOOP_ORIGIN,
      runId: process.env.EDGEWEAVER_NIGHT_LOOP_RUN_ID,
      invocation: process.env.EDGEWEAVER_NIGHT_LOOP_INVOCATION,
      started, ended,
    }, Date.now());
    if (!proof || force || !(rest.length === 4 || (rest.length === 5 && mode === "--hold-delivery"))) {
      nightStatus("held: invalid scheduled invocation");
      return 1;
    }
    const status = verifyNightReport(readFileSync(0, "utf8"), Number(rest[1]));
    nightStatus(`${proof.runId} ${status}`);
    if (status !== "model-ok") return 1;
    if (mode === "--hold-delivery") {
      nightStatus(`${proof.runId} held: delivery disabled by task action`);
      return 0;
    }
  }

  if (!existsSync(join(repo, "state", "alpha-channel-armed")) && !force) {
    console.error("refusing: state/alpha-channel-armed absent");
    return 1;
  }
  const env = {};
  for (const line of readFileSync(join(repo, "avatars", "alpha", ".env.local"), "utf8").split(/\r?\n/)) {
    const entry = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (entry) env[entry[1]] = entry[2];
  }
  const token = env.ALPHA_BOT_TOKEN;
  const chatId = env.ALPHA_GROUP_ID;
  if (!token || !chatId) {
    console.error("missing ALPHA_BOT_TOKEN or ALPHA_GROUP_ID in avatars/alpha/.env.local");
    return 1;
  }
  const threadId = /^[1-9]\d*$/.test(env.EW_NIGHT_TOPIC_ALPHA) ? Number(env.EW_NIGHT_TOPIC_ALPHA) : NaN;
  if (isNight && (!env.EW_ALPHA_DB_URL || !Number.isSafeInteger(threadId))) {
    nightStatus("held: missing Alpha room or night topic configuration");
    return 1;
  }

  async function send(text) {
    const body = { chat_id: chatId, text: text.slice(0, 4000) };
    if (isNight) body.message_thread_id = threadId;
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const data = await response.json();
    const messageId = data?.result?.message_id;
    const actualTopic = data?.result?.message_thread_id;
    if (!response.ok || data?.ok !== true || !Number.isSafeInteger(messageId) || messageId <= 0
        || (isNight && (actualTopic !== threadId || String(data.result.chat?.id) !== chatId))) {
      throw new Error("Telegram delivery unconfirmed");
    }
    return { messageId, actualTopic };
  }

  if (isNight) {
    const allSent = await deliverNight({
      proof,
      receiptDir: join(repo, "state", "alpha-night-delivery"),
      query: (sql) => query(env.EW_ALPHA_DB_URL, sql),
      send,
      report: nightStatus,
    });
    return allSent ? 0 : 1;
  }
  const { messageId, actualTopic } = await send(rest.join(" "));
  console.log(`sent message_id=${messageId} topic=${actualTopic ?? "general"}`);
  return 0;
}

try {
  process.exitCode = await main();
} catch {
  // Exceptions from file reads and the Bot API may include local paths or credentials.
  if (isNight) nightStatus("held: delivery check failed; inspect local configuration and receipts");
  else console.error("Alpha Telegram send unconfirmed. Check the existing ops configuration before retrying.");
  process.exitCode = 1;
}
