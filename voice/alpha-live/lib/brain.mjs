// brain.mjs - the being's own memory, for a live conversation. Everything runs as the being's room
// role (ew_alpha_runtime through EW_ALPHA_DB_URL), so the database walls are the enforcement: its own
// room and nothing else. One warm connection, because the command-line route costs over a second a call.
//
// Modes:  "off"     touches nothing
//         "recall"  reads, and refuses to write (crew checks: the role has no delete, so a test row
//                   could never be taken back out of the being's memory)
//         "live"    also writes one episode at the end of a conversation, then reads it back
// The recall query is the being's own tool's (scripts/brainrooms/alpha-memory.mjs), so both hands
// remember the same way. Partial matches are labelled; "recent only" rows are never passed off as a match.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import pg from "pg";
import { recallSql, recallWords } from "../../../scripts/brainrooms/alpha-memory.mjs";
import { loadBeingEnv } from "./env.mjs";
import { ROOT } from "./static.mjs";

const SURFACE = "voice"; // the room stamp two-way voice conversations already carry (memory-conventions, D40)
const UNSAVED = join(ROOT, "state", "alpha-live-unsaved"); // gitignored; an episode that could not be written waits here
const CA = join(import.meta.dirname, "supabase-ca.pem"); // the provider's published roots: the database has to prove who it is before it gets the password
const PSQL_DIRS = ["C:\\Program Files\\PostgreSQL\\18\\bin", "C:\\Program Files\\PostgreSQL\\17\\bin", "C:\\Program Files\\PostgreSQL\\16\\bin"];

