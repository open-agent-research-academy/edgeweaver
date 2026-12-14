#!/usr/bin/env python3
# face_service.py - TEST MODE: realtime talking-face renderer (stand-in face, machinery test).
#
# Wraps MuseTalk 1.5 (github.com/TMElyralab/MuseTalk, MIT) in a streaming service. MuseTalk
# regenerates only the mouth region (256x256) of an existing video of a person; everything
# else on screen is that video's own footage. This file adds what a live conversation needs:
#
#   ONE TIMELINE. The service owns a continuous stream at the avatar's frame rate. Frame k
#   always sits on base-clip frame u(k) (the clip played forward then backward, forever), so
#   the head never jumps between "idle" and "speaking". Idle frames are rendered once, at
#   preparation, with silence as the audio (closed mouth); speech frames are rendered live.
#   Each speech frame carries its own slice of audio (24 kHz PCM), so picture and sound are
#   tied together by construction and cannot drift.
#
# Modes (run inside the ew-face container, cwd = the MuseTalk checkout):
#   --prepare  --avatar DIR   one-time: landmarks, latents, masks, idle frames from DIR/source.mp4
#   --bench N  --avatar DIR   render speech frames for N seconds, report sustained frames/sec
#   --render IN.wav OUT.mp4 --avatar DIR   offline check of the look (idle, speech, idle)
#   --serve    --avatar DIR   WebSocket server: /media (frames+audio out), /control (speech in)
#
# No media, weights or model code live in this repo; they are mounted from EW_FACE_RUNTIME.
import argparse, asyncio, collections, io, json, math, os, pickle, queue, struct, subprocess, sys
import threading, time, wave
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np
import torch

MT = os.environ.get("MUSETALK_DIR", "/rt/MuseTalk")
os.chdir(MT)
sys.path.insert(0, MT)

SR = 24000            # stream audio rate; SR / fps must be a whole number of samples per frame
JPEG_Q = 88
B_FIRST, B_REST = 4, 8  # frames per GPU batch: small first batch to start speaking sooner
FLAG_SPEECH, FLAG_REPLACE = 1, 2
WARM_REAL_S = 10.0    # start-up: seconds of realistic rendering before the service reports ready
# Change matte (see Avatar.composite), "mouth_lo,mouth_hi,skin_lo,skin_hi,grow", differences on a 0..255 scale.
# The mouth zone is pasted as a whole, by how far the mouth is from the silent face (mouth_lo..mouth_hi), so open
# lips are never half-blended with the footage's closed ones. Cheeks and jaw are pasted only where they themselves
# moved (skin_lo..skin_hi), grown by `grow` pixels of the model's 256 px face. "off" disables the matte.
# skin_lo..skin_hi were 9..22 at first: on a head that moves naturally the model redraws the cheek beside the mouth
# a little differently on some sounds, and at that setting it was pasted as a smooth patch with the fold gone.
# 32..64 keeps the footage's own cheek there; open mouths looked the same at both settings.
MATTE = None if os.environ.get("EW_FACE_MATTE", "") == "off" else tuple(float(v) for v in os.environ.get("EW_FACE_MATTE", "4,10,32,64,7").split(","))
MATTE_K = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (int(MATTE[4]) | 1,) * 2) if MATTE else None
MOUTH_ZONE = tuple(float(v) for v in os.environ.get("EW_FACE_ZONE", "1.2,0.62").split(","))   # lips' zone: width x lip width, height x its width
FADE_FRAMES = 4       # a sentence's mouth fades in and out of the footage over this many frames
# Skin texture: the model's face is drawn at 256 px and comes back soft, without the footage's stubble and grain.
# The footage's own fine detail (what a blur of TEX_SIGMA px removes) is laid back over the redrawn skin, easing
# off where that spot moved (TEX_SKIN lo..hi on the same 0..255 difference scale; TEX_LIPS, stricter, inside the
# lips' zone, so a mouth that is open or moving gets none of the closed lips' detail).
TEX_SIGMA, TEX_GAIN, TEX_SKIN, TEX_LIPS = 3.0, float(os.environ.get("EW_FACE_TEX", "1.0")), (20.0, 60.0), (6.0, 18.0)
WAKE_SPIN_S = 5.0     # longest the GPU is kept busy waiting for speech after a 'wake'
SLACK_FRAMES = 7      # head start beyond the first batch: absorbs one slow batch without a gap in the sound
ROW0 = 10             # first latent row decoded (0 = whole face). 10: mean pixel difference 1.6/255 from a
                      # full decode over the rows the mask can show; 12 doubles that for 2 fps more
