# voices.py - makes voices from a written description, never from a real person, and picks an audition field without anybody's taste.
# Plan: runs/alpha-v1-voice-audition-plan.md
#
#   python voices.py design  <job> --engine vox|qwen [--raw 12]   raw voices from <job>/description.txt, speaking <job>/reference.txt
#   python voices.py speak   <job> --engine vox|qwen              every raw voice, known only by its recording, says each line of <job>/lines.txt
#   python voices.py measure <job>                                words, pitch, pace, breath, drift, and whether it stays itself in both engines
#   python voices.py choose  <job> [--n 5]                        leaves out what is broken, then takes the ones most unlike each other
#   python voices.py clips   <job> [--lines 1,2]                  what the listeners get: names drawn by lot, equally loud, equally trimmed
#
# description.txt is used word for word, the same for every voice: only chance makes them differ. The recording in raw/<id>.wav, with
# its words, IS the voice: any engine that takes a reference recording can speak with it. vox is VoxCPM2 (Python in .venv-vox), qwen is
# Qwen3-TTS (.venv, which also holds the measuring tools); both are Apache-2.0, so no licence comes attached to the sound.
import argparse, itertools, json, os, re, sys, time
from pathlib import Path

import numpy as np

MAIN, OTHER = "vox", "qwen"  # the audition is spoken by the first; the second shows whether the voice can travel


def read(job):
    return (job / "reference.txt").read_text("utf8").strip(), [x.strip() for x in (job / "lines.txt").read_text("utf8").splitlines() if x.strip()]


def padded(ref):  # a moment of silence at its end, or a trace of its last sound can leak into what is said with it
    import soundfile as sf
    out = ref.parent / "padded" / ref.name; out.parent.mkdir(exist_ok=True)
    if not out.exists():
        x, sr = sf.read(ref); sf.write(out, np.concatenate([x, np.zeros(int(sr * 0.8))]), sr)
    return str(out)


class Vox:
    def __init__(self, _):
        import torch
        import voxcpm.model.voxcpm2 as inside
        from voxcpm import VoxCPM
        self.torch = torch; pick = inside.pick_runtime_dtype; inside.pick_runtime_dtype = lambda device, dtype: "float32" if str(device) == "cpu" else pick(device, dtype)  # a processor without bfloat16 takes minutes for a sentence in it
        self.m = VoxCPM.from_pretrained("openbmb/VoxCPM2", load_denoiser=False, optimize=False, **({"device": os.environ["VOICE_DEVICE"]} if "VOICE_DEVICE" in os.environ else {})); self.rate = self.m.tts_model.sample_rate

    def design(self, words, how, seed):
        self.torch.manual_seed(seed); return self.m.generate(text=f"({how}){words}", cfg_value=2.0, inference_timesteps=10), self.rate  # the released version takes no seed of its own

    def hold(self, ref, words):
        return ref, words

    def say(self, voice, line, seed):
        ref, words = voice; self.torch.manual_seed(seed); return self.m.generate(text=line, prompt_wav_path=ref, prompt_text=words, reference_wav_path=ref, cfg_value=2.0, inference_timesteps=10), self.rate


class Qwen:
    def __init__(self, what):
        import torch
        from huggingface_hub import snapshot_download
        from qwen_tts import Qwen3TTSModel
        cuda = torch.cuda.is_available() and os.environ.get("VOICE_DEVICE") != "cpu"; self.torch = torch
        self.m = Qwen3TTSModel.from_pretrained(snapshot_download(f"Qwen/Qwen3-TTS-12Hz-1.7B-{'VoiceDesign' if what == 'design' else 'Base'}"), device_map="cuda:0" if cuda else "cpu", dtype=torch.bfloat16 if cuda else torch.float32, attn_implementation="sdpa")

    def design(self, words, how, seed):
        self.torch.manual_seed(seed); w, sr = self.m.generate_voice_design(text=words, language="English", instruct=how); return w[0], sr

    def hold(self, ref, words):
        return self.m.create_voice_clone_prompt(ref_audio=ref, ref_text=words)

    def say(self, voice, line, seed):
        self.torch.manual_seed(seed); w, sr = self.m.generate_voice_clone(text=line, language="English", voice_clone_prompt=voice); return w[0], sr


def design(job, engine, raw, seed):
    import soundfile as sf
    (words, _), how = read(job), " ".join((job / "description.txt").read_text("utf8").split()); m = {"vox": Vox, "qwen": Qwen}[engine]("design"); (job / "raw").mkdir(exist_ok=True)
    for i in range(raw):
        out = job / "raw" / f"{engine[0]}{i + 1:02d}.wav"
        if not out.exists():
            t = time.time(); x, sr = m.design(words, how, seed + i); sf.write(out, x, sr); print(f"voice {out.stem}: {len(x) / sr:.1f} s of sound in {time.time() - t:.1f} s", flush=True)


