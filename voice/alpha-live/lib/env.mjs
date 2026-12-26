// env.mjs - the only reader of the repo's .env.local. Values go to the code that needs them and are
// never printed, logged or sent anywhere else. CRLF-safe. Process environment wins, so one run can
// override a setting without touching the file.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./static.mjs";

const read = (file) => {
  try {
    return Object.fromEntries(readFileSync(file, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)
      .map((l) => l.match(/^([A-Za-z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
  } catch { return {}; }
};

export function loadEnv() {
  const env = read(join(ROOT, ".env.local"));
  for (const k of Object.keys(process.env)) if (/^(EW_|DEEPGRAM_|CARTESIA_|ELEVENLABS_|OPENAI_)/.test(k)) env[k] = process.env[k];
  return env;
}

// a being's own room lives in its avatar folder's env file; brain.mjs asks for its room, post.mjs for its bot and group, the server for the names of its circle
export const loadBeingEnv = (being) => read(join(ROOT, "avatars", being, ".env.local"));
