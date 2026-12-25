# fit.py - after bake.py: makes the made mouths belong to the film. Needs numpy and Pillow, no graphics card; about two minutes.
#   python fit.py <folder with face.json and NNN.webp> <out folder> [pictures, like 0,40,100, to try it on a few]
# The model's most closed mouth still shows a dark gap, so m, b and p would never close, and its lips are redder and darker than the
# film's, so the mouth would jump when speech begins. But the clip was made with the mouth closed: its own lips are the closed shape.
#  1. closed is the film itself (photo-face.js draws it so; here it is put on the sheet too, for whoever looks at one);
#  2. the model sets its mouth a few dots too low: shapes near closed move up to the film's lips, less and less as the mouth opens,
#     so that opening looks like a jaw going down and not like one mouth fading into another;
#  3. the skin gets the film's light and the lips the film's colour, upper and lower lip apart, measured where both are closed;
#  4. only the mouth is taken from the model. Cheeks, smile lines and chin stay the film's, or they would come and go with every
#     word; and the stubble under the lower lip, which the model leaves out, goes down with the lip.
# Look at the result enlarged, picture by picture, before anybody talks to it: the numbers it prints do not show everything.
import json, shutil, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
from PIL import Image

src, out = map(Path, sys.argv[1:3]); out.mkdir(parents=True, exist_ok=True); f = json.loads((src / "face.json").read_text()); pw, ph, W, H, O, R, n = (f[k] for k in ("pw", "ph", "w", "h", "opens", "wides", "n"))
frames = [int(x) for x in sys.argv[3].split(",")] if len(sys.argv) > 3 else range(n)
UP = [0, 1.0, 0.75, 0.5, 0.3, 0.15, 0.05, 0]  # how much of the way up each opening goes
M, WHITE = np.array([[0.4124, 0.2126, 0.0193], [0.3576, 0.7152, 0.1192], [0.1805, 0.0722, 0.9505]], np.float32), np.array([0.9505, 1.0, 1.089], np.float32); BACK = np.linalg.inv(M).astype(np.float32)
cell = lambda k: (H + k // O * ph, k % O * pw)
read = lambda i: np.asarray(Image.open(src / f"{i:03d}.webp").convert("RGB")).astype(np.float32)
take = lambda im, k: im[cell(k)[0]:cell(k)[0] + ph, cell(k)[1]:cell(k)[1] + pw]
film_of = lambda im, i: im[f["at"][i][1]:f["at"][i][1] + ph, f["at"][i][0]:f["at"][i][0] + pw]
ys = np.arange(ph, dtype=np.float32)


def blur(a, s, axes=(0, 1)):
    r = max(1, int(3 * s + 0.5)); k = np.exp(-0.5 * (np.arange(-r, r + 1) / s) ** 2); k = (k / k.sum()).astype(np.float32)
    for ax in axes:
        p = np.moveaxis(np.pad(a, [(r, r) if d == ax else (0, 0) for d in range(a.ndim)], mode="edge"), ax, 0); a = np.moveaxis(sum(w * p[j:j + a.shape[ax]] for j, w in enumerate(k)), 0, ax)
    return a


def grow(m, side, up, down):
    big = m.copy()
    for dy in range(-up, down + 1):
        for dx in range(-side, side + 1):
            if (dx / side) ** 2 + (dy / (down if dy > 0 else up)) ** 2 <= 1: big |= np.roll(m, (dy, dx), (0, 1))
    return big


def pink(p):  # how much of a dot is lip: redder than skin, and bluer than it is green
    return np.clip((p[..., 0] - p[..., 1] - 32) / 26, 0, 1) * np.clip((p[..., 2] - p[..., 1] + 16) / 18, 0, 1)


def to_lab(a):
    c = a.clip(0, 255) / 255; c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92) @ M / WHITE; c = np.where(c > 0.008856, np.cbrt(c), 7.787 * c + 16 / 116)
    return np.stack([116 * c[..., 1] - 16, 500 * (c[..., 0] - c[..., 1]), 200 * (c[..., 1] - c[..., 2])], -1)


def to_rgb(l):
    y = (l[..., 0] + 16) / 116; c = np.stack([y + l[..., 1] / 500, y, y - l[..., 2] / 200], -1); c = np.where(c > 0.206893, c.clip(0) ** 3, (c - 16 / 116) / 7.787) * WHITE @ BACK
    return np.where(c > 0.0031308, 1.055 * c.clip(1e-9) ** (1 / 2.4) - 0.055, 12.92 * c).clip(0, 1) * 255


