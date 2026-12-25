// player.js - the browser's mouth: plays 24 kHz speech without seams, and knows what is being heard right now
// (CONTRACT.md, section 4). The queue itself lives on the audio thread, in player-worklet.js.

const STRAGGLE = 1000; // ms after a stop in which chunks of the stopped utterances may still turn up

export async function createPlayer({ onProgress } = {}) {
  // Plays to the default speaker on purpose: that is the one Chrome's echo canceller listens to.
  const context = new AudioContext();
  await context.audioWorklet.addModule(new URL("./player-worklet.js", import.meta.url));
  const node = new AudioWorkletNode(context, "player", { numberOfInputs: 0, outputChannelCount: [1] });
  node.connect(context.destination);
  // After 30 s of quiet Chrome lets the speaker sleep, and the next word comes late with its timing astray. An
  // analyser that leads nowhere keeps it awake.
  node.connect(new AnalyserNode(context));
  const tell = (message, transfer = []) => node.port.postMessage(message, transfer);

  const open = new Set();      // utterances given to the worklet and not played out
  const dropped = new Map();   // stopped utterances, and when a chunk of theirs last came
  const marks = [{ at: 0 }];   // where the voice starts, breaks and ends, in context time; the first has been heard
  let beat = "", late = 0;     // late: ms the sound takes beyond what the device admits to

  // the context time that is leaving the speaker, not the one being rendered: the difference is the output latency
  const heard = () => {
    const { contextTime, performanceTime } = context.getOutputTimestamp();
    return Math.min(context.currentTime, contextTime + (performance.now() - performanceTime) / 1000) - late / 1000;
  };
  const position = (ahead = 0) => { // ms from now: what is drawn now is seen later
    const now = heard() + ahead / 1000, mark = marks.findLast((m) => m.at <= now);
    return mark?.what === "on" ? { utt: mark.utt, ms: mark.ms + (now - mark.at) * 1000 } : null;
  };

  node.port.onmessage = ({ data }) => {
    if (data) { marks.push(data); if (data.what === "done") open.delete(data.utt); }
    const now = heard();
    while (marks[1]?.at <= now) {
      marks.shift();
      if (marks[0].what === "done") onProgress?.({ utt: marks[0].utt, playedMs: Math.round(marks[0].ms), done: true });
    }
    // at the first sound of an utterance, then at every 250 ms of it
    const p = position(), b = p && `${p.utt} ${Math.floor(p.ms / 250)}`;
    if (p && b !== beat) { beat = b; onProgress?.({ utt: p.utt, playedMs: Math.round(p.ms), done: false }); }
  };

  return {
    context, position,
    resume: () => context.resume(),
    enqueue(utt, int16) {
      // Not shut out for good: utterance numbers start again at 1 with every conversation.
      if (performance.now() - dropped.get(utt) < STRAGGLE) return void dropped.set(utt, performance.now());
      dropped.delete(utt); open.add(utt);
      const pcm = int16.slice(); // the caller keeps its own copy, because the lipsync reads it too
      tell({ do: "add", utt, pcm }, [pcm.buffer]);
    },
    end(utt) { if (!dropped.delete(utt)) { open.add(utt); tell({ do: "end", utt }); } },
    stop(fadeMs = 30) {
      for (const utt of open) dropped.set(utt, performance.now());
      open.clear();
      tell({ do: "stop", fadeMs });
    },
    trim(utt, ms) { tell({ do: "trim", utt, ms }); },
    duck(on) { tell({ do: "duck", on }); },
    setVolume(v) { tell({ do: "setVolume", v }); },
    setLate(ms) { late = ms; },
    close: () => context.close(),
  };
}
