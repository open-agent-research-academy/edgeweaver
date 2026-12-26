# Alpha Live: the contract between the pieces

One Node server on this machine, one browser page, one being. This file is the seam between the
parts. Change it only together with every file that names it.

```
 browser page (web/)                               server (this folder)
 ----------------------------------------------    ------------------------------------------------
 mic  -> audio/mic.js ---- PCM16 16 kHz ---------> lib/ears.mjs     Deepgram, live transcript + turns
 captions, controls  <---- JSON events ----------- lib/conversation.mjs  who speaks when, barge-in, deep lane
 audio/player.js     <---- PCM16 24 kHz ---------- lib/mouth.mjs    text -> speech, streaming
 performer.js + lipsync.js -> FaceState            lib/minds.mjs    talker + thinker (Claude, on the plan)
 faces/<id>/index.js draws FaceState               lib/brain.mjs    identity, recall, the episode
```

## 1. Browser <-> server, one WebSocket at `/ws`

Browser to server. Binary frames are microphone audio: PCM16 little-endian, mono, 16 kHz, 20 to
40 ms each, sent continuously while the mic is open (also while the being speaks: that is what
makes it full duplex). JSON messages:

| type | fields | meaning |
|---|---|---|
| `start` | `offRecord` bool, `memory` | begin a conversation; `offRecord: true` turns memory writing and the local log off for it; `memory` is the mode the person was shown, and the server refuses if it is no longer that |
| `text` | `text` | a typed turn, same path as speech |
| `deeper` | `text` optional | think deeper about the last thing (or about `text`) |
| `interrupt` | | stop speaking now (button or Esc) |
| `playback` | `utt`, `playedMs`, `done`, `words`, `waiting` | what has actually left the speaker; sent every 250 ms while playing and once with `done: true`. `words`: how many words of that utterance had begun, when the page could find them in the sound. `waiting: true`: nothing of it has been heard yet, but it will be; a page that has to film the face first says so every 250 ms |
| `voice` | `id` | speak with another voice from the next reply on |
| `face` | `id` | remember this face for next time |
| `flow` | `together`, `murmurs`, `live` bools | both may talk at once; small sounds from the next talk on; for the throwaway persona only, OpenAI's full-duplex model holds the next talk |
| `who` | `name` | who is in front of the page, one of `hello.people`, before a talk starts; the minds are told as it starts, and the name is dropped when the page is closed |
| `end` | | end the conversation (the being then writes its own memory of it) |

Server to browser. Binary frames are speech: byte 0 is `1`, bytes 1 to 4 the utterance number
(uint32 LE), the rest PCM16 LE mono 24 kHz. JSON events:

| type | fields | meaning |
|---|---|---|
| `hello` | `version, being, speaker, note, memory { mode, text }, voice, voices[], minds, flow, face, faces[], people[], who, live, offRecord` | sent on connect; `live` means a talk is already going on (turn and utterance numbers restart at 1 with every talk) |
| `ready` | | ears are open, start talking |
| `state` | `state` = `idle` `listening` `thinking` `speaking` | what the being is doing |
| `hearing` | `on` bool | the person's voice is present right now |
| `user` | `turn, text, final` | live transcript of the person; replaces earlier text of the same `turn` |
| `say` | `utt, turn, lane, text, feel` | a sentence about to be spoken; `lane` = `talk` or `deep`; `feel`, when there is one, is how the being wants it said: never shown, never spoken |
| `aside` | `utt, text` | a small listening sound, of the being's own choosing, while the person has the floor. It is no turn and no caption; its sound follows like any other |
| `words` | `utt, words: [{w, s, e}]` | word times in ms from the start of the utterance's audio |
| `say-end` | `utt` | all audio of that utterance has been sent |
| `trim` | `utt, ms, words` | this utterance ends at `ms` of its sound, after its first `words` words; what comes next follows without a gap |
| `stop` | `reason, fade` | drop queued audio (barge-in), fading over `fade` ms: the rest of the word it is in |
| `duck` | `on` bool | lower the voice while a possible interruption is judged |
| `heard` | `turn, text, cut` | what was spoken aloud in that turn, as nearly as the page and the voice can tell; `cut: true` if interrupted |
| `deep` | `state` = `start` `ready` `delivered` `dropped`, `question`, `text` when ready | the deeper thinking lane |
| `timing` | `replyMs, mindMs, voiceMs` | end of the person's speech to first sound, and its parts |
| `saved` | `ok, mode, note` | the memory was written and read back, or why not |
| `people` | `people[], who` | who can be picked, and who it is now; after a talk it is the usual person again |
| `posted` | `ok, note` | the talk is in the group, or why not; only where posting is set, and after `ended` |
| `ended` | | conversation closed |
| `error` | `error` | plain-language problem |

## 2. A face

A face is a folder with an `index.js` that is a plain ES module. It may import `three` and
`three/addons/...` (import map, served locally: nothing loads from a CDN) and files beside it.

```js
export const meta = { id: "testweaver", name: "Test ring", note: "one line about this face" };
export async function createFace(canvas, { quality /* 'high' | 'medium' | 'low' */, seed }) {
  return {
    resize(width, height, dpr) {},   // CSS pixels and device pixel ratio
    render(t, dt, s) {},             // draw one frame; t, dt in seconds; s is a FaceState
    info() { return { strands, drawCalls, triangles }; },
    dispose() {},
  };
}
```

The host owns the clock and calls `render` once per animation frame. A face never starts its own
loop, never opens the network, and gives the same picture for the same `t`, `s` and `seed`. A face
of film (`web/photo-face.js`) is the one exception: it goes on fetching its own pictures after it
has appeared, so which moment of the film it shows also depends on what has arrived.