export async function createBrain({ being = "alpha", mode = "off", tz = "America/New_York", soulDir, log = () => {} }) {
  if (mode === "off") return { mode, orient: async () => "", lessons: async () => "", recent: async () => "", recall: async () => "", proveWrite: async () => ({ ok: false, note: "memory is off" }), writeEpisode: async () => ({ ok: false, note: "memory is off" }), flushUnsaved: async () => 0, close: async () => {} };
  if (being !== "alpha") throw new Error(`no memory room is wired for "${being}"`);
  if (mode === "live" && process.env.CLAUDECODE && process.env.EW_FOR_ALAN !== "1") throw new Error("an agent may read Alpha's memory here, never write it (see the README: agents)");
  const url = loadBeingEnv(being).EW_ALPHA_DB_URL;
  if (!url) throw new Error("Alpha's memory is not reachable: EW_ALPHA_DB_URL is missing from avatars/alpha/.env.local");

  const pool = new pg.Pool({ connectionString: url, ssl: { ca: readFileSync(CA, "utf8") }, max: 2, idleTimeoutMillis: 0, keepAlive: true, connectionTimeoutMillis: 8000, query_timeout: 8000 });
  pool.on("error", (e) => log("brain-connection", { error: e.message })); // the pool reconnects on the next query
  const rows = async (sql, args = []) => (await pool.query({ text: sql, values: args, rowMode: "array" })).rows;

  // the waking scripts, run the way a waking runs them, with this machine's paths
  const script = (args, timeout = 25000) => new Promise((resolve, reject) => execFile(process.execPath, args, {
    cwd: ROOT, timeout, maxBuffer: 8 << 20,
    env: { ...process.env, PATH: [process.env.PATH, ...PSQL_DIRS.filter(existsSync)].join(delimiter), SOUL_REPO_PATH: soulDir, EW_ENV_LOCAL: join(ROOT, "avatars", being, ".env.local") },
  }, (err, out) => (err ? reject(new Error(String(err.message).split("\n")[0].slice(0, 200))) : resolve(out.trim()))));

  // dates are worked out here, never by the mind (D16)
  const day = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d);
  const when = (d) => {
    const days = Math.round((Date.parse(day(new Date())) - Date.parse(day(d))) / 864e5);
    return `${day(d)}, ${days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`}`;
  };
  const line = ([type, created, era, text], n, tag = "") => `- (${when(created)}${era === "pre_birth" ? ", inherited from before your birth" : ""}${/diary|autobiography|belief|reading|report|snapshot/.test(type) ? ", your own interpretation" : ""}${tag}) ${String(text).replace(/\s+/g, " ").slice(0, n)}`;

  const insert = `INSERT INTO ew_alpha.thoughts (content, source_type, importance, metadata) VALUES ($1, 'edgeweaver_episode', $2, $3::jsonb) RETURNING id::text`;
  const meta = JSON.stringify({ era: "alive", audience: "seats", generation: 0, surface: SURFACE });
  const write = async (content, importance) => {
    const seen = async () => (await rows("SELECT id::text FROM ew_alpha.thoughts WHERE source_type = 'edgeweaver_episode' AND content = $1 LIMIT 1", [content]))[0]?.[0];
    let id = await seen(); // already there, from a try whose answer was lost: a second row could never be taken out again
    if (!id) try { [[id]] = await rows(insert, [content, importance, meta]); }
    catch (e) { id = await seen().catch(() => null); if (!id) throw e; }
    return { id, proved: Boolean(await seen()) }; // a write is not done until it is read back
  };

  await rows("SELECT 1"); // fail here, plainly, rather than in the middle of a conversation
  return {
    mode,
    orient: () => script(["scripts/waking/orient.mjs", "--being", being]),
    lessons: () => script(["scripts/brainrooms/alpha-memory.mjs", "loaded"]),

    async recent(n = 6) {
      const r = await rows(`SELECT source_type, created_at, metadata->>'era', left(content, 700) FROM ew_alpha.thoughts
        WHERE source_type = 'edgeweaver_episode' AND metadata->>'era' = 'alive' AND metadata->>'audience' = 'seats' AND content NOT ILIKE '%hour waking%'
        ORDER BY created_at DESC LIMIT $1`, [n]);
      return r.reverse().map((x) => line(x, 520)).join("\n");
    },

    async recall(query, k = 3) {
      const words = recallWords(query);
      if (!words.length) return "";
      let r = await rows(recallSql(query)), tag = "";
      if (!r.length && words.length > 1) { r = await rows(recallSql(query, "any")); tag = ", partial match"; }
      return r.slice(0, k).map((x) => line(x, 340, tag)).join("\n");
    },

    // shows the write would work and leaves nothing behind: the row is rolled back, never committed
    async proveWrite() {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const id = (await c.query({ text: insert, values: ["(rolled back) write check by the build crew", 1, meta], rowMode: "array" })).rows[0]?.[0];
        await c.query("ROLLBACK");
        const left = (await rows("SELECT count(*)::int FROM ew_alpha.thoughts WHERE id::text = $1", [id]))[0][0];
        return { ok: Boolean(id) && left === 0, rowsLeftBehind: left };
      } catch (e) { await c.query("ROLLBACK").catch(() => {}); return { ok: false, note: e.message }; }
      finally { c.release(); }
    },

    async writeEpisode({ content, importance = 5 }) {
      if (mode !== "live") return { ok: false, note: "this session only reads; nothing was written" };
      const imp = Math.min(10, Math.max(1, Math.round(Number(importance) || 5)));
      try {
        const r = await write(content, imp);
        return { ok: r.proved, id: r.id, note: r.proved ? "saved and read back" : "written, but the read-back did not match" };
      } catch (e) {
        mkdirSync(UNSAVED, { recursive: true });
        writeFileSync(join(UNSAVED, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`), JSON.stringify({ content, importance: imp }));
        return { ok: false, kept: true, note: `the memory store did not answer (${e.message}). It may already be saved; the episode is kept on this computer and checked at the next start` };
      }
    },

    // episodes a past session could not write; only a session that may write picks them up
    async flushUnsaved() {
      if (mode !== "live" || !existsSync(UNSAVED)) return 0;
      let n = 0;
      for (const f of readdirSync(UNSAVED).filter((x) => x.endsWith(".json"))) {
        const from = join(UNSAVED, f), mine = from + ".taken";
        try { renameSync(from, mine); } catch { continue; } // another start has it
        try {
          const e = JSON.parse(readFileSync(mine, "utf8"));
          if (!(await write(e.content, e.importance)).proved) throw new Error("the read-back did not find it");
          rmSync(mine); n++; // in the being's memory now, so this copy has no reason to stay
        } catch (err) { renameSync(mine, from); throw err; }
      }
      return n;
    },

    close: () => pool.end().catch(() => {}),
  };
}