def speak(job, engine, only=""):
    import soundfile as sf
    words, lines = read(job); m = {"vox": Vox, "qwen": Qwen}[engine]("speak")
    for ref in sorted((job / "raw").glob("*.wav")):
        out = job / "says" / ref.stem; out.mkdir(parents=True, exist_ok=True); todo = [k for k in range(len(lines)) if not (out / f"{engine}-{k + 1}.wav").exists()]
        if not todo:
            continue
        if only and ref.stem not in only.split(","):
            continue
        voice = m.hold(padded(ref), words); t = time.time(); sound = 0
        for k in todo:
            x, sr = m.say(voice, lines[k], 7 + k); sf.write(out / f"{engine}-{k + 1}.wav", x, sr); sound += len(x) / sr
        print(f"voice {ref.stem} through {engine}: {sound:.1f} s of sound in {time.time() - t:.1f} s", flush=True)


def plain(t):
    return re.sub(r"[^a-z0-9' ]", " ", t.lower().replace("\u2019", "'")).split()


def errors(want, got):  # words wrong, out of the words wanted
    a, b = plain(want), plain(got); row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        prev, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            prev, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, prev + (x != y))
    return row[-1] / max(1, len(a))


def measure(job):
    import librosa, parselmouth, torch
    from faster_whisper import WhisperModel
    from parselmouth.praat import call
    from speechbrain.inference.speaker import EncoderClassifier
    from speechbrain.utils.fetching import LocalStrategy
    ear = WhisperModel("small.en", device="cpu", compute_type="int8"); who = EncoderClassifier.from_hparams("speechbrain/spkrec-ecapa-voxceleb", savedir=str(job.parent / "models" / "ecapa"), local_strategy=LocalStrategy.COPY, run_opts={"device": "cpu"})  # Windows allows no links without extra rights
    words, lines = read(job); res = {}

    def one(f, want):
        x, sr = librosa.load(f, sr=16000); e = who.encode_batch(torch.tensor(x)[None]).squeeze().cpu().numpy(); e = e / np.linalg.norm(e)
        got = " ".join(s.text for s in ear.transcribe(x, language="en", beam_size=5)[0]).strip(); s = parselmouth.Sound(x.astype(np.float64), sr)
        f0 = s.to_pitch_ac(time_step=0.01, pitch_floor=60, pitch_ceiling=450).selected_array["frequency"]; f0 = f0[f0 > 0]
        loud = librosa.amplitude_to_db(librosa.feature.rms(y=x, frame_length=400, hop_length=160)[0], ref=np.max); talk = loud > -35
        hnr = s.to_harmonicity().values; hnr = hnr[hnr > -200]; breath = call(call(s, "To PowerCepstrogram", 60, 0.002, 5000, 50), "Get CPPS", "yes", 0.02, 0.0005, 60, 330, 0.05, "Parabolic", 0.001, 0, "Straight", "Robust")
        spec = np.abs(librosa.stft(x, n_fft=512, hop_length=160)); k = min(spec.shape[1], len(talk)); p = spec[:, :k][:, talk[:k]].mean(1) ** 2; hz = librosa.fft_frequencies(sr=sr, n_fft=512)
        return dict(file=f.stem, seconds=len(x) / sr, wrong=errors(want, got), heard=got, pitch=float(np.median(f0)) if len(f0) else 0, move=float(12 * np.log2(np.percentile(f0, 90) / np.percentile(f0, 10))) if len(f0) > 10 else 0,
                    pace=len(plain(want)) / max(0.5, talk.sum() / 100) * 60, pause=float(1 - talk.mean()), clear=float(hnr.mean()) if len(hnr) else 0, breath=float(breath), bright=float(10 * np.log10(p[(hz > 2000) & (hz < 6000)].sum() / p[(hz > 100) & (hz <= 2000)].sum())), top=float(np.abs(x).max())), e

    for ref in sorted((job / "raw").glob("*.wav")):
        r0, e0 = one(ref, words); by = {}
        for eng in (MAIN, OTHER):
            by[eng] = [one(f, lines[k]) for k in range(len(lines)) if (f := job / "says" / ref.stem / f"{eng}-{k + 1}.wav").exists()]
        main = by[MAIN] or by[OTHER]; rows = [r0] + [r for r, _ in main]; med = lambda key: float(np.median([r[key] for r in rows]))
        res[ref.stem] = q = dict(same=float(min((e @ e0 for _, e in main), default=0)), carries=float(min((e @ e0 for _, e in by[OTHER]), default=-1)) if by[MAIN] and by[OTHER] else None, wrong=float(np.mean([r["wrong"] for r in rows])), drift=float(max(abs(12 * np.log2(max(1, r["pitch"]) / max(1, r0["pitch"]))) for r in rows)),
                                 **{k: med(k) for k in ("pitch", "move", "pace", "pause", "clear", "breath", "bright")}, print=np.mean([e0] + [e for _, e in main], axis=0).tolist(), rows=rows + [r for r, _ in by[OTHER] if by[MAIN]])
        print(f"{ref.stem}: stays itself {q['same']:.2f}{'' if q['carries'] is None else ', in the other engine ' + format(q['carries'], '.2f')}, words wrong {q['wrong']:.0%}, pitch {q['pitch']:.0f} Hz moving {q['move']:.1f} semitones, drift {q['drift']:.1f}, {q['pace']:.0f} words a minute, clear {q['clear']:.1f}, breath {q['breath']:.1f}, bright {q['bright']:.1f}", flush=True)
    (job / "measures.json").write_text(json.dumps(res, indent=1), "utf8"); k = list(res); e = np.array([res[x]["print"] for x in k]); e /= np.linalg.norm(e, axis=1, keepdims=True)
    if len(k) > 1:
        far = [float(e[a] @ e[b]) for a, b in itertools.combinations(range(len(k)), 2)]; print(f"two different voices are alike by {np.mean(far):.2f} on average, {max(far):.2f} at most")


