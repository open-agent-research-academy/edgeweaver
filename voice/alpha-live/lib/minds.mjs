// minds.mjs - one persistent Claude Code process as a streaming mind, on the subscription (no API
// key). The app runs two side by side: a talker (low effort) and a thinker (high effort, thinking).
// The process holds the conversation and answers one question at a time; a question asked meanwhile
// waits. If it dies, cannot sign in or takes too long, the next question gets a new process, and
// that one has not heard the conversation: onExit(err) is the cue to give it a recap. A cancelled
// question, and the words written before the cancel, stay in the mind's memory.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { constants, setPriority, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveClaude } from "../../claude-backend.mjs";

const WARM_UP = "(Warm-up, not part of the conversation. Reply with just: ok)";
const LONG = 70;          // characters; a first sentence longer than this starts at a clause
const DRAIN_MS = 8000;    // a stopped turn is normally over in 10 ms; past this the process is stuck

export function createMind({ model, effort = "low", thinking = false, promptFile, cwd = join(tmpdir(), "ew-voice-mind"), onExit }) {
  let proc = null, turn = null, closed = false;
  const waiting = [];

  function start() {
    mkdirSync(cwd, { recursive: true });
    // The mind gets its system prompt and nothing of ours: no settings, CLAUDE.md, memory, MCP
    // servers, skills or tools, no messages from other Claude sessions, no transcript on disk. What
    // the CLI still adds: one line ("You are a Claude agent...") and a note naming folder, OS, model, date.
    const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose",
      "--model", model, "--effort", effort, "--system-prompt-file", resolve(promptFile), "--tools", "",
      "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence",
      "--settings", JSON.stringify({ crossSessionInbound: "refuse" })];
    // Started from inside a Claude Code session, the app inherits that session's CLAUDE* variables,
    // which override these flags or break the sign-in. An API key would be billed instead of the plan.
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([k]) => /^CLAUDE_(CONFIG_DIR|CODE_OAUTH_TOKEN)$/i.test(k) || !/^(CLAUDE|MAX_THINKING_TOKENS$|ANTHROPIC_API_KEY$)/i.test(k)));
    env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
    if (!thinking) env.MAX_THINKING_TOKENS = "0"; // Fable 5.2 thinks a little even so; low effort keeps it short

    // windowsHide: its own invisible console, so Ctrl+C in the app's terminal does not reach it and the
    // app can still ask for a last word. Node ends the child when the app dies, however it dies.
    const p = proc = spawn(resolveClaude(), args, { cwd, env, windowsHide: true });
    try { setPriority(p.pid, constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* it still thinks, only later when the computer is busy */ }
    let buf = "", lastWords = "";
    p.stdout.setEncoding("utf8").on("data", (d) => {
      const lines = (buf + d).split("\n");
      buf = lines.pop();
      for (const line of lines) {
        if (p !== proc) return;
        let e; try { e = JSON.parse(line); } catch { continue; }
        onEvent(e);
      }
    });
    p.stderr.setEncoding("utf8").on("data", (d) => { lastWords = (lastWords + d).slice(-300); });
    p.stdin.on("error", () => {}); // "close" tells the story; unhandled, this would crash the app
    p.on("error", (err) => { if (p === proc) fail(new Error(`Claude Code could not be started on this computer (${err.code || err.message}).`)); });
    p.on("close", (code) => { if (p === proc) fail(new Error(`Claude Code stopped unexpectedly${code === null ? "" : ` (code ${code})`}. ${lastWords.trim()}`.trim())); });
  }

  const write = (message) => proc.stdin.write(JSON.stringify(message) + "\n");

  function next() {
    if (turn || !waiting.length) return;
    const t = turn = waiting.shift();
    if (!proc) start();
    t.timer = setTimeout(() => fail(new Error(`Claude did not answer within ${Math.round(t.timeoutMs / 1000)} seconds.`)), t.timeoutMs);
    write({ type: "user", uuid: t.id, message: { role: "user", content: [{ type: "text", text: t.text }] }, parent_tool_use_id: null });
  }

  // the caller has its answer; the process may still need a moment before it can take the next question
  function settle(t, err) {
    if (t.settled) return;
    t.settled = true;
    t.speech.stop();
    clearTimeout(t.timer);
    if (t === turn) t.timer = setTimeout(() => fail(new Error("Claude Code stopped responding.")), DRAIN_MS);
    if (err) t.reject(err); else t.resolve(t.speech.text());
  }

  function over(t) {
    clearTimeout(t.timer);
    turn = null;
    next();
  }

  // this process is gone or no use any more
  function fail(err) {
    const p = proc, t = turn;
    proc = turn = null;
    p?.kill();
    if (t) { clearTimeout(t.timer); settle(t, err); }
    onExit?.(err);
    next();
  }

  function onEvent(e) {
    const t = turn;
    if (!t) return;
    const ids = e.user_message_uuids, ours = ids?.includes(t.id); // a result names its question; of a streamed reply only the first event does
    if (e.type === "stream_event") {
      const ev = e.event;
      if (ids) t.live = ours;
      if (!t.live) return;
      if (ev.type === "message_start") { t.stop = null; t.speech.restart(); }
      else if (ev.delta?.type === "text_delta") t.speech.push(ev.delta.text);
      else if (ev.type === "content_block_stop") t.speech.flush();
      else if (ev.type === "message_delta") t.stop = ev.delta.stop_reason;
      else if (ev.type === "message_stop" && t.stop === "end_turn") settle(t);
    } else if (e.type === "assistant") {
      if (ours) t.problem = e.error;
    } else if (e.type === "control_response") {
      if (e.response?.response?.cancelled?.includes(t.id)) over(t); // stopped before it began: there will be no result
    } else if (e.type === "result" && ours) {
      if (t.settled) return over(t);
      const words = String(e.result || e.errors?.[0] || e.subtype).slice(0, 200);
      if (t.problem === "authentication_failed") return fail(new Error('Claude Code is not signed in on this computer. Run "claude" in a terminal, type /login, then try again.'));
      if (e.is_error) settle(t, new Error(`Claude could not answer: ${words}`));
      else if (e.stop_reason === "refusal") settle(t, new Error("Claude declined to answer that."));
      else {
        if (!t.stop) { t.speech.restart(); t.speech.push(e.result || ""); t.speech.flush(); } // it arrived whole, not streamed
        settle(t);
      }
      over(t);
    }
  }

  function ask(text, { onSentence, onTag, timeoutMs = thinking ? 180000 : 45000 } = {}) {
    const t = { id: randomUUID(), text, timeoutMs, speech: createSpeech(onSentence, onTag) };
    const done = new Promise((resolve, reject) => { t.resolve = resolve; t.reject = reject; });
    done.catch(() => {}); // a caller that ignores done must not crash the app
    if (closed) settle(t, new Error("This mind is closed."));
    else { waiting.push(t); next(); }
    return {
      done,
      cancel() {
        if (t.settled) return;
        settle(t);
        const i = waiting.indexOf(t);
        if (i >= 0) waiting.splice(i, 1); // the process never hears it
        else write({ type: "control_request", request_id: randomUUID(), request: { subtype: "interrupt", cancel_queued: true } });
      },
    };
  }

  function close() {
    closed = true;
    const p = proc, t = turn;
    proc = turn = null;
    clearTimeout(t?.timer);
    for (const q of [t, ...waiting.splice(0)]) if (q) settle(q);
    if (!p) return;
    p.stdin.end(); // it leaves by itself when its input ends
    setTimeout(() => p.kill(), 1500).unref();
  }

  const ready = ask(WARM_UP).done.then(() => {});
  ready.catch(() => {});
  return { ready, ask, close };
}

