// shoot.mjs - photographs a face on the real GPU with the installed Chrome (dev only).
//
//   node dev/shoot.mjs --face testweaver --sheet --out <dir>                  one contact sheet of every pose
//   node dev/shoot.mjs --face testweaver --pose speaking --t 2.4 --out <dir>  one full-size frame
//   node dev/shoot.mjs --face testweaver --film speaking --from 1 --frames 8 --step 0.06 --out <dir>
//   node dev/shoot.mjs --face testweaver --perf --out <dir>                   frames per second, no picture
//   node dev/shoot.mjs --daemon      keeps one warm Chrome for every later call (each call opens its own tab)
// Options: --size 1280x720 (add --size 390x844 for a phone), --dpr 1, --quality high|medium|low,
//          --crop x,y,w,h (fractions of the frame, to look closely), --timeout 45 (seconds)
// Prints one JSON line: the files written, the GPU used, and any page error.
import { createServer } from "node:http";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { serveStatic } from "../lib/static.mjs";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : (process.argv[i + 1] === undefined || process.argv[i + 1].startsWith("--") ? true : process.argv[i + 1]); };
const face = arg("face", "testweaver"), quality = arg("quality", "high");
const [W, H] = String(arg("size", "1280x720")).split("x").map(Number), dpr = Number(arg("dpr", 1));
const crop = arg("crop") ? String(arg("crop")).split(",").map(Number) : null;
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const SEAT = join(tmpdir(), "alpha-live-shoot.json"); // where a warm Chrome can be reached

const launch = () => puppeteer.launch({
  executablePath: CHROME, headless: true, protocolTimeout: 180000,
  args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu", "--force_high_performance_gpu",
    "--hide-scrollbars", "--mute-audio", "--disable-frame-rate-limit", "--disable-gpu-vsync",
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"],
});
if (arg("daemon")) {
  const b = await launch();
  writeFileSync(SEAT, JSON.stringify({ ws: b.wsEndpoint() }));
  console.log("warm Chrome ready");
  const bye = () => { rmSync(SEAT, { force: true }); b.close().finally(() => process.exit(0)); };
  process.on("SIGINT", bye); process.on("SIGTERM", bye);
  b.on("disconnected", () => { rmSync(SEAT, { force: true }); process.exit(1); });
  await new Promise((r) => setTimeout(r, 12 * 3600 * 1000)); bye();
}

const out = resolve(String(arg("out", join(tmpdir(), "alpha-live-shots"))));
mkdirSync(out, { recursive: true });
const server = createServer((req, res) => {
  if (serveStatic(req, res, new URL(req.url, "http://x").pathname)) return;
  res.writeHead(req.url === "/favicon.ico" ? 204 : 404); res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

let browser, warm = false, page = null;
try { browser = await puppeteer.connect({ browserWSEndpoint: JSON.parse(readFileSync(SEAT, "utf8")).ws, defaultViewport: null, protocolTimeout: 180000 }); warm = true; }
catch { browser = await launch(); }
const leave = async () => { await page?.close().catch(() => {}); if (warm) browser.disconnect(); else await browser.close().catch(() => {}); };

const result = { face, files: [] }, logs = [];
const guard = setTimeout(async () => { console.log(JSON.stringify({ ...result, error: "timed out", logs })); await leave(); process.exit(1); }, Number(arg("timeout", 45)) * 1000);
try {
  page = await browser.newPage();
  page.on("console", (m) => { if (["error", "warn"].includes(m.type())) logs.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => logs.push(String(e.message || e).slice(0, 400)));
  await page.setViewport({ width: W, height: H, deviceScaleFactor: dpr });
  await page.goto(`${base}/dev/stage.html?face=${encodeURIComponent(face)}&quality=${quality}&dpr=${dpr}`, { waitUntil: "load" });
  await page.waitForFunction("window.__ready || window.__error", { timeout: 40000 });
  const err = await page.evaluate("window.__error || null");
  if (err) throw new Error(err);
  result.gpu = await page.evaluate("window.stage.gpu");

  // the page composes the picture itself: one export however many moments are in it
  const picture = async (shots, cols, cw, name) => {
    const url = await page.evaluate((a, b, c, d) => window.stage.compose(a, b, c, d), shots, cols, cw, crop || [0, 0, 1, 1]);
    const file = join(out, `${face}-${name}${crop ? "-crop" : ""}-${W}x${H}.png`);
    writeFileSync(file, Buffer.from(url.split(",")[1], "base64")); result.files.push(file);
  };
  const cols = W >= H ? 4 : 6, cw = W >= H ? 480 : 240;
  if (arg("perf")) {
    await page.bringToFront();
    result.perf = await page.evaluate("window.stage.perf(3)");
  } else if (arg("sheet")) {
    const poses = await page.evaluate("window.stage.POSES");
    await picture(poses.map((pose) => ({ label: pose, pose, t: 2.4 })), cols, cw, "sheet");
  } else if (arg("film")) {
    const pose = String(arg("film")), n = Number(arg("frames", 8)), from = Number(arg("from", 1)), step = Number(arg("step", 0.06));
    await picture(Array.from({ length: n }, (_, i) => ({ label: `${pose} t=${(from + i * step).toFixed(2)}`, pose, t: from + i * step })), 4, cw, `film-${pose}`);
  } else {
    const pose = String(arg("pose", "idle")), t = Number(arg("t", 2.4));
    await picture([{ label: "", pose, t }], 1, Math.round(W * dpr * (crop ? crop[2] : 1)), pose);
  }
} catch (e) { result.error = String(e.message || e).slice(0, 1500); }
if (logs.length) result.logs = [...new Set(logs)].slice(0, 12);
clearTimeout(guard);
console.log(JSON.stringify(result));
await leave();
server.close();
process.exit(result.error ? 1 : 0);
