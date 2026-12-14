# Is this a usable silent base clip? Per frame: how open the mouth is, how open the eyes are (blinks), where the head is.
# Run inside the ew-face image with the MuseTalk folder mounted at /rt/MuseTalk:  python check_base.py clip.mp4 [more.mp4]
# A good base: inner-lip gap 0 throughout, blinks every second or two, the head moving a few pixels.
import os, sys
os.chdir("/rt/MuseTalk"); sys.path.insert(0, "/rt/MuseTalk")
import cv2, numpy as np
from mmpose.apis import inference_topdown, init_model
from mmpose.structures import merge_data_samples
pose = init_model("./musetalk/utils/dwpose/rtmpose-l_8xb32-270e_coco-ubody-wholebody-384x288.py",
                  "./models/dwpose/dw-ll_ucoco_384.pth", device="cuda")
def ear(lm, a):   # eye aspect ratio: eyelid opening over eye width
    p = lm[a:a + 6]
    return (np.linalg.norm(p[1] - p[5]) + np.linalg.norm(p[2] - p[4])) / (2 * np.linalg.norm(p[0] - p[3]) + 1e-6)
def scan(path, a=0, b=10**9):
    cap, rows, i = cv2.VideoCapture(path), [], 0
    while True:
        ok, fr = cap.read()
        if not ok: break
        if a <= i <= b:
            lm = merge_data_samples(inference_topdown(pose, fr)).pred_instances.keypoints[0][23:91]
            fh = float(lm[8, 1] - lm[27, 1]) or 1.0
            rows.append([i, (lm[66, 1] - lm[62, 1]) / fh, (lm[57, 1] - lm[51, 1]) / fh, (ear(lm, 36) + ear(lm, 42)) / 2,
                         lm[30, 0], lm[30, 1], lm[:, 0].max() - lm[:, 0].min(), lm[8, 1] - lm[30, 1]])
        i += 1
    return np.array(rows, dtype=np.float64)
def report(name, r):
    gap, lip, eye = r[:, 1], r[:, 2], r[:, 3]
    print(f"{name}: {len(r)} frames, face {np.median(r[:, 6]):.0f} px wide")
    print(f"  inner-lip gap / face height: median {np.median(gap):.3f}  p95 {np.percentile(gap, 95):.3f}  max {gap.max():.3f}")
    print(f"  outer-lip height / face height: median {np.median(lip):.3f}  min {lip.min():.3f}  max {lip.max():.3f}  spread {lip.std():.4f}")
    print(f"  chin-to-nose px: min {r[:, 7].min():.0f} max {r[:, 7].max():.0f}  (a jaw that drops shows here)")
    med = np.median(eye); shut = eye < 0.62 * med
    starts = [int(r[k, 0]) for k in range(len(r)) if shut[k] and (k == 0 or not shut[k - 1])]
    print(f"  eyes: median openness {med:.3f}, min {eye.min():.3f}; blinks at frames {starts}")
    print(f"  head (nose tip): x range {np.ptp(r[:, 4]):.0f} px, y range {np.ptp(r[:, 5]):.0f} px, largest step {np.abs(np.diff(r[:, 4:6], axis=0)).max():.1f} px")
    return r
for path in sys.argv[1:]:
    report(path, scan(path))
