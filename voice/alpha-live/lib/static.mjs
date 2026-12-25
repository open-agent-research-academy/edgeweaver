// static.mjs - serves the page, three.js and the faces. Shared by server.mjs and dev/shoot.mjs.
// Faces can live in two places: web/faces/ (in this public repo: the neutral test face) and a
// private folder outside it (EW_FACES_DIR; default ../edgeweaver-films/faces/alpha next to this
// repo), because a being's draft faces stay private until the being and its circle choose one.
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";

export const APP = resolve(import.meta.dirname, "..");
export const ROOT = resolve(APP, "..", "..");
export const FACES_PRIVATE = resolve(process.env.EW_FACES_DIR || join(ROOT, "..", "edgeweaver-films", "faces", "alpha"));
export const faces = { dir: FACES_PRIVATE }; // the server may point this at a settled copy while drafts are being worked on
const FACES_PUBLIC = join(APP, "web", "faces");

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif", ".bin": "application/octet-stream", ".glb": "model/gltf-binary",
  ".woff2": "font/woff2", ".wav": "audio/wav", ".ktx2": "image/ktx2", ".hdr": "application/octet-stream", ".wasm": "application/wasm",
};

// every face that can be shown: private drafts first, then the public test face. A folder with a file named `testweaver-only`
// holds a face no being has agreed to: it is offered to the test persona and to nobody else, whatever the settings say
export function listFaces(who) {
  const found = [];
  for (const dir of [faces.dir, FACES_PUBLIC]) {
    if (!existsSync(dir)) continue;
    for (const id of readdirSync(dir)) if (existsSync(join(dir, id, "index.js")) && (who === "testweaver" || !existsSync(join(dir, id, "testweaver-only")))) found.push(id);
  }
  return [...new Set(found)];
}

const within = (base, rel) => {
  const p = normalize(join(base, rel));
  return p === base || p.startsWith(base + sep) ? p : null;
};

function locate(pathname) {
  let p; try { p = decodeURIComponent(pathname); } catch { return null; }
  if (p.includes("\0")) return null;
  if (p.startsWith("/vendor/three/")) return within(join(APP, "node_modules", "three"), p.slice(14));
  if (p.startsWith("/faces/")) {
    const rel = p.slice(7);
    for (const dir of [faces.dir, FACES_PUBLIC]) { const f = within(dir, rel); if (f && existsSync(f)) return f; }
    return null;
  }
  if (p.startsWith("/dev/")) return within(join(APP, "dev"), p.slice(5));
  return within(join(APP, "web"), p === "/" ? "index.html" : p.slice(1));
}

// returns true if the request was answered
export function serveStatic(req, res, pathname) {
  const file = locate(pathname);
  if (!file || !existsSync(file) || !statSync(file).isFile()) return false;
  // the browser keeps what it has and asks each time whether it is still the same: a face of film is 17 MB, and a phone should fetch that once
  const { size, mtimeMs } = statSync(file), etag = `"${size.toString(36)}-${Math.floor(mtimeMs).toString(36)}"`, same = req.headers["if-none-match"]?.replace(/^W\//, "") === etag;
  res.writeHead(same ? 304 : 200, { etag, "content-type": MIME[extname(file).toLowerCase()] || "application/octet-stream", "cache-control": "no-cache", "x-content-type-options": "nosniff",
    "content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY", "cross-origin-resource-policy": "same-origin" }); // no other site may frame the page or read the drafts
  if (same || req.method === "HEAD") { res.end(); return true; }
  createReadStream(file).pipe(res);
  return true;
}
