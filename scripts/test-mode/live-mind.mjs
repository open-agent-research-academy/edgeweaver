// live-mind.mjs - TEST MODE: persistent Claude Code session as a streaming voice mind on the
// SUBSCRIPTION (no API credits). One process per model stays alive across turns
// (--input-format stream-json); replies stream token-by-token (--include-partial-messages) and are
// emitted SENTENCE BY SENTENCE so TTS can start on sentence one while the rest generates.
// Latency levers (measured 2026-07-07, warm turns): --tools none + custom system prompt shrink the
// prompt ~22k -> ~360 tokens; MAX_THINKING_TOKENS=0 removes the think-before-speak delay.
// --strict-mcp-config (2026-10-24): skips user MCP servers and plugin servers (the telegram plugin
// cost ~7 s of cold start and would start a poller on the default bot); 16.0 s -> 9.0 s measured.
// v2 (2026-07-08): real FIFO turn queue, true interrupt (control_request) so a barged turn frees
// the session immediately instead of silently blocking the next question, error results surface
// as rejections instead of empty silence, and a per-turn watchdog timeout.
// v3 (2026-12-13): ISOLATED by default. Measured on this machine: with only --system-prompt, a
// spawned mind still received the user-level CLAUDE.md, 20 MCP servers and 251 tools: about 200k
// tokens riding on a "360 token" persona.
// --exclude-dynamic-system-prompt-sections no longer helps (the CLI ignores it with
// --system-prompt). Isolation = no user/project/local settings, no MCP servers, no skills, and a
// neutral working directory, so the mind gets its system prompt and nothing of ours. A long
// prompt (soul files) goes in by FILE (opts.systemPromptFile): Windows caps a command line at
// about 32k characters. opts.isolate=false restores the old behaviour.
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { existsSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveClaude } from "../../voice/claude-backend.mjs";

const TURN_TIMEOUT_MS = 45000;
const DEFAULT_WARMUP = "(warmup) Reply with just: ok";

export class LiveMind {
  constructor(model, systemPrompt, opts = {}) {
    this.model = model;
    this.systemPrompt = systemPrompt;
    this.opts = { effort: "low", thinking: false, timeoutMs: TURN_TIMEOUT_MS, isolate: true, warmupText: DEFAULT_WARMUP, ...opts }; // deep minds: effort high + thinking on
    this.proc = null;
    this.buf = "";
    this.sessionId = null; // Claude Code session id (from stream-json events) - lets the voice
                           // transcript log cross-reference ~/.claude/projects/ session files
    this.current = null;   // { onSentence, resolve, reject, pending, full, warmup, timer }
    this.queue = [];       // waiting turns: { text, onSentence, resolve, reject }
  }

