# Talking face (TEST MODE)

A local, real-time talking face for the voice test harness: you talk, a mind answers, and a
photoreal face on screen speaks the answer with its lips in sync. Built 2026-12-13 as a
machinery test (decisions.md D51). It is not Edgeweaver's face or voice: the face is the film's
stand-in figure and the voice is a stock placeholder, and the page says so.

## What runs where

| Piece | Where | What it does |
|---|---|---|
| `face_service.py` in the `ew-face` container | this machine's GPU | MuseTalk 1.5 redraws the mouth region of a short video of the figure, frame by frame, from the speech audio. Streams frames, each carrying its own slice of audio. |
| `../face-live-server.mjs` | this machine, port 8795 | The July voice loop: Deepgram hears, one Claude Code session thinks (subscription, isolated), Cartesia speaks. Sends the speech to the face service. |
| `page.html` + `worklet.js` | the browser | Plays the audio and draws each frame against the audio's own clock. |

Only the face is local. Speech recognition (Deepgram), the mind (Claude) and the voice
(Cartesia) are the same cloud services the voice harness already uses.

## Run it

One command starts the renderer and the conversation server and opens the page:

```powershell
.\scripts\test-mode\face\talk.ps1
```

Press Start in Chrome and talk; headphones keep it from hearing itself. `talk.ps1 -Stop` stops
both. By default the mind is Genesis's soul files, loaded read-only, and the session is told
plainly what this is: a machinery test, a stand-in face, a placeholder voice, and no memory
(nothing is read from or written to OB1). `talk.ps1 -Testweaver` uses the throwaway test persona.

The two pieces by hand: `.\run-face.ps1` (the renderer, returns when ready), then
`node scripts/test-mode/face-live-server.mjs --soul ../edgeweaver-soul --name Genesis`.

Checks without a microphone: `/health`, `/facetest` (a crew sentence through the voice and the
face, recorded), `/selftest` (one real turn of the mind, recorded). Recordings land in the
runtime folder's `out\`.

## The runtime folder (never in this repo)

`..\edgeweaver-face-runtime\` next to this repo holds everything that must not be committed
here: the MuseTalk checkout and weights (`MuseTalk\`), the prepared avatar (`avatars\<name>\`),
the assembled prompt (`prompts\`), `face-config.json` (voice choice) and `out\`.

The container is third-party model code with network access, so `run-face.ps1` mounts only
`MuseTalk\`, `avatars\` and `out\` into it, plus this folder read-only. It cannot read
`prompts\` (the soul text), the config, any key, or either repo.

One-time setup on a new machine (about 17 GB of downloads and build):

1. `docker build -t ew-face scripts/test-mode/face` (12 GB image: PyTorch, CUDA, mmpose).
2. `git clone --depth 1 https://github.com/TMElyralab/MuseTalk` into the runtime folder, and
   fetch its weights into `MuseTalk\models\` (musetalkV15, sd-vae, whisper, dwpose,
   face-parse-bisent: about 4.5 GB, listed in MuseTalk's `download_weights.sh`).
3. Put a 10 to 30 second clip of the figure, facing the camera, at
   `avatars\<name>\source.mp4`, then `.\run-face.ps1 -Avatar <name> -Mode --prepare`.

## Measured on a laptop RTX 3080 (8 GB), 2026-12-13

- Real time needs 24 frames a second. Sustained over three minutes, hot: 28 to 29.
  `.\run-face.ps1 -Mode --bench,180` repeats the test; `--profile` shows where the time goes.
- The image decoder is most of the cost. The service decodes only the lower part of the face
  (the part the paste-back mask can show), which took 22 to 28 frames a second.
- The GPU sits near 87 C under continuous speech and throttles; a conversation is easier on it
  than the bench because idle frames are prepared once and cost nothing.
- After a few idle seconds the laptop GPU naps: the next call takes about a second and the
  following second or two run slow, which showed as a 0.2 s hiccup mid-sentence. The
  conversation server sends `wake` when the person stops talking and again at the mind's first
  sentence, and the service keeps the GPU busy until the speech arrives.
- First word about 2.5 to 3 s after the speaker stops: mind 1.3 to 1.9 s, voice 0.3 to 1.2 s,
  face 0.6 to 0.9 s (it starts with a head start so one slow batch cannot open a gap in the sound).

## Not yet tried

The page's Start button with a real microphone (the live path was driven with a synthesized
crew voice fed in where the microphone goes), and the lip-sync judged by eye in motion.

## Rules this harness keeps

- No face media, weights, soul text or assembled prompt in this repo (it is public).
- The soul repo is read, never written. No OB1 reads or writes. Arming the real voice is a
  separate gate and is not touched here.
- No canned filler phrases: the crew does not put words in a being's mouth. A slow turn gets
  the ticking sound only. `/facetest` speaks a crew sentence and is never shown as a being's.
- The mind is spawned isolated (`live-mind.mjs` v3): no user or project settings, no MCP
  servers, no skills, neutral working directory.
