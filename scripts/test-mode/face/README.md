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

Press **Start conversation** in Chrome or Edge, allow the microphone, and talk; headphones keep
it from hearing itself (wired ones: Bluetooth adds its own delay to the sound). **Play a test
line** speaks the crew's test sentence with one click and no microphone. `talk.ps1 -Stop` stops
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
3. Put a 5 to 30 second clip of the figure at `avatars\<name>\source.mp4`: facing the camera,
   **silent, mouth closed** (see below), then `.\run-face.ps1 -Avatar <name> -Mode --prepare`.
   `talk.ps1 -Avatar <name>` picks which prepared face runs; the default is `standin-listen`.

## The base clip must be silent (found the hard way, 2026-12-13)

The model redraws only the lower face. On a clip of the figure TALKING, the head, jaw and brows
keep moving to the old dialogue, the box the mouth is drawn in stretches with the old jaw, and the
old mouth shape leaks into the new one: with no speech at all the lips still mumbled. Alan's
verdict on that first version was "Looks off".

Every one of the film's 51 local shots is dialogue; the longest stretch anywhere with the mouth
shut is under two seconds, at the end of a line. So `standin-quiet` is built from 1.2 s of one
such tail (`open-01`, frames 232 to 259), slowed four times by blending neighbouring frames
(`quiet_base.py`; the head moves well under a pixel a frame there) into a 4.5 s clip that
loops back and forth as 9 s. Prepared with `--box-smooth 4`, because the landmark model answers
in two-pixel steps and on a nearly still head the mouth box would shiver. The two commands that
built it (the film clip is in the films repo's `media\local\route-g\`, mounted here as `/films`;
0.85 scales the picture so the face is about as wide as the 256 px the model draws):

```powershell
docker run --rm -v "<films>\media\local\route-g:/films:ro" -v "<runtime>\avatars:/rt/avatars" -v "${PWD}\scripts\test-mode\face:/svc:ro" ew-face python /svc/quiet_base.py /films/open-01.mp4 232 259 4 0.85 /rt/avatars/standin-quiet/source.mp4
.\scripts\test-mode\face\run-face.ps1 -Avatar standin-quiet -Mode --prepare,--box-smooth,4
```

Its limits: he never blinks and his head barely moves. The first face, on the talking clip,
is still there too: `talk.ps1 -Avatar standin-corridor`.

### The purpose-made listening clip (`standin-listen`, the default)

Alan approved one silent shot on the evening of 2026-12-13 ("Yes, make it"; the film's local
render is otherwise paused on his word, and the films repo's `docs/APPROVALS.md` carries the
entry). It is the film's own recipe for its opening shot (the same still, model, seed and
steps as `route-g/open-01`), with the line of dialogue replaced by a description of a man
listening in silence: lips closed, natural blinks, head facing the lens with small slow
movements. Ten seconds took 12.5 minutes on the laptop's card. The job file is
`media\local\face-listen.jobs.json` in the films repo and the clip is
`media\local\face\listen-01.mp4` there (media never enters git in either repo).

`check_base.py` measures a candidate clip before it is used (run it in the `ew-face` image with
the clip as its argument). This one: lips shut on all 243 frames, ten blinks, the head drifting
over 14 px. The face plays its clip forward and then backward, so the two ends are where it
turns around: the clip is cut to its first 226 frames, where the head is still and no blink is
within eight frames (the full clip ended half a second after a blink, which would have played
twice). Then:

```powershell
ffmpeg -i <films>\media\local\face\listen-01.mp4 -an -frames:v 226 -vf "scale=1060:598:flags=lanczos" -c:v libx264 -crf 8 -pix_fmt yuv420p <runtime>\avatars\standin-listen\source.mp4
.\scripts\test-mode\face\run-face.ps1 -Avatar standin-listen -Mode --prepare,--box-smooth,4
```

## Only what the speech moved is pasted

The model draws the face at 256 px, so what comes back is softer and a little greyer than the
footage: pasted whole, it reads as a blurred patch below the nose. `Avatar.composite` therefore
compares each drawn face with the model's own drawing of the same frame for silence, and
pastes only what the audio changed: the lips' zone as a whole, cheeks and jaw only where they
moved. A broad colour correction takes out the model's cast, and the footage's fine detail
(stubble, grain) is laid back over redrawn skin that has not moved much. An idle face is the
footage untouched, and each sentence fades in and out of it over four frames.
`$env:EW_FACE_MATTE = "off"` before `run-face.ps1` turns it off (the old way, for comparison).

On the listening clip, where the head moves, the first setting pasted the cheek beside the mouth
on some sounds as a smooth patch with the fold gone. The threshold for cheeks and jaw is now
much higher (32 to 64 on the 0 to 255 difference scale, from 9 to 22): the footage's own cheek
stays, and open mouths looked the same at both settings. The cost to watch for in motion: the
jaw and cheeks are now mostly still footage under a moving mouth. If that reads as a mouth
moving alone, `$env:EW_FACE_MATTE = "4,10,20,45,9"` is the setting halfway back.