def choose(job, n):
    m = json.loads((job / "measures.json").read_text("utf8")); fit = {k: v for k, v in m.items() if v["wrong"] <= 0.06 and v["same"] >= 0.5 and (v["carries"] is None or v["carries"] >= 0.4) and v["drift"] <= 4 and all(r["top"] < 0.999 for r in v["rows"])}
    out = sorted(set(m) - set(fit)); print(f"{len(m)} made, {len(fit)} sound and steady; left out: {', '.join(out) or 'none'}")
    if len(fit) < n:
        sys.exit("too few to choose from: make more")
    keys = sorted(fit); f = np.array([[fit[k][q] for q in ("pitch", "move", "pace", "breath", "bright")] for k in keys]); f = (f - f.mean(0)) / (f.std(0) + 1e-9); e = np.array([fit[k]["print"] for k in keys]); e /= np.linalg.norm(e, axis=1, keepdims=True)
    far = (1 - e @ e.T) / (np.std(1 - e @ e.T) + 1e-9) + np.linalg.norm(f[:, None] - f[None], axis=2) / 2
    best = max(itertools.combinations(range(len(keys)), n), key=lambda c: (min((far[a, b] for a, b in itertools.combinations(c, 2)), default=0), sum(far[a, b] for a, b in itertools.combinations(c, 2))))
    pick = [keys[i] for i in best]; (job / "field.json").write_text(json.dumps(pick), "utf8"); print("the field, most unlike each other:", ", ".join(pick))


def clips(job, lines):
    import random, subprocess
    import pyloudnorm, soundfile as sf
    pick = json.loads((job / "field.json").read_text("utf8")); names = list("KMRTW")[: len(pick)]; random.SystemRandom().shuffle(names)
    out = job / "clips"; out.mkdir(exist_ok=True); (job / "key-for-the-keeper-only.json").write_text(json.dumps(dict(sorted(zip(names, pick)))), "utf8")
    for name, voice in sorted(zip(names, pick)):
        for n, k in enumerate(lines, 1):
            x, sr = sf.read(job / "says" / voice / f"{MAIN}-{k}.wav"); x = x if x.ndim == 1 else x.mean(1)
            loud = np.where(np.abs(x) > 10 ** (-42 / 20))[0]; x = x[max(0, loud[0] - sr // 50): loud[-1] + sr // 12]; edge = sr // 100; x[:edge] *= np.linspace(0, 1, edge); x[-edge:] *= np.linspace(1, 0, edge)
            meter = pyloudnorm.Meter(sr); x = x * 10 ** ((-20 - meter.integrated_loudness(x)) / 20); x = np.concatenate([np.zeros(sr // 4), x, np.zeros(sr // 4)])
            f = out / f"{name}-{n}.wav"; sf.write(f, np.clip(x, -1, 1), sr); subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(f), "-c:a", "aac", "-b:a", "160k", str(f.with_suffix(".m4a"))], check=True)
            print(f"{f.stem}: {len(x) / sr:.1f} s, loudness {meter.integrated_loudness(x):.1f}, highest peak {np.abs(x).max():.2f}", flush=True)


if __name__ == "__main__":
    a = argparse.ArgumentParser(); a.add_argument("what", choices=["design", "speak", "measure", "choose", "clips"]); a.add_argument("job", type=Path); a.add_argument("--engine", choices=["vox", "qwen"], default=MAIN)
    a.add_argument("--raw", type=int, default=12); a.add_argument("--seed", type=int, default=100); a.add_argument("--n", type=int, default=5); a.add_argument("--lines", default="1,2"); a.add_argument("--only", default=""); o = a.parse_args()
    {"design": lambda: design(o.job, o.engine, o.raw, o.seed), "speak": lambda: speak(o.job, o.engine, o.only), "measure": lambda: measure(o.job), "choose": lambda: choose(o.job, o.n), "clips": lambda: clips(o.job, [int(x) for x in o.lines.split(",")])}[o.what]()
