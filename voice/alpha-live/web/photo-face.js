// photo-face.js - a face made of film: a silent clip of someone listening, played forward and back, with every shape of the
// mouth made beforehand for every frame (dev/photo/bake.py). It needs no graphics service while people talk, and the mouth
// moves by the same clock as the drawn faces. A face folder holds the sheets, face.json, and an index.js of three lines:
//   import { photoFace } from "/photo-face.js";
//   export const meta = { id: "...", name: "...", note: "..." };
//   export const createFace = photoFace(new URL("./", import.meta.url));
const AHEAD = 8; // frames unpacked before they are due

export const photoFace = (home) => async (canvas) => {
  const load = async (name) => { const r = await fetch(new URL(name, home)); if (!r.ok) throw new Error(`${name}: ${r.status}`); return r; };
  const f = await (await load("face.json")).json(), sheets = new Array(f.n), open = new Map();
  let next = 0, gone = false, w = 1, h = 1, last = null; const g = canvas.getContext("2d", { alpha: false });
  // the frame and its mouth are put together at the size they were made, and only then enlarged: no edge can show between them
  const whole = Object.assign(document.createElement("canvas"), { width: f.w, height: f.h }), c = whole.getContext("2d", { alpha: false });
  const fetchSome = async () => { while (next < f.n && !gone) { const i = next++; sheets[i] = await (await load(`${String(i).padStart(3, "0")}.webp`)).blob(); } };
  const all = Promise.all(Array.from({ length: 6 }, fetchSome)); all.catch((e) => console.warn("photo face:", e.message));
  const at = (k) => { const i = k % (2 * f.n - 2); return i < f.n ? i : 2 * f.n - 2 - i; }; // to the end and back, neither end shown twice
  const unpack = (i) => { if (!open.has(i) && sheets[i]) { const e = { pic: null }; open.set(i, e); createImageBitmap(sheets[i]).then((p) => { if (gone || open.get(i) !== e) p.close(); else e.pic = p; }, () => open.delete(i)); } return open.get(i)?.pic; };
  while (!sheets[0] && !gone) await new Promise((r) => setTimeout(r, 30));
  open.set(0, { pic: last = await createImageBitmap(sheets[0]) }); let shown = 0;
  return {
    resize(cw, ch, dpr) { const d = Math.min(dpr, 2); w = canvas.width = Math.max(1, Math.round(cw * d)); h = canvas.height = Math.max(1, Math.round(ch * d)); },
    render(t, dt, s) {
      const k = Math.floor(t * f.fps), i = at(k), due = new Set([shown]); for (let a = 0; a < AHEAD; a++) { const j = at(k + a); due.add(j); unpack(j); }
      const pic = open.get(i)?.pic; if (pic) { last = pic; shown = i; due.add(i); }
      for (const [j, e] of open) if (!due.has(j)) { e.pic?.close(); open.delete(j); }
      // the whole picture fills the window; leaning in brings it a little closer
      const fit = Math.max(w / f.w, h / f.h) * (1 + 0.025 * s.lean), x = (w - f.w * fit) / 2 + s.head.yaw * 0.02 * w, y = Math.min(0, (h - f.h * fit) * 0.35);
      const clear = Math.max(-(w - f.w * fit) / 2, 0), ox = (w - f.w * fit) / 2 + Math.max(-clear, Math.min(clear, x - (w - f.w * fit) / 2));
      c.globalAlpha = 1; c.drawImage(last, 0, 0, f.w, f.h, 0, 0, f.w, f.h);
      const lay = () => {
        c.globalAlpha = 1; g.imageSmoothingQuality = "high"; g.drawImage(whole, ox, y, f.w * fit, f.h * fit);
        const top = g.createLinearGradient(0, 0, 0, h * 0.42), side = g.createLinearGradient(0, 0, w * 0.45, 0); // the page writes over the upper left
        top.addColorStop(0, "rgba(8,12,30,.62)"); top.addColorStop(1, "rgba(8,12,30,0)"); side.addColorStop(0, "rgba(8,12,30,.6)"); side.addColorStop(1, "rgba(8,12,30,0)");
        for (const s of [top, side]) { g.fillStyle = s; g.fillRect(0, 0, w, h); }
      };
      const gap = Math.max(0, Math.min(1, s.mouth.open * (1 - s.mouth.press))), talk = s.speak > 0.02 || gap > 0.03; if (!talk) return lay();
      const [px, py] = f.at[shown], o = gap * (f.opens - 1), v = (Math.max(-1, Math.min(1, s.mouth.wide)) + 1) / 2 * (f.wides - 1), o0 = Math.floor(o), v0 = Math.floor(v);
      const put = (a, b, much) => { if (much < 0.01) return; c.globalAlpha = much; c.drawImage(last, a * f.pw, f.h + b * f.ph, f.pw, f.ph, px, py, f.pw, f.ph); };
      const fo = o - o0, fv = v - v0, o1 = Math.min(f.opens - 1, o0 + 1), v1 = Math.min(f.wides - 1, v0 + 1);
      put(o0, v0, 1); put(o1, v0, fo); if (fv > 0.01) { put(o0, v1, fv * (1 - fo)); put(o1, v1, fv * fo); }
      lay();
    },
    info: () => ({ strands: 0, drawCalls: 5, triangles: 0, sheets: sheets.filter(Boolean).length }),
    dispose() { gone = true; for (const e of open.values()) e.pic?.close(); open.clear(); },
  };
};