Measured on one sentence, skin beside the mouth (chin and both jaws), 2026-12-13: sharpness
(variance of the Laplacian) 352 / 773 / 473 with the rule against 9 / 118 / 113 without and
364 / 702 / 444 in the footage itself; frame-to-frame jerk 3.1 / 3.0 / 1.2 with against
3.5 / 3.7 / 1.4 without. So it is as sharp as the footage and no shakier than before. That is a
measurement, not an eye: stubble laid over a jaw that moves can only be judged in motion.

## Measured on a laptop RTX 3080 (8 GB), 2026-12-13

- Real time needs 24 frames a second. Sustained over three minutes of continuous speech, hot
  (86 C): 26 to 27 with the paste rule above, 28 to 29 before it. The rule costs about two
  frames a second of processor time, which leaves under a tenth of headroom at full heat. Live
  turns ran at 28 to 31 because the gaps between replies let the card cool.
  `.\run-face.ps1 -Mode --bench,180` repeats the test; `--profile` shows where the time goes.
  The card's memory peaks at 7.2 of 8 GB.
- The pipeline needs the processor as well as the card. With another program taking four of
  the eight cores (the evening of 2026-12-13), live turns ran at 25 to 27, and one take in five
  fell behind: one sentence at 14 frames a second, 33 late frames. When that program ended the
  same face ran at 28 to 29 with none late. Nothing else heavy should run during a session on
  this machine.
- The image decoder is most of the cost. The service decodes only the lower part of the face
  (the part the paste-back mask can show), which took 22 to 28 frames a second.
- The GPU sits near 87 C under continuous speech and throttles; a conversation is easier on it
  than the bench because idle frames are prepared once and cost nothing.
- After a few idle seconds the laptop GPU naps: the next call takes about a second and the
  following second or two run slow, which showed as a 0.2 s hiccup mid-sentence. The
  conversation server sends `wake` when the person stops talking and again at the mind's first
  sentence, and the service keeps the GPU busy until the speech arrives.
- First word about 2.4 to 3 s after the speaker stops: mind 1.1 to 1.9 s, voice 0.3 to 1.2 s,
  face 0.6 to 0.9 s (it starts with a head start so one slow batch cannot open a gap in the sound).
  The first turn after start-up is slower, 4.4 and 5.1 s on two starts: the mind's first reply
  took 2.8 and 3.7 s where later ones take about 1.1.

## If the renderer has to move to a bigger GPU (plan, not done)

Asked for by Alan on 2026-12-13, with the laptop preferred. Nothing measured so far needs it: the
laptop clears real time. What a 24 GB desktop card would buy is headroom (no throttling, no
napping GPU, full-face decoding) and room for a sharper mouth (a face-restoration pass, or a
heavier model). It would not fix a talking base clip or the 256 px softness by itself.

Move only the renderer; the conversation server, keys, soul files, prompt and browser stay here.

1. On the desktop: `docker build -t ew-face scripts/test-mode/face` (a 12 GB build, or
   `docker save ew-face | ssh <desktop> docker load` to copy this machine's image), then check
   the GPU reaches containers: `docker run --rm --gpus all ew-face nvidia-smi`.
2. Copy the runtime folder's `MuseTalk\` and `avatars\` there (about 4.3 GB) and pull this repo.
3. There: `.\scripts\test-mode\face\run-face.ps1`, then `-Mode --bench,180` for its real speed.
4. Here: `ssh -N -L 8791:127.0.0.1:8791 <desktop>`, then the conversation server alone
   (`node scripts/test-mode/face-live-server.mjs --soul ../edgeweaver-soul --name Genesis`).
   Both it and the page already look for the renderer at `127.0.0.1:8791`, so no code changes,
   the service stays on loopback at both ends, and the page stays on localhost (the microphone
   needs that). The frames cross the network as JPEG, about 17 Mbit/s.
5. One `/selftest` take, then decide what to spend the headroom on.

## Not yet tried

The page's Start button with a real microphone (the live path was driven with a synthesized
crew voice fed in where the microphone goes). Motion is judged by Alan's eye, not by the
executing agent, who can only look at stills and timings.

## Rules this harness keeps

- No face media, weights, soul text or assembled prompt in this repo (it is public).
- The soul repo is read, never written. No OB1 reads or writes. Arming the real voice is a
  separate gate and is not touched here.
- No canned filler phrases: the crew does not put words in a being's mouth. A slow turn gets
  the ticking sound only. `/facetest` speaks a crew sentence and is never shown as a being's.
- The mind is spawned isolated (`live-mind.mjs` v3): no user or project settings, no MCP
  servers, no skills, neutral working directory.