  start() {
    if (this.proc) return;
    this.sessionId = null; // a respawned process is a new Claude session
    const args = [
      "-p", "--input-format", "stream-json", "--output-format", "stream-json",
      "--include-partial-messages", "--verbose",
      "--model", this.model,
      "--effort", this.opts.effort,
      "--tools", "none",
    ];
    if (this.opts.systemPromptFile) args.push("--system-prompt-file", this.opts.systemPromptFile);
    else args.push(...this.#systemPromptArgs());
    let cwd;
    if (this.opts.isolate) {
      args.push("--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands");
      cwd = this.opts.cwd || join(tmpdir(), "ew-voice-mind"); // no CLAUDE.md, no project settings here
      mkdirSync(cwd, { recursive: true });
    } else {
      args.push("--exclude-dynamic-system-prompt-sections");
    }
    this.proc = spawn(resolveClaude(), args, { shell: false, cwd, env: this.opts.thinking ? { ...process.env } : { ...process.env, MAX_THINKING_TOKENS: "0" } });
    this.proc.stdout.on("data", (d) => this.#onData(d));
    this.proc.stderr.on("data", () => { /* errors surface via result events */ });
    this.proc.on("exit", () => {
      this.proc = null;
      const err = new Error("mind session exited");
      if (this.current) { this.#finish("reject", err); }
      for (const q of this.queue.splice(0)) q.reject(err);
    });
    // warmup turn: pays the cold-start cost now so the first real turn is warm
    this.current = { warmup: true, resolve: () => {}, reject: () => {}, onSentence: () => {}, pending: "", full: "" };
    this.#send(this.opts.warmupText);
  }

  // A being's persona (soul files + lessons) outgrows Windows' ~32k command line: hand it over as a
  // file in the OS temp dir, named by content hash so every mind with the same persona shares one.
  #systemPromptArgs() {
    if (this.systemPrompt.length < 8000) return ["--system-prompt", this.systemPrompt];
    const file = join(tmpdir(), `ew-mind-${createHash("sha256").update(this.systemPrompt).digest("hex").slice(0, 16)}.txt`);
    if (!existsSync(file)) writeFileSync(file, this.systemPrompt, "utf8");
    return ["--system-prompt-file", file];
  }

  #send(text) {
    this.proc.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } }) + "\n");
  }

  // finish the current turn (resolve/reject), then start the next queued one
  #finish(kind, value) {
    const cur = this.current;
    if (!cur) return;
    if (cur.timer) clearTimeout(cur.timer);
    this.current = null;
    try { kind === "resolve" ? cur.resolve(value) : cur.reject(value); } catch { /* consumer gone */ }
    const next = this.queue.shift();
    if (next) this.#fire(next);
  }

  #fire(turn) {
    this.start();
    turn.pending = ""; turn.full = "";
    turn.timer = setTimeout(() => this.#finish("reject", new Error(`mind timeout after ${this.opts.timeoutMs / 1000}s`)), this.opts.timeoutMs);
    this.current = turn;
    this.#send(turn.text);
  }

  #onData(d) {
    this.buf += d.toString();
    let idx;
    while ((idx = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.session_id && !this.sessionId) this.sessionId = e.session_id;
      const cur = this.current;
      if (!cur) continue;
      if (e.type === "stream_event" && e.event?.type === "content_block_delta" && e.event?.delta?.type === "text_delta") {
        cur.pending += e.event.delta.text;
        cur.full += e.event.delta.text;
        let m;
        while ((m = cur.pending.match(/^(.*?[.!?])(\s+|$)/s))) {
          const sentence = m[1].trim();
          cur.pending = cur.pending.slice(m[0].length);
          if (sentence && !cur.warmup && !cur.interrupted) { cur.emitted = true; cur.onSentence(sentence); }
        }
        // firstClause (voice, 10-25): a turn's opening can go at its first comma, a few hundred ms
        // before the sentence ends; later chunks stay whole sentences so the voice's phrasing holds
        if (this.opts.firstClause && !cur.emitted && (m = cur.pending.match(/^(.{12,}?[,;:—])\s/s))) {
          const clause = m[1].trim();
          cur.pending = cur.pending.slice(m[0].length);
          if (!cur.warmup && !cur.interrupted) { cur.emitted = true; cur.onSentence(clause); }
        }
      } else if (e.type === "result") {
        const failed = e.is_error || (e.subtype && e.subtype !== "success");
        if (failed && !cur.warmup && !cur.interrupted) {
          this.#finish("reject", new Error(`mind result: ${e.subtype || "error"}${e.result ? " - " + String(e.result).slice(0, 120) : ""}`));
        } else {
          const tail = cur.pending.trim();
          if (tail && !cur.warmup && !cur.interrupted) cur.onSentence(tail);
          this.#finish("resolve", cur.full.trim());
        }
      }
    }
  }

  // ask(text, onSentence) -> resolves with the full reply. FIFO-queued behind any in-flight turn.
  // start() FIRST: on a cold (lazy-started) mind this makes the warmup the current turn so the real
  // ask queues behind it. Without it, start()'s warmup and this turn were both written to the
  // process at once and the warmup's "ok" was returned as the answer to the real question.
  ask(text, onSentence) {
    return new Promise((resolve, reject) => {
      const turn = { text, onSentence, resolve, reject };
      this.start();
      if (this.current) this.queue.push(turn);
      else this.#fire(turn);
    });
  }

  // interrupt(): a barge makes EVERYTHING stale - flush queued turns and abort the in-flight one.
  // Uses the CLI's control_request; the interrupted turn still emits a result, which #finish eats.
  interrupt() {
    for (const q of this.queue.splice(0)) { try { q.reject(new Error("interrupted")); } catch { /* consumer gone */ } }
    if (!this.proc || !this.current || this.current.warmup) return;
    this.current.interrupted = true; // stop emitting its sentences either way
    try {
      this.proc.stdin.write(JSON.stringify({ type: "control_request", request_id: randomUUID(), request: { subtype: "interrupt" } }) + "\n");
    } catch { /* session may be mid-exit; watchdog will clean up */ }
  }

  stop() { try { this.proc?.kill(); } catch { /* fine */ } this.proc = null; }
}