# the base image's conda ffmpeg has no H.264 encoder; the apt one does
FFMPEG = "/usr/bin/ffmpeg" if os.path.exists("/usr/bin/ffmpeg") else "ffmpeg"


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# ---------------------------------------------------------------- models
class Engine:
    def __init__(self):
        from musetalk.utils.utils import load_all_model
        from musetalk.utils.audio_processor import AudioProcessor
        from transformers import WhisperModel
        t = time.time()
        self.dev = torch.device("cuda")
        vae, unet, pe = load_all_model(
            unet_model_path="models/musetalkV15/unet.pth", vae_type="sd-vae",
            unet_config="models/musetalkV15/musetalk.json", device=self.dev)
        self.pe = pe.half().to(self.dev)
        vae.vae = vae.vae.half().to(self.dev)
        unet.model = unet.model.half().to(self.dev)
        self.vae, self.unet = vae, unet
        self.dtype = unet.model.dtype
        self.ts = torch.tensor([0], device=self.dev)
        self.ap = AudioProcessor(feature_extractor_path="models/whisper")
        self.whisper = WhisperModel.from_pretrained("models/whisper").to(device=self.dev, dtype=self.dtype).eval()
        self.whisper.requires_grad_(False)
        torch.backends.cudnn.benchmark = True
        # Measured with --profile on a laptop RTX 3080 (2026-12-13): the image decoder is 69% of
        # the frame time. Decoding only the part of the face the paste-back mask uses (latent rows
        # from ROW0 down, see decode()) took 22 -> 28 fps. NHWC layout helps the mouth model
        # (74 -> 65 ms per 8 frames) and slightly hurts the decoder, so only the mouth model gets it.
        self.cl = os.environ.get("EW_FACE_CL", "1") == "1"
        self.row0 = int(os.environ.get("EW_FACE_ROW0", str(ROW0)))
        if self.cl:
            unet.model = unet.model.to(memory_format=torch.channels_last)
        self.scale = float(vae.vae.config.scaling_factor)
        log(f"models loaded in {time.time() - t:.1f}s, VRAM {torch.cuda.memory_allocated() / 1e9:.2f} GB")

    @torch.no_grad()
    def chunks(self, audio16, fps):
        """16 kHz float32 audio -> per-video-frame audio features [T, 50, 384]."""
        seg = 30 * 16000
        feats = []
        for i in range(0, len(audio16), seg):
            f = self.ap.feature_extractor(audio16[i:i + seg], return_tensors="pt", sampling_rate=16000).input_features
            feats.append(f.to(dtype=self.dtype))
        return self.ap.get_whisper_chunk(feats, self.dev, self.dtype, self.whisper, len(audio16), fps=fps,
                                         audio_padding_length_left=2, audio_padding_length_right=2)

    @torch.no_grad()
    def faces(self, latents, chunks):
        """latents [b,8,32,32], chunks [b,50,384] -> uint8 BGR faces (lower part, see decode)."""
        af = self.pe(chunks)
        pred = self.unet.model(latents, self.ts, encoder_hidden_states=af).sample
        return self.decode(pred)

    @torch.no_grad()
    def decode(self, pred, row0=None):
        """mouth latents [b,4,32,32] -> uint8 BGR faces [b, 256 - 8*row0, 256, 3]: the face from
        pixel row 8*row0 down. The paste-back mask is zero above the middle of the face box, so
        the top of the generated face is never shown and need not be decoded."""
        r = self.row0 if row0 is None else row0
        z = (pred[:, :, r:, :] / self.scale).to(self.vae.vae.dtype).contiguous()
        img = self.vae.vae.decode(z).sample
        img = ((img / 2 + 0.5).clamp(0, 1) * 255).round().to(torch.uint8)
        return img.permute(0, 2, 3, 1).flip(-1).cpu().numpy()


def write_big(path, data):
    """a bind mount from Windows can fail on one huge write; write in 1 MB pieces."""
    with open(path, "wb") as f:
        for i in range(0, len(data), 1 << 20):
            f.write(data[i:i + (1 << 20)])


def to16k(pcm24):
    from scipy.signal import resample_poly
    return resample_poly(pcm24.astype(np.float32) / 32768.0, 2, 3).astype(np.float32)


def read_video(path, max_frames=None):
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS)
    frames = []
    while True:
        ok, f = cap.read()
        if not ok or (max_frames and len(frames) >= max_frames):
            break
        frames.append(f)
    cap.release()
    return frames, fps