def mouth_of(p):  # the lips, the whole mouth between them, the row they part at in each column, and how high the mouth sits
    m = pink(blur(p, 0.8)) > 0.4; m[:ph // 5] = m[ph * 9 // 10:] = False; m[:, :pw // 14] = m[:, pw - pw // 14:] = False; cols = np.where(m.sum(0) >= 4)[0]
    if len(cols) < 20: return None
    g = blur(p.mean(-1), 0.8); part = np.full(pw, np.nan); whole = np.zeros((ph, pw), bool)
    for x in range(cols[0], cols[-1] + 1):
        r = np.where(m[:, x])[0]
        if len(r) >= 4: whole[r[0]:r[-1] + 1, x] = True; part[x] = r[0] + 1 + np.argmin(g[r[0] + 1:r[-1], x])  # the darkest row between them
    known = np.where(~np.isnan(part))[0]; mid = np.arange(max(cols[0], pw // 2 - 14), min(cols[-1], pw // 2 + 14)); r = np.where(m[:, mid].sum(1) >= 8)[0]
    return m, whole, blur(np.interp(np.arange(pw), known, part[known])[None].astype(np.float32), 3, (1,))[0], (r[0] + r[-1]) / 2 if len(r) > 3 else np.nan


def bottom(whole):  # the lower edge of the lower lip, in the middle of the mouth
    r = np.where(whole[:, pw // 2 - 12:pw // 2 + 12].sum(1) >= 8)[0]; return r[-1] if len(r) else ph // 2


def beard(edge):  # the skin right under the lower lip: stubble and shadow live there, and the model leaves them out
    y, x = (ys - edge - 9) / 11, (np.arange(pw) - pw * 0.52) / 30; return np.clip(1.6 - 1.6 * np.hypot(y[:, None], x[None]), 0, 1).astype(np.float32)[..., None]


def shade(real, a):  # that skin against the skin around it, to be laid under the lip again wherever the lip goes
    b = beard(bottom(a[1])); skin = 1 - np.maximum(grow(a[1], 2, 2, 2).astype(np.float32)[..., None], b > 0.05); return 1 + (np.clip(blur(real, 0.6) / (blur(real * skin, 8) / (blur(skin, 8) + 1e-3) + 1e-3), 0.45, 1.1) - 1) * b


def light(real, made, a, b):  # the film's skin against the made skin, in light and colour; used on skin only, or lips beside a red cheek would turn red
    skin = 1 - np.maximum(grow(a[1] | b[1], 3, 3, 5).astype(np.float32)[..., None], beard(bottom(a[1])) > 0.3); w = blur(skin, 6) + 1e-3; return np.clip((blur(real * skin, 6) / w + 3) / (blur(made * skin, 6) / w + 3), 0.7, 1.3)


def teeth(p, q, lip):  # the model's teeth are one white strip: warmer, and the lower ones in the lip's shade, as they are in life
    if not q: return p
    inside = q[1] & (lip[..., 0] < 0.35); high = inside.sum(0); first = np.where(high > 0, inside.argmax(0), 0); down = np.clip((ys[:, None] - first[None]) / np.maximum(high, 1)[None], 0, 1)
    l = to_lab(p); white = blur(np.clip((l[..., 0] - 45) / 20, 0, 1) * np.clip((22 - np.hypot(l[..., 1], l[..., 2])) / 10, 0, 1) * inside, 0.7); l[..., 0] *= 1 - white * (0.06 + 0.24 * np.clip((down - 0.35) / 0.3, 0, 1)); l[..., 2] += 4 * white
    return np.where(white[..., None] > 0.01, to_rgb(l), p)


def lips_of(p, q):  # the colour of the upper and the lower lip: the whole lip, not only its pinkest part, but not the dark between them
    l = to_lab(p); out = []
    for side in (ys[:, None] < q[2][None] - 1.5, ys[:, None] > q[2][None] + 1.5):
        m = q[1] & side & (l[..., 0] > 22) & (np.hypot(l[..., 1], l[..., 2]) > 18); out.append(np.median(l[m], 0) if m.sum() > 40 else np.full(3, np.nan))  # and not the teeth
    return np.array(out, np.float32)


def look(i):  # one picture: how far the made mouth lies below the film's, how its lips differ in colour, and where the mouths are
    im = read(i); real, made = film_of(im, i), take(im, 0); r, m = mouth_of(real), mouth_of(made)
    if not r or not m: return np.nan, np.full((2, 3), np.nan), None
    every = [(q, lips_of(take(im, k), q)) if (q := mouth_of(take(im, k))) else None for k in range(O * R)] if i % 12 == 0 else None
    return m[3] - r[3], lips_of(real, r) - lips_of(made, m), every and (r[1], [e and e[0][1] for e in every], [e[1] if e else np.full((2, 3), np.nan) for e in every])


pool = ThreadPoolExecutor(3); seen = list(pool.map(look, range(n))); low = np.array([s[0] for s in seen], np.float32); ok = ~np.isnan(low); print("could not find the mouth in", int((~ok).sum()), "of", n)
low = blur(np.interp(np.arange(n), np.where(ok)[0], np.clip(low[ok], 0, 12))[None].astype(np.float32), 4, (1,))[0]  # calm from picture to picture
shift = np.nanmedian([s[1] for s in seen], 0).clip([-18, -14, -12], [18, 14, 12]).astype(np.float32)
USUAL = np.nanmedian([s[2][2] for s in seen if s[2]], 0).astype(np.float32)  # each shape's usual lips: here and there in the clip the model paints them redder, and they would flash
print(f"made mouth below the film's: {np.median(low):.1f} dots ({low.min():.1f} to {low.max():.1f})")
for t, s in zip(("upper", "lower"), shift): print(f"  {t} lip, film against made: lighter {s[0]:+.1f}, redder {s[1]:+.1f}, yellower {s[2]:+.1f}")
# where the model's picture is used: the film's lips and the made ones, and a little around them; the same for the whole clip, so that no edge moves
maps = [s[2] for s in seen if s[2]]; film = grow(np.mean([m[0] for m in maps], 0) > 0.06, 9, 2, 2); USE = []  # wider than its lips: the crease at the corners must not stay behind when the mouth goes round
rise = np.clip(np.minimum(ys / 26, (ph - 1 - ys) / 34), 0, 1); rise = rise * rise * (3 - 2 * rise); DOWN = []; rest = np.mean([bottom(m[0]) for m in maps])
for k in range(O * R):
    edge = np.mean([bottom(m[1][k]) for m in maps if m[1][k] is not None] or [rest]); edge -= low.mean() * UP[k % O] * rise[int(edge)]; DOWN.append(max(0.0, float(edge - rest)))  # how far down the lower lip has gone
    m = np.maximum(film, np.mean([m[1][k] for m in maps if m[1][k] is not None] or [film], 0) > 0.06)
    USE.append((blur((grow(m, 6, 4, 4) | (beard(edge)[..., 0] > 0.05)).astype(np.float32), 2.5) * np.clip(np.minimum.outer(np.minimum(ys, ys[::-1]), np.full(pw, 99)) / 8, 0, 1))[..., None])
print("the lower lip goes down by", [round(x, 1) for x in DOWN])


def one(i):
    im = read(i).copy(); real, shut = film_of(im, i).copy(), take(im, 0).copy(); r, m = mouth_of(real), mouth_of(shut); gain = light(real, shut, r, m) if r and m else np.ones((ph, pw, 3), np.float32); under = shade(real, r) if r else np.ones((ph, pw, 3), np.float32)
    for k in range(O * R):
        o = k % O; a, b = cell(k)
        if o == 0: im[a:a + ph, b:b + pw] = real; continue
        p = im[a:a + ph, b:b + pw]; g, raw = gain, mouth_of(p)
        if UP[o]:
            at = np.clip(ys + low[i] * UP[o] * rise, 0, ph - 1); lo = np.floor(at).astype(int); t = (at - lo)[:, None, None]; up = lambda a: a[lo] * (1 - t) + a[np.minimum(lo + 1, ph - 1)] * t; p = up(p); g = up(g)
        q = mouth_of(p); lip = blur(pink(p), 1.2)[..., None]; part = q[2] if q else np.full(pw, ph * 0.48); below = np.clip((ys[:, None] - part[None]) / 4 + 0.5, 0, 1)[..., None]
        whole = blur(q[1].astype(np.float32), 1.5)[..., None] if q else lip; p = teeth(p, q, lip)
        s = np.clip(ys - DOWN[k], 0, ph - 1); lo = np.floor(s).astype(int); t = (s % 1)[:, None, None]; stubble = under[lo] * (1 - t) + under[np.minimum(lo + 1, ph - 1)] * t
        off = np.nan_to_num(USUAL[k] - lips_of(im[a:a + ph, b:b + pw], raw)).clip(-10, 10) if raw else np.zeros((2, 3), np.float32); tone = shift + off
        skin, lips = p * (g * stubble * (1 - whole) + whole), to_rgb(to_lab(p) + tone[0] * (1 - below) + tone[1] * below)
        im[a:a + ph, b:b + pw] = (skin * (1 - lip) + lips * lip) * USE[k] + real * (1 - USE[k])
    Image.fromarray(im.clip(0, 255).round().astype(np.uint8)).save(out / f"{i:03d}.webp", quality=86, method=3)


list(pool.map(one, frames)); shutil.copy(src / "face.json", out / "face.json"); print("done", len(frames))
