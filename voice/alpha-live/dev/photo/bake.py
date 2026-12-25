# bake.py - makes a talking photo face for Alpha Live from a silent clip, once, so that nothing has to run while people talk.
# Runs in the ew-face image (scripts/test-mode/face). The clip is prepared first with run-face.ps1 --prepare.
#   python bake.py <avatar dir> probe <speech.wav>   what mouths this face makes for a stretch of speech: picks a grid of shapes
#   python bake.py <avatar dir> bake <out dir>       every shape for every frame of the clip, one sheet a frame, and face.json
# Then fit.py, on any computer: as the model leaves them, the lips never quite close and are not the film's colour.
import json, os, sys, wave
sys.path.insert(0, "/svc"); os.chdir("/rt/MuseTalk"); sys.path.insert(0, "/rt/MuseTalk")
import cv2, numpy as np, torch
from face_service import Avatar, Engine, SHARP
adir, mode, arg = sys.argv[1:4]
OPENS, WIDES = 8, 3  # how far the mouth is open, and round / plain / spread

def lips(pose, img):
    from mmpose.apis import inference_topdown
    from mmpose.structures import merge_data_samples
    p = merge_data_samples(inference_topdown(pose, img)).pred_instances.keypoints[0][23:91]
    face = np.linalg.norm(p[16] - p[0]); return float(np.linalg.norm(p[62] - p[66]) / face), float(np.linalg.norm(p[48] - p[54]) / face)

eng = Engine(); av = Avatar(adir); av.load(eng)
if mode == "probe":
    from mmpose.apis import init_model
    pose = init_model("./musetalk/utils/dwpose/rtmpose-l_8xb32-270e_coco-ubody-wholebody-384x288.py", "./models/dwpose/dw-ll_ucoco_384.pth", device="cuda")
    with wave.open(arg) as w: assert w.getframerate() == 16000 and w.getnchannels() == 1; pcm = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768
    ch = eng.chunks(pcm, av.fps); u, pics, m = 0, [], []
    for i in range(0, len(ch), 8):
        c = ch[i:i + 8].to(eng.dev, eng.dtype)
        for f in eng.faces(av.lat[u:u + 1].repeat(len(c), 1, 1, 1), c): img = av.composite(u, f); pics.append(img); m.append(lips(pose, img))
    m = np.array(m); print("frames", len(m), "open", np.percentile(m[:, 0], [0, 10, 50, 90, 100]).round(3), "width", np.percentile(m[:, 1], [0, 10, 50, 90, 100]).round(3))
    lo, hi = np.percentile(m[:, 0], [1, 98]); a, b = np.percentile(m[:, 1], [6, 94]); shut = int(np.argmin(np.abs(m[:, 0] - lo) * 4 + np.abs(m[:, 1] - np.median(m[:, 1]))))
    grid = {"shut": shut, "open": []}
    # "oo" is the narrowest mouth that is still well parted; the others are the most open mouth of their width. The steps between are mixed in the model's own terms
    parted = m[:, 0] >= lo + 0.35 * (hi - lo); grid["open"].append(int(np.argmin(np.where(parted, m[:, 1], 9))))
    for wt in (float(np.median(m[:, 1])), b): grid["open"].append(int(np.argmax(np.minimum(m[:, 0], hi) / (hi - lo) - 1.6 * np.abs(m[:, 1] - wt) / (b - a))))
    print("grid", grid, [m[i].round(3).tolist() for i in [shut] + grid["open"]])
    torch.save({"shut": ch[shut].cpu(), "open": ch[grid["open"]].cpu()}, os.path.join(adir, "shapes.pt"))
    ya, yb, xa, xb = av.box[u]; cv2.imwrite("/rt/out/probe.jpg", np.hstack([pics[i][ya - 60:yb + 40, xa - 40:xb + 40] for i in [shut] + grid["open"]]))
else:
    s = torch.load(os.path.join(adir, "shapes.pt")); shut = s["shut"].to(eng.dev, eng.dtype); full = s["open"].to(eng.dev, eng.dtype)
    shapes = [shut + (full[w] - shut) * (o / (OPENS - 1)) for w in range(WIDES) for o in range(OPENS)]
    pw = max(b[3] - b[2] for b in av.box); ph = max(b[1] - b[0] for b in av.box); cols = OPENS; rows = WIDES
    os.makedirs(arg, exist_ok=True); boxes, size = [], 0
    for u in range(av.n):
        faces = []
        for i in range(0, len(shapes), 8): c = torch.stack(shapes[i:i + 8]); faces += list(eng.faces(av.lat[u:u + 1].repeat(len(c), 1, 1, 1), c))
        ya, yb, xa, xb = av.box[u]; xa = min(xa, av.W - pw); ya = min(ya, av.H - ph); boxes.append([xa, ya])
        sheet = np.zeros((av.H + rows * ph, max(av.W, cols * pw), 3), np.uint8); sheet[:av.H, :av.W] = av.frames[u]
        for k, f in enumerate(faces): y, x = av.H + (k // cols) * ph, (k % cols) * pw; sheet[y:y + ph, x:x + pw] = av.composite(u, f)[ya:ya + ph, xa:xa + pw]
        jpg = cv2.imencode(".webp", sheet, [cv2.IMWRITE_WEBP_QUALITY, 82])[1].tobytes(); size += len(jpg); open(f"{arg}/{u:03d}.webp", "wb").write(jpg)
        if u % 40 == 0: print("frame", u, "of", av.n, flush=True)
    json.dump({"n": av.n, "fps": av.fps, "w": av.W, "h": av.H, "pw": pw, "ph": ph, "opens": OPENS, "wides": WIDES, "at": boxes}, open(f"{arg}/face.json", "w")); print("done", av.n, "sheets", size // 1024 // 1024, "MB")
