# Every frame of a recorded take, mouth zoomed, in order, as contact sheets: how to look at a take before
# anyone else does. A strip of whole frames at screen size hides what a zoomed mouth shows at once (the
# "two sets of lips" of 2026-12-13 passed a frame strip and failed the first look at full size).
# Run inside the ew-face image (it has OpenCV):
#   python mouth_sheet.py TAKE.mp4 OUT_PREFIX AVATAR_DIR [FIRST LAST]
# AVATAR_DIR is the prepared avatar the take was made with: its stored lip position centres the crop.
# Writes OUT_PREFIX-1.jpg, -2.jpg ... with 56 frames each, numbered. Read every sheet, and look hardest at
# the frames where speech starts and stops.
import pickle, sys
import cv2
import numpy as np

take, prefix, avatar = sys.argv[1], sys.argv[2], sys.argv[3]
first = int(sys.argv[4]) if len(sys.argv) > 4 else 0
last = int(sys.argv[5]) if len(sys.argv) > 5 else 10 ** 9
with open(avatar + "/avatar.pkl", "rb") as f:
    lips = np.array(pickle.load(f)["mouths"])
cx, cy = float(np.median((lips[:, 0] + lips[:, 2]) / 2)), float(np.median((lips[:, 1] + lips[:, 3]) / 2))
W, H, ZOOM, COLS, ROWS = 190, 150, 1.5, 7, 8
x0, y0 = int(cx - W / 2), int(cy - H * 0.42)

cap = cv2.VideoCapture(take)
tiles, k, sheet = [], 0, 0


def flush():
    global tiles, sheet
    if not tiles:
        return
    while len(tiles) % COLS:
        tiles.append(np.zeros_like(tiles[0]))
    sheet += 1
    cv2.imwrite(f"{prefix}-{sheet}.jpg", np.vstack([np.hstack(tiles[r:r + COLS]) for r in range(0, len(tiles), COLS)]),
                [cv2.IMWRITE_JPEG_QUALITY, 92])
    tiles = []


while True:
    ok, frame = cap.read()
    if not ok or k > last:
        break
    if k >= first:
        c = cv2.resize(frame[max(0, y0):y0 + H, max(0, x0):x0 + W], None, fx=ZOOM, fy=ZOOM, interpolation=cv2.INTER_CUBIC)
        cv2.putText(c, str(k), (4, 14), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 255, 255), 1, cv2.LINE_AA)
        tiles.append(c)
        if len(tiles) == COLS * ROWS:
            flush()
    k += 1
flush()
print(f"{k} frames read, {sheet} sheets written as {prefix}-N.jpg")
