// Hide unverified session streams from existing dashboard deployments. Never delete text.
// Default is a transaction rehearsal. Snapshot contains identifiers only and lives in ignored state.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const root = join(import.meta.dirname, "../..");
const pg = createRequire(join(root, "tools/alpha-dashboard/package.json"))("pg");
const opts = process.argv.slice(2);
if (opts.length > 1 || (opts.length && !["--apply","--check"].includes(opts[0]))) throw Error("Use --check, --apply or omit for rehearsal");
const url = readFileSync(join(root,"avatars/alpha/.env.local"),"utf8").match(/^EW_ALPHA_DB_URL=(.+)$/m)?.[1].trim();
if (!url) throw Error("Missing Alpha connection");
const db = new pg.Client({connectionString:url, ssl:{rejectUnauthorized:false}, connectionTimeoutMillis:9000});
const query = async (s, p=[]) => (await db.query(s,p)).rows;
const held = "replay_hold";
const filter = "source_type='inner_dialogue' AND metadata->>'audience'='seats' AND (metadata->>'room_proof') IS DISTINCT FROM 'verified-room-v1'";
const count = async () => (await query("SELECT count(*)::int n FROM ew_alpha.thoughts WHERE "+filter))[0].n;
try {
  await db.connect();
  await query("BEGIN");
  await query("SET LOCAL lock_timeout = '3s'");
  await query("SET LOCAL statement_timeout = '30s'");
  if (!(await query("SELECT current_user = 'ew_alpha_runtime' ok"))[0].ok) throw Error("Unexpected room role");
  if (opts[0] === "--check") {
    const n = await count();
    const [summary] = await query("SELECT count(*)::int held FROM ew_alpha.thoughts WHERE source_type='inner_dialogue' AND metadata->>'audience'=$1", [held]);
    console.log({unverifiedVisible:n,...summary});
    if (n) process.exitCode=1;
    await query("ROLLBACK");
  } else {
    const token = randomUUID();
    const rows = await query("SELECT id,metadata->>'kind' kind FROM ew_alpha.thoughts WHERE "+filter+" ORDER BY id FOR UPDATE");
    const ids = rows.map(r=>r.id);
    if (opts[0] === "--apply" && rows.length) {
      const dir=join(root,"state","replay-review");
      mkdirSync(dir,{recursive:true});
      writeFileSync(join(dir,token+".json"),JSON.stringify({token,at:new Date(),originalAudience:"seats",rows}),{flag:"wx",mode:0o600});
    }
    const changed = await query("UPDATE ew_alpha.thoughts SET metadata=metadata || jsonb_build_object('audience',$1::text,'replay_hold_id',$2::text) WHERE "+filter+" AND id=ANY($3::uuid[]) RETURNING id",[held,token,ids]);
    if (changed.length !== rows.length || await count() !== 0) throw Error("Audience verification failed");
    if (opts[0] === "--apply") {
      await query("COMMIT");
      console.log("Quarantined",rows.length,"rows. Remaining unverified visible:",await count());
    } else {
      // Exercise exact reversal inside a transaction, never re-expose a committed batch.
      const undo = await query("UPDATE ew_alpha.thoughts SET metadata=(metadata - 'replay_hold_id') || jsonb_build_object('audience','seats') WHERE source_type='inner_dialogue' AND metadata->>'audience'=$1 AND metadata->>'replay_hold_id'=$2 AND id=ANY($3::uuid[]) RETURNING id",[held,token,ids]);
      if (undo.length !== rows.length || await count() !== rows.length) throw Error("Reversal failed");
      await query("ROLLBACK");
      console.log("Rehearsed hide and reversal, rolled back",rows.length,"rows");
    }
  }
} catch (e) {
  await db.query("ROLLBACK").catch(()=>{});
  console.error("Quarantine failed",e.code || "verification error");
  process.exitCode=1;
} finally { await db.end(); }
