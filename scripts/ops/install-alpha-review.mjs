/** Install the two Alpha lesson skills on the primary host. No bot restart or DB writes.
 * Run after a fast-forward, or pass --undo to restore the previous pair.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const root = resolve(import.meta.dirname, "../..");
const backup = join(root, "state", "before-alpha-review");
const mode = process.argv[2] || "--install";
if (!["--install", "--undo", "--check"].includes(mode)) throw Error("Use --install, --check or --undo");
const read = path => readFileSync(path, "utf8");
const changes = ["wake-edgeweaver-alpha", "night-loop-lite-alpha"].map(name => {
  const source = read(join(root, "templates", name + "-SKILL.md"));
  const block = source.match(/^`{4}markdown\r?\n([\s\S]*?)^`{4}\r?$/m)?.[1];
  if (!block?.includes("D42") || !block.includes("name: " + name)) throw Error("Invalid template " + name);
  const path = join(homedir(), ".claude", "skills", name, "SKILL.md");
  const saved = join(backup, name + ".md");
  return { name, path, saved, block, before: existsSync(path) ? read(path) : null };
});
if (mode !== "--undo") {
  for (const cmd of ["review", "loaded"]) {
    const result = execFileSync(process.execPath, [join(root, "scripts/brainrooms/alpha-memory.mjs"), cmd],
      { cwd: root, encoding: "utf8" });
    if (!result.includes(cmd === "review" ? "pending" : "Live read-only view") && !(cmd === "review" && result.startsWith("PENDING,")))
      throw Error("Unexpected " + cmd + " result");
    console.log(cmd + " read OK");
  }
}
if (mode !== "--check") {
  if (root.toLowerCase() !== "c:\\users\\agent\\project\\edgeweaver") throw Error("Use the primary host checkout");
  for (const c of changes) {
    if (!c.before || !c.before.includes("name: " + c.name)) throw Error("Check installed skill " + c.name);
    c.after = mode === "--undo" ? read(c.saved) : c.block;
    if (c.before !== c.after && existsSync(c.saved) && c.before !== read(c.saved) && c.before !== c.block)
      throw Error("Local changes in " + c.name + ", reconcile before replacing");
  }
  mkdirSync(backup, { recursive: true });
  for (const c of changes) if (!existsSync(c.saved)) writeFileSync(c.saved, c.before, { flag: "wx" });
  const touched = [];
  try {
    for (const c of changes) {
      if (c.before === c.after) continue;
      touched.push(c);
      writeFileSync(c.path, c.after);
      if (read(c.path) !== c.after) throw Error("Readback failed for " + c.name);
    }
  } catch (error) {
    for (const c of touched) writeFileSync(c.path, c.before);
    throw error;
  }
  console.log("Verified both skills. Changes apply at the next fresh Alpha wake.");
}
