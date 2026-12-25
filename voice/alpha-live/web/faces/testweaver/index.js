// testweaver - the neutral test face: a soft ring that breathes, looks and talks. It stands in when no
// chosen or draft face is installed, and is nobody's likeness. Plain 2D canvas, no libraries.
export const meta = { id: "testweaver", name: "Test ring", note: "neutral machinery face; nobody's likeness" };

export async function createFace(canvas) {
  const g = canvas.getContext("2d");
  let w = 1, h = 1;
  return {
    resize(cw, ch, dpr) { w = canvas.width = Math.max(1, Math.round(cw * dpr)); h = canvas.height = Math.max(1, Math.round(ch * dpr)); },
    render(t, dt, s) {
      g.fillStyle = "#0b0d16"; g.fillRect(0, 0, w, h);
      const R = Math.min(w, h) * (0.24 + 0.01 * s.breath + 0.03 * s.lean), cx = w / 2 + s.head.yaw * R, cy = h * 0.47 - s.head.pitch * R;
      g.save(); g.translate(cx, cy); g.rotate(s.head.roll);
      g.lineWidth = R * 0.04; g.strokeStyle = `rgba(150,170,230,${0.45 + 0.35 * s.listen + 0.2 * s.userLevel})`;
      g.beginPath(); g.arc(0, 0, R, 0, Math.PI * 2); g.stroke();
      if (s.deep > 0.02) { g.strokeStyle = `rgba(240,190,110,${0.7 * s.deep})`; g.beginPath(); g.arc(0, 0, R * 1.12, t, t + 1.2); g.stroke(); }
      g.fillStyle = "#e9c27a";
      for (const side of [-1, 1]) { g.beginPath(); g.ellipse(side * R * 0.36 + s.gaze.x * R * 0.08, -R * 0.18 - s.gaze.y * R * 0.08, R * 0.07, R * 0.07 * Math.max(0.06, 1 - s.blink) * (1 - 0.35 * s.soften), 0, 0, Math.PI * 2); g.fill(); }
      const open = s.mouth.open * (1 - s.mouth.press);
      g.fillStyle = `rgba(240,170,90,${0.35 + 0.65 * s.mouth.glow})`;
      g.beginPath(); g.ellipse(0, R * 0.38, R * (0.26 + 0.1 * s.mouth.wide), R * (0.015 + 0.17 * open), 0, 0, Math.PI * 2); g.fill();
      g.restore();
    },
    info: () => ({ strands: 0, drawCalls: 0, triangles: 0 }),
    dispose() {},
  };
}