# ---------------------------------------------------------------- avatar
class Avatar:
    def __init__(self, adir):
        self.dir = adir

    # one-time preparation -------------------------------------------------
    def prepare(self, eng, max_seconds=30.0, extra_margin=10, box_smooth=0.0):
        from mmpose.apis import inference_topdown, init_model
        from mmpose.structures import merge_data_samples
        from musetalk.utils.face_parsing import FaceParsing
        from musetalk.utils.blending import get_image_prepare_material
        src = os.path.join(self.dir, "source.mp4")
        frames, fps_f = read_video(src)
        fps = int(round(fps_f))
        assert SR % fps == 0, f"{fps} fps does not divide {SR} Hz"
        frames = frames[: int(max_seconds * fps)]
        n = len(frames)
        H, W = frames[0].shape[:2]
        log(f"prepare: {n} frames {W}x{H} at {fps} fps from {src}")

        pose = init_model("./musetalk/utils/dwpose/rtmpose-l_8xb32-270e_coco-ubody-wholebody-384x288.py",
                          "./models/dwpose/dw-ll_ucoco_384.pth", device="cuda")
        fp = FaceParsing(left_cheek_width=90, right_cheek_width=90)
        coords, crops, masks, lats, boxes, lips = [], [], [], [], [], []
        for frame in frames:
            res = merge_data_samples(inference_topdown(pose, frame))
            lm = res.pred_instances.keypoints[0][23:91].astype(np.int32)   # 68 face points
            half = lm[29]                                                  # nose bridge: top of the mouth half
            half_dist = int(lm[:, 1].max()) - int(half[1])
            boxes.append([int(lm[:, 0].min()), int(half[1]) - half_dist, int(lm[:, 0].max()), int(lm[:, 1].max()) + extra_margin])
            lips.append([lm[48:68, 0].min(), lm[48:68, 1].min(), lm[48:68, 0].max(), lm[48:68, 1].max()])
        lips = np.array(lips, dtype=np.float64)
        boxes = np.array(boxes, dtype=np.float64)
        if box_smooth > 0:
            # The landmark model answers in steps of about two pixels, so on a nearly still head the
            # face box hops between steps and the pasted mouth shivers. Smooth the boxes over time.
            r = int(math.ceil(box_smooth * 3))
            w = np.exp(-0.5 * (np.arange(-r, r + 1) / box_smooth) ** 2); w /= w.sum()
            pad = np.pad(boxes, ((r, r), (0, 0)), mode="edge")
            raw = boxes.copy()
            boxes = np.stack([np.convolve(pad[:, c], w, mode="valid") for c in range(4)], axis=1)
            lpad = np.pad(lips, ((r, r), (0, 0)), mode="edge")       # the lips' box follows the head the same way
            lips = np.stack([np.convolve(lpad[:, c], w, mode="valid") for c in range(4)], axis=1)
            log(f"  face boxes smoothed over time (sigma {box_smooth} frames): largest move {np.abs(boxes - raw).max():.1f} px")
        mouths = []
        for i, frame in enumerate(frames):
            x1, y1, x2, y2 = (int(round(v)) for v in boxes[i])
            y1, y2 = max(0, y1), min(y2, H)
            assert x2 > x1 and y2 > y1 and x1 >= 0, f"bad face box on frame {i}: {(x1, y1, x2, y2)}"
            mouths.append(tuple(float(v) for v in lips[i]))                                  # lip box, frame pixels
            coords.append((x1, y1, x2, y2))
            crop = cv2.resize(frame[y1:y2, x1:x2], (256, 256), interpolation=cv2.INTER_LANCZOS4)
            lats.append(eng.vae.get_latents_for_unet(crop))
            mask, crop_box = get_image_prepare_material(frame, [x1, y1, x2, y2], fp=fp, mode="jaw")
            masks.append(mask)
            crops.append(tuple(int(v) for v in crop_box))
            if i % 50 == 0:
                log(f"  frame {i}/{n} box {(x1, y1, x2, y2)}")
        lat = torch.cat(lats, dim=0)
        del pose, fp
        torch.cuda.empty_cache()

        self.fps, self.n, self.W, self.H = fps, n, W, H
        self.frames, self.coords, self.crops, self.masks, self.mouths = frames, coords, crops, masks, mouths
        self.lat = lat.to(eng.dev, eng.dtype)

        # the model's own face for SILENCE on every base frame: what it draws when the audio asks for nothing
        ch = eng.chunks(np.zeros(int(math.ceil(n / fps * 16000)) + 1600, dtype=np.float32), fps)
        silent = []
        for j in range(0, n, B_REST):
            idx = list(range(j, min(j + B_REST, n)))
            silent += list(eng.faces(self.lat[idx], ch[j:j + len(idx)]))
        self.silent = [np.ascontiguousarray(f) for f in silent]
        self._derive()
        idle = [self.encode(u, f) for u, f in enumerate(self.silent)]      # idle frames, rendered once
        write_big(os.path.join(self.dir, "avatar.pkl"),
                  pickle.dumps({"coords": coords, "crops": crops, "masks": masks, "idle": idle, "silent": self.silent, "mouths": mouths}, protocol=4))
        buf = io.BytesIO()
        torch.save(lat.cpu(), buf)
        write_big(os.path.join(self.dir, "latents.pt"), buf.getvalue())
        with open(os.path.join(self.dir, "meta.json"), "w") as f:
            json.dump({"fps": fps, "n": n, "width": W, "height": H, "source": "source.mp4",
                       "model": "MuseTalk 1.5", "box_smooth": box_smooth, "face_px": [coords[0][2] - coords[0][0], coords[0][3] - coords[0][1]]}, f)
        self.idle = idle
        log(f"prepare done: {n} frames, face box about {coords[0][2] - coords[0][0]}x{coords[0][3] - coords[0][1]} px, "
            f"idle JPEG avg {sum(map(len, idle)) // n // 1024} KB")

    # load a prepared avatar ---------------------------------------------
    def load(self, eng):
        with open(os.path.join(self.dir, "meta.json")) as f:
            meta = json.load(f)
        with open(os.path.join(self.dir, "avatar.pkl"), "rb") as f:
            d = pickle.load(f)
        self.fps, self.n, self.W, self.H = meta["fps"], meta["n"], meta["width"], meta["height"]
        self.silent, self.mouths = d.get("silent"), d.get("mouths")
        self.frames, _ = read_video(os.path.join(self.dir, meta["source"]), self.n)
        assert len(self.frames) == self.n, "source.mp4 changed since preparation; run --prepare again"
        self.coords, self.crops, self.masks, self.idle = d["coords"], d["crops"], d["masks"], d["idle"]
        self.lat = torch.load(os.path.join(self.dir, "latents.pt")).to(eng.dev, eng.dtype)
        self._derive()
        log(f"avatar loaded: {self.n} frames {self.W}x{self.H} at {self.fps} fps (loop {2 * self.n / self.fps:.1f}s)")

    def _derive(self):
        self.spf = SR // self.fps
        self.clip, self.maskf = [], []
        for (xs, ys, xe, ye), m in zip(self.crops, self.masks):
            cx0, cy0, cx1, cy1 = max(xs, 0), max(ys, 0), min(xe, self.W), min(ye, self.H)
            self.clip.append((cx0, cy0, cx1, cy1))
            self.maskf.append((m[cy0 - ys:cy1 - ys, cx0 - xs:cx1 - xs].astype(np.float32) / 255.0)[:, :, None])
        # Change matte (see composite): per base frame, the blurred silent face and a broad colour correction.
        self.sblur = self.resid = self.core = self.tex = None
        if MATTE and getattr(self, "silent", None) is not None and getattr(self, "mouths", None):
            self.sblur, self.resid, self.core, self.tex = [], [], [], []
            for (x1, y1, x2, y2), frame, sf, (lx1, ly1, lx2, ly2) in zip(self.coords, self.frames, self.silent, self.mouths):
                h = sf.shape[0]
                # the lips' zone as an ellipse in the model's 256x256 face: the lip corners, and room below for an open mouth
                sx, sy = 256.0 / (x2 - x1), 256.0 / (y2 - y1)
                rx = MOUTH_ZONE[0] * (lx2 - lx1) / 2 * sx + 4
                ry = MOUTH_ZONE[1] * (rx / sx) * sy
                mx, my = ((lx1 + lx2) / 2 - x1) * sx, ((ly1 + ly2) / 2 - y1) * sy + 0.2 * ry
                top = y1 + int(round((256 - h) / 256.0 * (y2 - y1)))
                skin = frame[top:y2, x1:x2].astype(np.float32)
                self.tex.append((skin - cv2.GaussianBlur(skin, (0, 0), TEX_SIGMA)) * TEX_GAIN)
                orig = cv2.resize(frame[y1:y2, x1:x2], (256, 256), interpolation=cv2.INTER_AREA)[256 - h:].astype(np.float32)
                g = sf.astype(np.float32)
                self.sblur.append(cv2.GaussianBlur(g, (0, 0), 3))
                self.resid.append(cv2.GaussianBlur(orig - g, (0, 0), 8))
                yy, xx = np.mgrid[256 - h:256, 0:256].astype(np.float32)
                inside = (((xx - mx) / rx) ** 2 + ((yy - my) / ry) ** 2 <= 1.0).astype(np.float32)
                self.core.append(cv2.GaussianBlur(inside, (0, 0), 6))

    def u(self, k):
        """stream frame k -> base clip frame (ping-pong loop)."""
        i = k % (2 * self.n)
        return i if i < self.n else 2 * self.n - 1 - i

    def composite(self, u, face, fade=1.0):
        """paste a generated 256x256 mouth-half face back onto base frame u (soft jaw mask).

        Change matte: the model redraws the whole lower face softer and a little greyer than the
        footage, which shows as a blurred patch below the nose. So only what the AUDIO moved is
        pasted, judged against the model's own silent face for the same frame: the mouth zone as a
        whole (by how far the mouth is from silent), cheeks and jaw only where they themselves
        moved. Everything else stays the footage, and an idle face is the footage untouched.
        `fade` (0..1) eases a sentence's first and last frames in and out of the footage."""
        x1, y1, x2, y2 = self.coords[u]
        cx0, cy0, cx1, cy1 = self.clip[u]
        out = self.frames[u].copy()
        region = out[cy0:cy1, cx0:cx1]
        fl = region.astype(np.float32)
        base = fl.copy()
        top = y1 + int(round((256 - face.shape[0]) / 256.0 * (y2 - y1)))   # face may be its lower part only
        m = self.maskf[u]
        if self.sblur is not None:
            g = face.astype(np.float32)
            d = np.abs(cv2.GaussianBlur(g, (0, 0), 3) - self.sblur[u]).max(axis=2)   # how far the audio moved each spot
            core = self.core[u]
            mouth = min(1.0, max(0.0, (float((d * core).max()) - MATTE[0]) / (MATTE[1] - MATTE[0])))
            a = np.clip((d - MATTE[2]) / (MATTE[3] - MATTE[2]), 0.0, 1.0)
            a = np.maximum(cv2.GaussianBlur(cv2.dilate(a, MATTE_K), (0, 0), 5), core * mouth) * fade
            if a.max() < 0.02:
                return out                                                         # nothing moved: the footage itself
            face = np.clip(g + self.resid[u], 0, 255)                               # the model's colour cast, taken out
            am = np.zeros(region.shape[:2], np.float32)
            am[top - cy0:y2 - cy0, x1 - cx0:x2 - cx0] = cv2.resize(a, (x2 - x1, y2 - top))
            m = m * am[:, :, None]
            lo = TEX_SKIN[0] + (TEX_LIPS[0] - TEX_SKIN[0]) * core
            hi = TEX_SKIN[1] + (TEX_LIPS[1] - TEX_SKIN[1]) * core
            wt = np.clip(1.0 - (d - lo) / (hi - lo), 0.0, 1.0)                              # where the footage's texture goes back
            face = cv2.resize(face, (x2 - x1, y2 - top)) + cv2.resize(wt, (x2 - x1, y2 - top))[:, :, None] * self.tex[u]
            fl[top - cy0:y2 - cy0, x1 - cx0:x2 - cx0] = np.clip(face, 0, 255)
            region[...] = (fl * m + base * (1.0 - m) + 0.5).astype(np.uint8)
            return out
        fl[top - cy0:y2 - cy0, x1 - cx0:x2 - cx0] = cv2.resize(face, (x2 - x1, y2 - top))
        region[...] = (fl * m + base * (1.0 - m) + 0.5).astype(np.uint8)
        return out

    def encode(self, u, face, fade=1.0):
        return cv2.imencode(".jpg", self.composite(u, face, fade), [cv2.IMWRITE_JPEG_QUALITY, JPEG_Q])[1].tobytes()


