# tint.py - gives the made mouths the colour and light of the real one. The model paints lips redder and shadows deeper than the
# clip has them; how much is known, because the first shape is a closed mouth and so is the clip. No graphics card needed.
#   python tint.py <folder with face.json and NNN.webp> <out folder>
import json, sys, shutil
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
from PIL import Image
src, out = map(Path, sys.argv[1:3]); out.mkdir(parents=True, exist_ok=True); f = json.loads((src / "face.json").read_text()); pw, ph, W, H = f["pw"], f["ph"], f["w"], f["h"]
def blur(a, s):
    r = int(3 * s); k = np.exp(-0.5 * (np.arange(-r, r + 1) / s) ** 2); k /= k.sum(); a = np.pad(a, ((r, r), (r, r), (0, 0)), mode="edge")
    for ax in (0, 1): a = np.apply_along_axis(np.convolve, ax, a, k, "valid")
    return a
edge = np.minimum.outer(np.minimum(np.arange(ph), np.arange(ph)[::-1]), np.full(pw, 999)); edge = np.minimum(edge, np.minimum(np.arange(pw), np.arange(pw)[::-1])[None]); soft = np.clip(edge / 10.0, 0, 1)[..., None]
def one(i):
    im = np.asarray(Image.open(src / f"{i:03d}.webp").convert("RGB")).astype(np.float32).copy(); x, y = f["at"][i]; real = im[y:y + ph, x:x + pw]
    cell = lambda k: (H + k // f["opens"] * ph, k % f["opens"] * pw)
    y0, x0 = cell(0); gain = np.clip((blur(real, 5) + 4) / (blur(im[y0:y0 + ph, x0:x0 + pw], 5) + 4), 0.88, 1.22)  # a share of the light, so the dark of a mouth stays dark; and never much, for the teeth
    for k in range(f["opens"] * f["wides"]):
        a, b = cell(k); p = im[a:a + ph, b:b + pw] * gain
        pink = blur((np.clip((p[..., 0] - p[..., 1] - 50) / 35, 0, 1) * np.clip((p[..., 2] - p[..., 1] + 8) / 20, 0, 1))[..., None].repeat(3, -1), 1.5)  # the lips: redder than skin, and bluer than it is green
        p = p + pink * (p.mean(-1, keepdims=True) - p) * 0.38; im[a:a + ph, b:b + pw] = p * soft + real * (1 - soft)
    Image.fromarray(im.clip(0, 255).round().astype(np.uint8)).save(out / f"{i:03d}.webp", quality=86, method=4)
with ThreadPoolExecutor(6) as p: list(p.map(one, range(f["n"])))
shutil.copy(src / "face.json", out / "face.json"); print("tinted", f["n"])
