# Build a calm base clip from a short stretch where the figure is silent: slow it down by blending
# neighbouring frames (the head moves well under a pixel a frame there), and scale it so the face is
# about as wide as the 256 px the model draws.
import os, subprocess, sys
import cv2, numpy as np
src, a, b, slow, scale, out = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), float(sys.argv[5]), sys.argv[6]
cap, fr, i = cv2.VideoCapture(src), [], 0
while True:
    ok, f = cap.read()
    if not ok: break
    if a <= i <= b: fr.append(f.astype(np.float32))
    i += 1
n = len(fr); H, W = fr[0].shape[:2]
w2, h2 = int(round(W * scale / 2)) * 2, int(round(H * scale / 2)) * 2
os.makedirs(os.path.dirname(out), exist_ok=True)
ff = subprocess.Popen(["/usr/bin/ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w2}x{h2}", "-r", "24",
                       "-i", "-", "-c:v", "libx264", "-crf", "8", "-preset", "slow", "-pix_fmt", "yuv420p", out], stdin=subprocess.PIPE)
m = (n - 1) * slow + 1
for k in range(m):
    t = k / slow
    js = list(range(max(0, int(t) - 3), min(n, int(t) + 5)))
    ws = np.array([np.exp(-0.5 * (j - t) ** 2) for j in js]); ws /= ws.sum()
    acc = sum(w * fr[j] for w, j in zip(ws, js))
    ff.stdin.write(cv2.resize(np.clip(acc, 0, 255).astype(np.uint8), (w2, h2), interpolation=cv2.INTER_AREA).tobytes())
ff.stdin.close(); ff.wait()
print(f"{n} frames -> {m} frames ({m / 24:.1f} s) at {w2}x{h2}: {out}")
