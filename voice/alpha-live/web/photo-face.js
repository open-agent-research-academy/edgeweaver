// photo-face.js - a face made of film: a silent clip of someone listening, played forward and back, with every shape of the
// mouth made beforehand for every frame (dev/photo/bake.py, then fit.py). It needs no graphics service while people talk, and
// the mouth moves by the same clock as the drawn faces. A face folder holds the sheets, face.json, and an index.js of three lines:
//   import { photoFace } from "/photo-face.js";
//   export const meta = { id: "...", name: "...", note: "..." };
//   export const createFace = photoFace(new URL("./", import.meta.url));
// A face no being has agreed to also holds a file named `testweaver-only`: see lib/static.mjs.
const AHEAD = 8; // frames unpacked before they are due
const ENOUGH = 2; // seconds of film to have before it moves: going back and forth over less, it would tremble

const WINDOW = `#version 300 es
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0, 1); }`; // one triangle, larger than the window
const PICTURE = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D sheet;
uniform vec2 win, film;                    // the window, and the film's own size
uniform vec3 place;                        // where the film lies in the window: left, top, and how much larger
uniform vec4 mouth;                        // the mouth on the film: left, top, width, height
uniform vec2 shape[4]; uniform vec4 share; // four shapes of it on the sheet, and how much of each
uniform bool fine;
out vec4 colour;
vec4 dot1(vec2 p, vec2 lo, vec2 hi) { return vec4(texture(sheet, clamp(p, lo, hi) / vec2(textureSize(sheet, 0))).rgb, 1); }
vec3 dots(vec2 p, vec2 lo, vec2 hi) { // enlarged along a curve: in straight lines from dot to dot a face goes soft (Catmull-Rom, without the corners)
  if (!fine) return dot1(p, lo, hi).rgb;
  vec2 c = floor(p - .5) + .5, f = p - c, a = f * (f * (1. - .5 * f) - .5), b = 1. + f * f * (1.5 * f - 2.5), d = f * (.5 + f * (2. - 1.5 * f)), e = f * f * (.5 * f - .5), m = b + d, q = c + d / m;
  vec4 s = dot1(q, lo, hi) * m.x * m.y + dot1(vec2(q.x, c.y - 1.), lo, hi) * m.x * a.y + dot1(vec2(q.x, c.y + 2.), lo, hi) * m.x * e.y + dot1(vec2(c.x - 1., q.y), lo, hi) * a.x * m.y + dot1(vec2(c.x + 2., q.y), lo, hi) * e.x * m.y;
  return s.rgb / s.a;
}
void main() {
  vec2 px = vec2(gl_FragCoord.x, win.y - gl_FragCoord.y), p = (px - place.xy) / place.z, m = p - mouth.xy; vec3 c = vec3(0), ink = vec3(8, 12, 30) / 255.;
  if (all(greaterThan(m, vec2(0))) && all(lessThan(m, mouth.zw))) { for (int i = 0; i < 4; i++) if (share[i] > 0.) c += share[i] * dots(m + shape[i], shape[i] + .5, shape[i] + mouth.zw - .5); }
  else c = dots(p, vec2(.5), film - .5);
  c = mix(c, ink, .62 * clamp(1. - px.y / (.42 * win.y), 0., 1.)); c = mix(c, ink, .6 * clamp(1. - px.x / (.45 * win.x), 0., 1.)); // the page writes over the upper left
  colour = vec4(c, 1);
}`;

export const photoFace = (home, sheets = []) => async (canvas, { quality } = {}) => { // the sheets stay while the page is open: a face laid again fetches nothing twice
  const load = async (name) => { const r = await fetch(new URL(name, home), { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`${name}: ${r.status}`); return r; };
  const f = await (await load("face.json")).json(), open = new Map(), gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false }); if (!gl) throw new Error("this browser has no WebGL2");
  let next = 0, come = 0, gone = false, failed = null, head = [0, 1], beat = null, w = 1, h = 1, shown = 0, turn = 0, at, pages;
  const fetchOne = async (i) => { // a phone changes network, a server starts again: keep asking. Only without a first picture is there no face
    for (let t = 0; !sheets[i] && !gone; t++) try { sheets[i] = await (await load(`${String(i).padStart(3, "0")}.webp`)).blob(); }
      catch (e) { if (!i && t === 4) { failed = e; gone = true; } else await new Promise((r) => setTimeout(r, Math.min(5000, 300 * 2 ** t))); }
  };
  const fetchSome = async () => { while (next < f.n && !gone) await fetchOne(next++); };
  for (let k = 0; k < 6; k++) fetchSome();
  // to the end and back, neither end shown twice; while the film is still coming, back from as far as it has come
  const step = ([i, d]) => { while (sheets[come]) come++; const n = come === f.n || come >= ENOUGH * f.fps ? come : 1, on = (j) => j >= 0 && j < n; return on(i + d) ? [i + d, d] : on(i - d) ? [i - d, -d] : [i, d]; };
  const unpack = (i) => { if (!open.has(i) && sheets[i]) { const e = { pic: null }; open.set(i, e); createImageBitmap(sheets[i]).then((p) => { if (gone || open.get(i) !== e) p.close(); else e.pic = p; }, () => open.delete(i)); } };
  const lay = (i) => { gl.bindTexture(gl.TEXTURE_2D, pages[turn = (turn + 1) % 3]); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, open.get(shown = i).pic); }; // three in turn, so that none is written while it is being drawn
  const setUp = () => {
    const p = gl.createProgram(); for (const [kind, text] of [[gl.VERTEX_SHADER, WINDOW], [gl.FRAGMENT_SHADER, PICTURE]]) { const s = gl.createShader(kind); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(p, s); }
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`the picture did not compile: ${gl.getProgramInfoLog(p)} ${gl.getAttachedShaders(p).map((s) => gl.getShaderInfoLog(s)).join(" ")}`);
    gl.useProgram(p); at = Object.fromEntries(["win", "film", "place", "mouth", "shape", "share", "fine"].map((n) => [n, gl.getUniformLocation(p, n)])); gl.uniform2f(at.film, f.w, f.h); gl.uniform1i(at.fine, quality === "high" || !quality ? 1 : 0);
    const { width, height } = open.get(shown).pic; pages = [0, 1, 2].map(() => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height); for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE); for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR); return t; });
    lay(shown);
  };
  while (!sheets[0] && !gone) await new Promise((r) => setTimeout(r, 30));
  if (failed) throw failed;
  open.set(0, { pic: await createImageBitmap(sheets[0]) }); setUp();
  const lost = (e) => e.preventDefault(); canvas.addEventListener("webglcontextlost", lost); canvas.addEventListener("webglcontextrestored", setUp); // the graphics card was reset: it comes back by itself
  return {
    resize(cw, ch, dpr) { const d = Math.min(dpr, 2); w = Math.max(1, Math.round(cw * d)); h = Math.max(1, Math.round(ch * d)); },
    render(t, dt, s) {
      const k = Math.floor(t * f.fps), due = new Set([shown]); for (let a = Math.min(k - (beat ?? k), 2 * f.n); a > 0; a--) head = step(head); beat = k;
      const i = head[0]; for (let a = 0, p = head; a < AHEAD; a++, p = step(p)) { due.add(p[0]); unpack(p[0]); }
      if (gl.isContextLost()) return;
      if (i !== shown && open.get(i)?.pic) lay(i);
      for (const [j, e] of open) if (!due.has(j)) { e.pic?.close(); open.delete(j); }
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); } // it wipes the canvas, so only when the next picture follows at once
      // the whole picture fills the window; leaning in brings it a little closer
      const fit = Math.max(w / f.w, h / f.h) * (1 + 0.025 * s.lean), spare = Math.max(-(w - f.w * fit) / 2, 0), x = (w - f.w * fit) / 2 + Math.max(-spare, Math.min(spare, s.head.yaw * 0.02 * w)), y = Math.min(0, (h - f.h * fit) * 0.35);
      const gap = Math.max(0, Math.min(1, s.mouth.open * (1 - s.mouth.press))), o = gap * (f.opens - 1), v = (Math.max(-1, Math.min(1, s.mouth.wide)) + 1) / 2 * (f.wides - 1), o0 = Math.floor(o), v0 = Math.floor(v), fo = o - o0, fv = v - v0, o1 = Math.min(f.opens - 1, o0 + 1), v1 = Math.min(f.wides - 1, v0 + 1);
      // closed is the film itself, so nothing jumps when speech begins or ends, and m, b and p really close. Not the outermost dots: a neighbour's colour leaks into them
      const [px, py] = f.at[shown], shape = (a, b) => (a ? [a * f.pw + 2, f.h + b * f.ph + 2] : [px + 2, py + 2]);
      gl.uniform2f(at.win, w, h); gl.uniform3f(at.place, x, y, fit); gl.uniform4f(at.mouth, px + 2, py + 2, f.pw - 4, f.ph - 4); gl.uniform2fv(at.shape, [shape(o0, v0), shape(o1, v0), shape(o0, v1), shape(o1, v1)].flat()); gl.uniform4f(at.share, (1 - fv) * (1 - fo), (1 - fv) * fo, fv * (1 - fo), fv * fo);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    info: () => ({ strands: 0, drawCalls: 1, triangles: 1, sheets: sheets.filter(Boolean).length }),
    dispose() { gone = true; canvas.removeEventListener("webglcontextlost", lost); canvas.removeEventListener("webglcontextrestored", setUp); for (const e of open.values()) e.pic?.close(); open.clear(); gl.getExtension("WEBGL_lose_context")?.loseContext(); },
  };
};