A face no being has agreed to holds a file named `testweaver-only` in its folder. The server then
offers it to the test persona and to nobody else, whatever the settings say.

`FaceState` (the performer has already eased these; draw them, do not re-time them):

| field | range | meaning |
|---|---|---|
| `mode` | `idle listening thinking speaking` | the label; prefer the numbers below for motion |
| `listen` | 0..1 | attending to the person, 1 while they talk |
| `userLevel` | 0..1 | the person's live loudness (fast) |
| `think` | 0..1 | a reply is forming |
| `deep` | 0..1 | the deeper lane is at work; can be 1 while also talking or listening |
| `speak` | 0..1 | the being's voice is sounding |
| `mouth.open` | 0..1 | how far the mouth is parted |
| `mouth.wide` | -1..1 | -1 rounded and narrow (oo), +1 spread (ee) |
| `mouth.press` | 0..1 | lips pressed together (m, b, p); wins over `open` |
| `mouth.glow` | 0..1 | light behind the mouth; pulses on each word |
| `gaze.x`, `gaze.y` | -1..1 | where the eyes look; 0,0 is at the person; +x is the viewer's right, +y is up |
| `blink` | 0..1 | 1 is closed |
| `soften` | 0..1 | the eyes soften, as in a smile or tenderness |
| `head.yaw`, `head.pitch`, `head.roll` | radians, small | +yaw turns toward the viewer's right, +pitch looks up, +roll tilts the crown toward the viewer's right |
| `lean` | 0..1 | leaning in toward the person |
| `breath` | 0..1 | breathing, 1 is a full breath in |
| `warmth`, `energy` | 0..1 | mood |

## 3. Server modules

```js
// lib/ears.mjs
createEars({ apiKey, sampleRate: 16000, keyterms: [], on: {
  open(), interim(text), start(), eager(text, confidence), resumed(), end(text, confidence), error(err), close() } })
  -> { write(pcmBuffer), close() }

// lib/mouth.mjs
await createMouth({ env, engine, voice })          // engine: 'openai' (lib/realtime.mjs) | 'flux' and 'deepgram' | 'cartesia' | 'elevenlabs'
  -> { engine, voice, voices(), setVoice(id), utterance({ onAudio(pcmBuffer), onWords([{ w, s, e }]), onSentence({ ms }), onSaid({ asked, said, exact }), onDone(), onError(err) }),
       begin(), rest() /* a talk starts, a talk is over */, spent() /* dollars so far */, close() }
     // onSaid: what the service reports it really said, where it does
     // onSentence: the sentence pushed first, second, ... ends at this many ms of the utterance's sound
     // utterance() -> { push(text, { feel }), finish(), cancel() }   sentences pushed in order share one prosody context

// lib/minds.mjs
createMind({ model, effort, thinking, promptFile, cwd, onExit })
  -> { ready /* promise */, ask(text, { onSentence(sentence, { first, feel }), onTag(name, value), timeoutMs }) -> { done /* promise of full text */, cancel() }, close() }
     // control tags look like [[name: value]]; they are never spoken and never passed to onSentence. [[feel: ...]] holds for the
     // sentences after it, until the next one, and comes along as `feel`
```

`lib/people.mjs` says who is there and how anybody knows; `lib/post.mjs` puts a finished talk into the being's group.

`lib/brain.mjs`, `lib/being.mjs`, `lib/conversation.mjs` and `server.mjs` are the lead's.

## 4. Browser modules

```js
// web/audio/mic.js        throws an Error whose message is plain language a person can act on
await openMic({ deviceId, onFrame(arrayBuffer /* Int16, 16 kHz */), onEnded(reason) })
  -> { level() /* 0..1, fast */, muted, setMuted(on), deviceLabel, close() }

// web/audio/player.js
await createPlayer({ onProgress({ utt, playedMs, done }) })
  -> { context, resume(), enqueue(utt, int16Array /* 24 kHz */), end(utt), trim(utt, ms), stop(fadeMs), duck(on), setVolume(v),
       position(aheadMs) /* { utt, ms } leaving the speaker so many ms from now, or null */,
       setLate(ms) /* the sound is really this much later than the device says */, close() }

// web/lipsync.js          reads the audio before it is heard, so the mouth is on time; finds the sentence's letters in the sound itself
createLipsync() -> { say(utt, text) /* each sentence, before its sound */, push(utt, int16Array /* 24 kHz */), at(utt, ms) /* { open, wide, press, glow } */,
       when(utt, i) /* where its i-th word begins, in ms, or null: the captions light by it */, drop(utt) }

// web/performer.js        turns events and sound into a FaceState
createPerformer({ seed }) -> { event(message), update(t, dt, { mouth, userLevel, speaking, at /* { utt, ms } leaving the speaker, or null */ }) /* FaceState */, sound(utt, int16Array) }
  // event() takes the server's JSON messages exactly as they arrive (state, hearing, user, say, words, stop, deep, saved ...)
```

`web/feel.js` reads the being's own few words about how a line is meant (`readFeel("amused, a little quieter")` gives
`{ amused: 1, quiet: 0.5 }` and more). The performer and the stock voices read them there, so they agree; `cedar` is handed the being's own words instead.

`web/index.html`, `web/app.js` and `web/style.css` are the page: they own the WebSocket, the animation
clock, the captions and the controls, and they load the face named in `hello.face`.

## 5. House rules

- Plain modern JavaScript, ES modules, no build step, no TypeScript, no framework, no CDN.
- Keys are read from the repo's `.env.local` by `lib/env.mjs` only. Nothing prints, logs, copies or
  sends a value from it.
- This repository is public. No soul text, memory, prompt, recording or picture of a being goes in it.
- Everything the being says aloud is the being's own words. The code never puts a phrase in its
  mouth: no canned fillers, no "one moment".