// "Dr." "e.g." "U.S." "J." do not end a sentence; "So do I." and "I can't." do
const SHORT = /(?<![\p{L}\p{N}.'’])(?:Dr|Mrs?|Ms|Prof|Rev|Gen|Sen|Gov|Capt|Lt|Col|Sgt|St|Mt|Sr|Jr|Ph|vs|etc|approx|Inc|Ltd|Co|Corp|\p{L}+(?:\.\p{L}+)+|(?!I\.)\p{L})\.$/iu;

// where the first whole sentence in s ends, or -1 while that is not certain
function sentenceEnd(s) {
  for (const m of s.matchAll(/([.!?…]+)["'”’)\]]*(?=\s)|\n/g)) {
    const end = m.index + m[0].length, before = s.slice(0, m.index + (m[1] || "").length);
    if (!/\p{L}/u.test(before)) continue; // the "1." of a list
    if (/^(\.\.+|…+)$/.test(m[1])) { // a pause, unless a new sentence follows it
      const after = s.slice(end).trimStart();
      if (!after) return -1;
      if (/^\p{Ll}/u.test(after)) continue;
    } else if (m[1] === "." && SHORT.test(before)) continue;
    return end;
  }
  return -1;
}

// taking a tag out leaves a hole: no double space, no space before the full stop
const tidy = (s) => s.replace(/[ \t]+/g, " ").replace(/ (?=[.,;:!?…](\s|$))/g, "").trim();

// where a tag begins, and what may be the first half of that: [[name: value]], and [feel: ...] with one bracket forgotten
const OPEN = /\[\[|\[(?=feel *[:\]])/i, HALF = /\[(?:f(?:e(?:e(?:l *)?)?)?)?$/i, FEEL = /^\s*feel\b/i;

// The raw stream in, speech out. [[feel: ...]] is how the being means what follows, until the next one or the end of the
// reply: it goes along with every sentence. The other [[name: value]] tags go to onTag, the rest to onSentence.
function createSpeech(onSentence, onTag) {
  let text = "", pending = "", edge = "", tag = null, feel = "", spoke = false, stopped = false;

  const send = (piece) => {
    piece = tidy(piece.replace(/\s+/g, " "));
    if (stopped || !/[\p{L}\p{N}]/u.test(piece)) return;
    const first = !spoke;
    spoke = true;
    onSentence?.(piece, { first, feel });
  };
  const cut = (at) => { const piece = pending.slice(0, at); pending = pending.slice(at); send(piece); };
  const say = (s) => {
    text += s; pending += s;
    for (let end; (end = sentenceEnd(pending)) >= 0;) cut(end);
    if (!spoke && pending.length > LONG) { // let the voice start on what there is
      const clause = pending.match(/^.*[,;:]["'”’)\]]*(?=\s)/s);
      if (clause) cut(clause[0].length);
    }
  };
  const report = () => {
    const [, name, value = ""] = tag.match(/^([^:]*):?(.*?)\]?$/s);
    if (FEEL.test(tag)) {
      if (/[.!?…]["'”’)\]]*\s*$/.test(pending)) cut(pending.length); // finished before the tag, so it is not meant by it
      feel = value.replace(/[[\]\s]+/g, " ").trim().slice(0, 80);
    } else if (!stopped) onTag?.(name.trim().toLowerCase(), value.trim());
    tag = null;
  };
  // where a tag ends. In front of a reply one forgotten bracket would swallow all of it, so [[feel: ...] is enough
  const closing = () => {
    if (!FEEL.test(tag)) return tag.indexOf("]]");
    const end = tag.search(/\]|\n/);
    return tag.length === end + 1 && tag[end] === "]" ? -1 : end; // its second bracket may be next
  };

  return {
    push(chunk) {
      for (let s = chunk; s && !stopped;) {
        if (tag !== null) {
          tag += s;
          const end = closing();
          if (end < 0) return;
          s = tag.slice(tag.startsWith("]]", end) ? end + 2 : end + 1);
          tag = tag.slice(0, end);
          report();
        } else {
          s = edge + s; edge = "";
          const open = s.match(OPEN);
          if (!open) {
            edge = s.match(HALF)?.[0] || "";
            return say(s.slice(0, s.length - edge.length));
          }
          say(s.slice(0, open.index) + " ");
          tag = ""; s = s.slice(open.index + open[0].length);
        }
      }
    },
    // the reply (or this block of it) is complete; a tag whose brackets were forgotten still counts
    flush() { if (tag !== null) report(); cut(pending.length); },
    // the CLI began the reply again (dropped connection, other model): forget what was not said yet
    restart() { text = text.slice(0, text.length - pending.length) + " "; pending = edge = feel = ""; tag = null; },
    stop() { stopped = true; },
    text: () => tidy(text),
  };
}
