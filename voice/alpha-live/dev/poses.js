// poses.js - fixed moments for looking at a face without a conversation (dev only).
// poseState(name, t) -> a FaceState (CONTRACT.md section 2). Same name and t, same state.
export const POSES = ["idle", "listening", "thinking", "speaking", "open", "round", "wide", "press", "blink", "look", "deep", "tender"];

const wave = (t, hz, phase = 0) => Math.sin((t * hz + phase) * Math.PI * 2);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

export const restState = (t = 0) => ({
  mode: "idle", listen: 0, userLevel: 0, think: 0, deep: 0, speak: 0,
  mouth: { open: 0, wide: 0, press: 0, glow: 0 },
  gaze: { x: 0.02 * wave(t, 0.11), y: 0.02 * wave(t, 0.07, 0.3) },
  blink: 0, soften: 0.25,
  head: { yaw: 0.03 * wave(t, 0.05), pitch: 0.012 * wave(t, 0.08, 0.2), roll: 0.015 * wave(t, 0.04, 0.6) },
  lean: 0, breath: 0.5 + 0.5 * wave(t, 0.22), warmth: 0.5, energy: 0.35,
});

// a speech-like rhythm: about four syllables a second with word gaps, wide and round vowels in turn
function talk(t) {
  const syl = t * 4.1, i = Math.floor(syl), f = syl - i;
  const rnd = (n) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };
  const gap = rnd(i) < 0.16;
  const env = gap ? 0 : Math.sin(Math.PI * clamp(f * 1.15)) ** 0.8;
  const press = !gap && rnd(i + 9) < 0.22 && f < 0.18 ? 1 - f / 0.18 : 0;
  return { open: clamp(env * (0.45 + 0.55 * rnd(i + 3)) * (1 - press)), wide: (rnd(i + 5) * 2 - 1) * 0.8 * env, press, glow: clamp(env * (0.6 + 0.4 * rnd(i + 7))) };
}

export function poseState(name, t) {
  const s = restState(t);
  switch (name) {
    case "listening": {
      const level = clamp(0.45 + 0.35 * wave(t, 1.9) + 0.2 * wave(t, 3.7, 0.4));
      return { ...s, mode: "listening", listen: 1, userLevel: level, lean: 0.8, soften: 0.45, head: { yaw: 0.04, pitch: -0.03 + 0.02 * wave(t, 0.4), roll: 0.07 }, energy: 0.5 };
    }
    case "thinking": return { ...s, mode: "thinking", think: 1, gaze: { x: 0.45, y: 0.5 }, head: { yaw: 0.07, pitch: 0.05, roll: -0.04 }, lean: 0.2 };
    case "deep": return { ...s, mode: "listening", think: 0.4, deep: 1, gaze: { x: -0.3, y: 0.25 }, head: { yaw: -0.05, pitch: 0.03, roll: 0.03 }, lean: 0.3 };
    case "speaking": return { ...s, mode: "speaking", speak: 1, mouth: talk(t), lean: 0.35, soften: 0.4, head: { yaw: 0.05 * wave(t, 0.31), pitch: 0.025 * wave(t, 0.7), roll: 0.03 * wave(t, 0.23) }, warmth: 0.7, energy: 0.7 };
    case "open": return { ...s, mode: "speaking", speak: 1, mouth: { open: 1, wide: 0, press: 0, glow: 1 } };
    case "round": return { ...s, mode: "speaking", speak: 1, mouth: { open: 0.65, wide: -1, press: 0, glow: 0.9 } };
    case "wide": return { ...s, mode: "speaking", speak: 1, mouth: { open: 0.45, wide: 1, press: 0, glow: 0.8 } };
    case "press": return { ...s, mode: "speaking", speak: 1, mouth: { open: 0, wide: 0, press: 1, glow: 0.35 } };
    case "blink": return { ...s, blink: 1 };
    case "look": return { ...s, gaze: { x: -0.9, y: -0.2 }, head: { yaw: -0.14, pitch: -0.02, roll: 0.02 } };
    case "tender": return { ...s, mode: "listening", listen: 0.6, soften: 1, lean: 1, warmth: 1, head: { yaw: 0.02, pitch: -0.04, roll: 0.1 }, energy: 0.2 };
    default: return s;
  }
}