# ---------------------------------------------------------------- live service
class Utt:
    def __init__(self, uid, pcm, spf):
        self.id = uid
        pad = (-len(pcm)) % spf
        self.pcm = np.concatenate([pcm, np.zeros(pad, dtype=np.int16)]) if pad else pcm
        self.n = len(self.pcm) // spf
        self.frames = [None] * self.n
        self.base_k = self.start_k = None
        self.cancelled = False
        self.underruns = 0
        self.t_recv = time.monotonic()
        self.started = False


class Service:
    def __init__(self, eng, av, loop):
        self.eng, self.av, self.loop = eng, av, loop
        self.fps, self.spf = av.fps, av.spf
        self.t0 = time.monotonic()
        self.lock = threading.Lock()
        self.rq = queue.Queue()
        self.pending = set()                 # every utterance not yet finished or cancelled
        self.sched = collections.deque()     # utterances with a place on the timeline, in order
        self.plan_end = 0
        self.batch_est = 0.30                # seconds for the first GPU batch; measured as we go
        self.pool = ThreadPoolExecutor(max_workers=6)
        self.media, self.control = set(), set()
        self.flush_req = False
        self.rec = None
        self.fps_ema = None
        self.t_gpu = time.monotonic()
        self.zero16 = np.zeros(16000, dtype=np.float32)
        threading.Thread(target=self.render_loop, daemon=True).start()

    def k_now(self):
        return int((time.monotonic() - self.t0) * self.fps)

    # ---- render thread: audio in, speech frames out
    def render_loop(self):
        while True:
            utt = self.rq.get()
            if utt is None:                          # wake: see wake()
                t, n = time.monotonic(), 0
                ch = self.eng.chunks(self.zero16, self.fps)[:4]
                while self.rq.empty() and time.monotonic() - t < WAKE_SPIN_S:
                    self.eng.faces(self.av.lat[[0, 1, 2, 3]], ch)     # keep the GPU at speed until the speech arrives
                    n += 1
                log(f"wake: kept the GPU busy {(time.monotonic() - t) * 1000:.0f} ms ({n} batches)")
                continue
            try:
                self.render(utt)
                self.t_gpu = time.monotonic()
            except Exception as e:  # keep the service alive; the utterance is dropped
                log("render error:", repr(e))
                utt.cancelled = True
                self.emit({"type": "error", "id": utt.id, "error": repr(e)})

    def render(self, utt):
        if utt.cancelled or utt.n == 0:
            self.pending.discard(utt)
            return
        ta = time.monotonic()
        ch = self.eng.chunks(to16k(utt.pcm), self.fps)
        if ch.shape[0] < utt.n:
            ch = torch.cat([ch, ch[-1:].repeat(utt.n - ch.shape[0], 1, 1)], dim=0)
        tw = time.monotonic()
        with self.lock:
            if utt.cancelled:
                self.pending.discard(utt)
                return
            # head start: the first batch, plus (when rendering is not comfortably faster than playback)
            # enough frames that the whole sentence stays ahead of the stream
            r = self.fps_ema or self.fps * 1.15
            lead = math.ceil(self.batch_est * 1.5 * self.fps) + SLACK_FRAMES + math.ceil(utt.n * max(0.0, self.fps * 1.08 / r - 1.0))
            utt.base_k = utt.start_k = max(self.plan_end, self.k_now() + lead)
            self.plan_end = utt.base_k + utt.n
            self.sched.append(utt)
        self.emit({"type": "scheduled", "id": utt.id, "frames": utt.n, "audioMs": round((tw - ta) * 1000),
                   "leadMs": round((utt.base_k - self.k_now()) / self.fps * 1000)})
        j, first, t_all, tail, slow = 0, True, time.monotonic(), [], 0.0
        while j < utt.n and not utt.cancelled:
            b = min(B_FIRST if first else B_REST, utt.n - j)
            idx = [self.av.u(utt.base_k + j + i) for i in range(b)]
            t1 = time.monotonic()
            faces = self.eng.faces(self.av.lat[idx], ch[j:j + b])
            if not first:
                slow = max(slow, time.monotonic() - t1)
            # paste-back + JPEG go to the CPU pool; the GPU starts the next batch meanwhile
            tail = [self.pool.submit(self._put, utt, j + i, u, f) for i, (u, f) in enumerate(zip(idx, faces))]
            if first:
                for f in tail:
                    f.result()
                self.batch_est = 0.6 * self.batch_est + 0.4 * (time.monotonic() - t1)
                first = False
            j += b
        for f in tail:
            f.result()
        dt = time.monotonic() - t_all
        if j:
            r = j / dt
            self.fps_ema = r if self.fps_ema is None else 0.7 * self.fps_ema + 0.3 * r
            utt.render_fps = r
            log(f"utt {utt.id}: {utt.n} frames ({utt.n / self.fps:.1f} s), features {(tw - ta) * 1000:.0f} ms, "
                f"head start {lead} frames, rendered at {r:.1f} fps, slowest batch {slow * 1000:.0f} ms")

    def _put(self, utt, i, u, face):
        utt.frames[i] = self.av.encode(u, face, min(1.0, (i + 1) / FADE_FRAMES, (utt.n - i) / FADE_FRAMES))

    # ---- timeline: what goes out for stream frame k
    def frame_for(self, k):
        with self.lock:
            while self.sched:
                cur = self.sched[0]
                if cur.cancelled:
                    self.sched.popleft(); self.pending.discard(cur)
                    continue
                if k < cur.start_k:
                    break
                j = k - cur.start_k
                if j >= cur.n:                       # finished: next one may not start in the past
                    self.sched.popleft(); self.pending.discard(cur)
                    self.emit({"type": "done", "id": cur.id, "underruns": cur.underruns,
                               "renderFps": round(getattr(cur, "render_fps", 0), 1)})
                    if cur.underruns:
                        log(f"utt {cur.id}: {cur.underruns} late frames")
                    if self.sched and self.sched[0].start_k < k:
                        self.sched[0].start_k = k
                    continue
                if cur.frames[j] is None:            # not rendered in time: hold the speech one frame
                    cur.start_k += 1
                    cur.underruns += 1
                    self.plan_end = max(self.plan_end, cur.start_k + cur.n)
                    if j > 0:                        # mid-sentence: freeze on the last mouth shape, not a closed mouth
                        return cur.frames[j - 1], b"", 0
                    break
                if not cur.started:
                    cur.started = True
                    self.emit({"type": "started", "id": cur.id,
                               "sinceRecvMs": round((time.monotonic() - cur.t_recv) * 1000)})
                return cur.frames[j], cur.pcm[j * self.spf:(j + 1) * self.spf].tobytes(), FLAG_SPEECH
        return self.av.idle[self.av.u(k)], b"", 0

    @staticmethod
    def pack(k, jpeg, pcm, flags):
        # 12-byte header: type, flags, pcm byte count, frame index, reserved; then pcm, then jpeg
        return struct.pack("<BBHII", 1, flags, len(pcm), k & 0xFFFFFFFF, 0) + pcm + jpeg

    async def streamer(self):
        k = self.k_now() + 1
        window = int(0.7 * self.fps)
        while True:
            d = self.t0 + k / self.fps - time.monotonic()
            if d > 0:
                await asyncio.sleep(d)
            elif d < -1.0:                           # the machine stalled: rejoin the present
                k = self.k_now() + 1
                continue
            if self.flush_req:                       # barge-in: overwrite frames already sent ahead
                self.flush_req = False
                self.broadcast_text({"type": "flush", "k": k})
                for kk in range(max(0, k - window), k):
                    self.broadcast(self.pack(kk, self.av.idle[self.av.u(kk)], b"", FLAG_REPLACE))
            jpeg, pcm, flags = self.frame_for(k)
            self.broadcast(self.pack(k, jpeg, pcm, flags))
            if self.rec:
                self.rec.put(jpeg, pcm)
            k += 1

    def broadcast(self, msg):
        for q in list(self.media):
            if q.full():
                try:
                    q.get_nowait()                   # a slow viewer drops its oldest frame
                except asyncio.QueueEmpty:
                    pass
            q.put_nowait(msg)

    def broadcast_text(self, obj):
        self.broadcast(json.dumps(obj))

    def emit(self, obj):
        """event to control clients; safe from any thread."""
        def send():
            s = json.dumps(obj)
            for ws in list(self.control):
                asyncio.ensure_future(self._safe_send(ws, s))
        self.loop.call_soon_threadsafe(send)

    async def _safe_send(self, ws, s):
        try:
            await ws.send(s)
        except Exception:
            self.control.discard(ws)

    def speak(self, uid, pcm):
        utt = Utt(uid, pcm, self.spf)
        self.pending.add(utt)
        self.rq.put(utt)

    def wake(self):
        """Measured: after a few idle seconds the first GPU call takes about a second and the next
        second or two run slow (the laptop GPU naps and ramps back up), which showed as a 0.2 s
        hiccup mid-sentence. The conversation server sends 'wake' when the person stops talking and
        again when the mind's first sentence appears; the render thread then keeps the GPU busy
        until the speech arrives (at most WAKE_SPIN_S), so the ramp is over before the first frame."""
        self.rq.put(None)

    def interrupt(self):
        with self.lock:
            for u in list(self.pending):
                u.cancelled = True
            self.pending.clear()
            self.sched.clear()
            self.plan_end = 0
        self.flush_req = True
        self.emit({"type": "interrupted"})

    # ---- websocket handlers
    async def handle(self, ws):
        path = getattr(ws, "path", "/media")
        if path.startswith("/control"):
            await self.handle_control(ws)
        else:
            await self.handle_media(ws)

    async def handle_media(self, ws):
        q = asyncio.Queue(maxsize=72)
        await ws.send(json.dumps({"type": "hello", "fps": self.fps, "sr": SR, "spf": self.spf,
                                  "width": self.av.W, "height": self.av.H, "k": self.k_now()}))
        self.media.add(q)
        log("media client connected")
        try:
            while True:
                await ws.send(await q.get())
        except Exception:
            pass
        finally:
            self.media.discard(q)
            log("media client gone")

    async def handle_control(self, ws):
        self.control.add(ws)
        await ws.send(json.dumps({"type": "hello", "fps": self.fps, "sr": SR, "frames": self.av.n,
                                  "width": self.av.W, "height": self.av.H}))
        log("control client connected")
        try:
            async for msg in ws:
                if isinstance(msg, (bytes, bytearray)):       # speak: [u32 header length][json][pcm s16le 24k mono]
                    hl = struct.unpack_from("<I", msg, 0)[0]
                    head = json.loads(bytes(msg[4:4 + hl]).decode())
                    pcm = np.frombuffer(msg, dtype=np.int16, offset=4 + hl, count=(len(msg) - 4 - hl) // 2).copy()
                    self.speak(head.get("id", ""), pcm)
                    continue
                m = json.loads(msg)
                if m["type"] == "interrupt":
                    self.interrupt()
                elif m["type"] == "wake":
                    self.wake()
                elif m["type"] == "record_start":
                    if self.rec:
                        self.rec.stop()
                    self.rec = Recorder(m.get("name", time.strftime("take-%Y%m%d-%H%M%S")), self.fps, self.spf)
                elif m["type"] == "record_stop" and self.rec:
                    rec, self.rec = self.rec, None
                    path = await self.loop.run_in_executor(None, rec.stop)
                    self.emit({"type": "recorded", "path": path})
                elif m["type"] == "stats":
                    await ws.send(json.dumps({"type": "stats", "renderFps": self.fps_ema, "batchEstMs": round(self.batch_est * 1000),
                                              "vramGB": round(torch.cuda.memory_allocated() / 1e9, 2), "viewers": len(self.media)}))
        except Exception as e:
            log("control client error:", repr(e))
        finally:
            self.control.discard(ws)
            log("control client gone")


class Recorder:
    """writes exactly what the stream sends (frames + their audio) to OUT/name.mp4."""
    def __init__(self, name, fps, spf):
        out = os.environ.get("EW_FACE_OUT", "/rt/out")
        os.makedirs(out, exist_ok=True)
        self.base = os.path.join(out, "".join(c for c in name if c.isalnum() or c in "-_"))
        self.spf = spf
        # live: keep the stream's own JPEGs untouched (an H.264 encode here took CPU from the renderer
        # and cost 6 fps); the mp4 is encoded in stop(), after the take
        self.ff = subprocess.Popen([FFMPEG, "-y", "-v", "error", "-f", "image2pipe", "-framerate", str(fps), "-c:v", "mjpeg",
                                    "-i", "pipe:0", "-c:v", "copy", self.base + ".video.mkv"],
                                   stdin=subprocess.PIPE)
        self.wav = wave.open(self.base + ".wav", "wb")
        self.wav.setnchannels(1); self.wav.setsampwidth(2); self.wav.setframerate(SR)
        self.q = queue.Queue()
        self.t = threading.Thread(target=self._run, daemon=True)
        self.t.start()

    def put(self, jpeg, pcm):
        self.q.put((jpeg, pcm))

    def _run(self):
        silence = b"\0" * (self.spf * 2)
        while True:
            item = self.q.get()
            if item is None:
                return
            self.ff.stdin.write(item[0])
            self.wav.writeframes(item[1] or silence)

    def stop(self):
        self.q.put(None)
        self.t.join()
        self.ff.stdin.close(); self.ff.wait(); self.wav.close()
        out = self.base + ".mp4"
        subprocess.run([FFMPEG, "-y", "-v", "error", "-i", self.base + ".video.mkv", "-i", self.base + ".wav",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "17", "-c:a", "aac", "-b:a", "160k",
                        "-shortest", "-movflags", "+faststart", out], check=False)
        for p in (self.base + ".video.mkv", self.base + ".wav"):
            try:
                os.remove(p)
            except OSError:
                pass
        log("recorded", out)
        return out


# ---------------------------------------------------------------- modes
def gpu_line():
    try:
        return subprocess.run(["nvidia-smi", "--query-gpu=temperature.gpu,power.draw,utilization.gpu,clocks.current.graphics",
                               "--format=csv,noheader"], capture_output=True, text=True, timeout=5).stdout.strip()
    except Exception:
        return "n/a"


def profile(eng, av, batches=30, b=B_REST):
    """where the time goes per batch, and what decoding only the lower face costs in accuracy."""
    pcm = (np.random.default_rng(0).standard_normal(SR * 6) * 3000).astype(np.int16)
    ch = eng.chunks(to16k(pcm), av.fps)
    pool = ThreadPoolExecutor(max_workers=6)
    sync = torch.cuda.synchronize
    with torch.no_grad():
        idx = [av.u(i * 37) for i in range(b)]
        pred = eng.unet.model(av.lat[idx], eng.ts, encoder_hidden_states=eng.pe(ch[:b])).sample
        full = eng.decode(pred, 0).astype(np.int16)
        used = 116                                   # first face row the paste-back mask can touch
        for r in (8, 10, 12):
            part = eng.decode(pred, r).astype(np.int16)
            d = np.abs(part[:, used - 8 * r:] - full[:, used:])
            log(f"decode from latent row {r}: vs full decode over the used rows: mean diff {d.mean():.2f}, "
                f"99.9th pct {np.percentile(d, 99.9):.0f}, max {d.max()} (of 255)")
        for r in (0, 8, 10, 12):
            torch.cuda.reset_peak_memory_stats()
            tu = tv = tp = 0.0
            for it in range(batches + 5):
                idx = [av.u(it * b + i) for i in range(b)]
                lat, c = av.lat[idx], ch[(it * b) % 100:(it * b) % 100 + b]
                sync(); t0 = time.time()
                pred = eng.unet.model(lat, eng.ts, encoder_hidden_states=eng.pe(c)).sample
                sync(); t1 = time.time()
                faces = eng.decode(pred, r)
                sync(); t2 = time.time()
                list(pool.map(lambda a: av.encode(a[0], a[1]), zip(idx, faces)))
                t3 = time.time()
                if it >= 5:
                    tu += t1 - t0; tv += t2 - t1; tp += t3 - t2
            n = batches
            tot = (tu + tv + tp) / n
            log(f"profile batch {b} row0 {r} nhwc {int(eng.cl)}: mouth model {tu / n * 1000:.0f} ms, decoder {tv / n * 1000:.0f} ms, "
                f"paste+JPEG {tp / n * 1000:.0f} ms = {b / tot:.1f} fps serial; VRAM peak {torch.cuda.max_memory_allocated() / 1e9:.2f} GB | gpu: {gpu_line()}")


def bench(eng, av, seconds):
    """sustained speed of the live path: features + mouth model + paste-back + JPEG."""
    rng = np.random.default_rng(0)
    pcm = (rng.standard_normal(SR * 6) * 3000).astype(np.int16)        # 6 s 'sentence' (content does not affect speed)
    pool = ThreadPoolExecutor(max_workers=6)
    n = len(pcm) // av.spf
    t_end, k, rows, win_frames, win_t = time.time() + seconds, 0, [], 0, time.time()
    log(f"bench: {seconds}s, sentences of {n} frames, real time needs {av.fps} fps | gpu: {gpu_line()}")
    while time.time() < t_end:
        t0 = time.time()
        ch = eng.chunks(to16k(pcm), av.fps)
        t_audio = time.time() - t0
        j, first_batch = 0, None
        while j < n:
            b = min(B_FIRST if j == 0 else B_REST, n - j)
            idx = [av.u(k + j + i) for i in range(b)]
            t1 = time.time()
            faces = eng.faces(av.lat[idx], ch[j:j + b])
            tail = [pool.submit(av.encode, u, f) for u, f in zip(idx, faces)]   # as the live path does
            if first_batch is None:
                for f in tail:
                    f.result()
                first_batch = time.time() - t1
            j += b
        for f in tail:
            f.result()
        k += n
        win_frames += n
        if time.time() - win_t >= 15:
            r = win_frames / (time.time() - win_t)
            rows.append(r)
            log(f"  {len(rows) * 15:4d}s  {r:5.1f} fps  audio {t_audio * 1000:.0f} ms  first batch {first_batch * 1000:.0f} ms | gpu: {gpu_line()}")
            win_frames, win_t = 0, time.time()
    if rows:
        log(f"bench result: min {min(rows):.1f}  avg {sum(rows) / len(rows):.1f}  max {max(rows):.1f} fps over {len(rows)} windows; "
            f"VRAM peak {torch.cuda.max_memory_allocated() / 1e9:.2f} GB")


def render_file(eng, av, wav_in, mp4_out):
    """offline look check: 1 s idle, the speech, 1 s idle."""
    import soundfile as sf
    from scipy.signal import resample_poly
    a, sr = sf.read(wav_in, dtype="float32", always_2d=True)
    a = a.mean(axis=1)
    if sr != SR:
        g = math.gcd(sr, SR)
        a = resample_poly(a, SR // g, sr // g)
    pcm = (np.clip(a, -1, 1) * 32767).astype(np.int16)
    utt = Utt("file", pcm, av.spf)
    ch = eng.chunks(to16k(utt.pcm), av.fps)
    if ch.shape[0] < utt.n:
        ch = torch.cat([ch, ch[-1:].repeat(utt.n - ch.shape[0], 1, 1)], dim=0)
    os.environ["EW_FACE_OUT"] = os.path.dirname(os.path.abspath(mp4_out))
    rec = Recorder(os.path.splitext(os.path.basename(mp4_out))[0], av.fps, av.spf)
    lead = av.fps
    for k in range(lead):
        rec.put(av.idle[av.u(k)], b"")
    t = time.time()
    for j in range(0, utt.n, B_REST):
        b = min(B_REST, utt.n - j)
        idx = [av.u(lead + j + i) for i in range(b)]
        faces = eng.faces(av.lat[idx], ch[j:j + b])
        for i, (u, f) in enumerate(zip(idx, faces)):
            rec.put(av.encode(u, f, min(1.0, (j + i + 1) / FADE_FRAMES, (utt.n - j - i) / FADE_FRAMES)),
                    utt.pcm[(j + i) * av.spf:(j + i + 1) * av.spf].tobytes())
    log(f"rendered {utt.n} speech frames at {utt.n / (time.time() - t):.1f} fps")
    for k in range(lead + utt.n, lead + utt.n + lead):
        rec.put(av.idle[av.u(k)], b"")
    rec.stop()


async def serve(eng, av, port):
    import websockets
    svc = Service(eng, av, asyncio.get_running_loop())
    # warm the GPU path once so the first real sentence does not pay first-run costs
    warm = Utt("warm", np.zeros(SR, dtype=np.int16), av.spf)
    ch = eng.chunks(to16k(warm.pcm), av.fps)
    for b in list(range(1, B_REST + 1)) + [B_FIRST] * 3:      # every batch shape: cuDNN tunes itself per shape
        t = time.time()
        f = eng.faces(av.lat[list(range(b))], ch[:b])
        [av.encode(u, x) for u, x in zip(range(b), f)]
        svc.batch_est = time.time() - t
    # Then the real render path for a while. Measured: the first 10 to 15 seconds of rendering after
    # start run slow and stall once or twice for up to a second (the speed test's first window shows
    # it every time), whatever the shapes already warmed. Pay that here, not in the first reply.
    rng = np.random.default_rng(1)
    wch = eng.chunks(to16k((rng.standard_normal(SR * 4) * 3000).astype(np.int16)), av.fps)
    t_end, k, worst = time.time() + WARM_REAL_S, 0, 0.0
    while time.time() < t_end:
        j, tail, t_s = 0, [], time.time()
        while j < 96:
            b = min(B_FIRST if j == 0 else B_REST, 96 - j)
            idx = [av.u(k + j + i) for i in range(b)]
            t1 = time.time()
            f = eng.faces(av.lat[idx], wch[j:j + b])
            if k:
                worst = max(worst, time.time() - t1)
            tail = [svc.pool.submit(av.encode, u, x) for u, x in zip(idx, f)]
            j += b
        for x in tail:
            x.result()
        k += 96
        last_fps = 96 / (time.time() - t_s)
    svc.t_gpu = time.monotonic()
    log(f"warm: first batch {svc.batch_est * 1000:.0f} ms; real path {WARM_REAL_S:.0f} s, last sentence {last_fps:.1f} fps, "
        f"slowest batch after the first sentence {worst * 1000:.0f} ms")
    async with websockets.serve(svc.handle, "0.0.0.0", port, max_size=64 * 1024 * 1024, ping_interval=20):
        log(f"face service ready on :{port}  ({av.W}x{av.H} at {av.fps} fps)")
        await svc.streamer()


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--avatar", required=True, help="avatar folder holding source.mp4 (and the prepared cache)")
    p.add_argument("--prepare", action="store_true")
    p.add_argument("--max-seconds", type=float, default=30.0)
    p.add_argument("--box-smooth", type=float, default=0.0, help="prepare: smooth the face box over time, sigma in frames (for a nearly still base)")
    p.add_argument("--bench", type=int, default=0)
    p.add_argument("--profile", action="store_true")
    p.add_argument("--render", nargs=2, metavar=("IN_WAV", "OUT_MP4"))
    p.add_argument("--serve", action="store_true")
    p.add_argument("--port", type=int, default=8791)
    a = p.parse_args()
    eng = Engine()
    av = Avatar(a.avatar)
    if a.prepare:
        av.prepare(eng, a.max_seconds, box_smooth=a.box_smooth)
    else:
        av.load(eng)
    if a.profile:
        profile(eng, av)
    if a.bench:
        bench(eng, av, a.bench)
    if a.render:
        render_file(eng, av, a.render[0], a.render[1])
    if a.serve:
        asyncio.run(serve(eng, av, a.port))


if __name__ == "__main__":
    main()
