// mic.js - the browser's ears: the microphone, cleaned of the being's own voice, as 16 kHz Int16 frames
// (CONTRACT.md, section 4).

const explain = ({ name, message }) => {
  if (name === "NotAllowedError") {
    if (/system/i.test(message)) return "Windows is not letting the browser use the microphone. Turn it on in Settings, Privacy & security, Microphone, then try again.";
    if (/dismissed/i.test(message)) return "The question about the microphone was closed without an answer. Try again and choose Allow.";
    return "The microphone is blocked for this page. Allow it in the browser's site settings for this page (the icon beside the address, or the window's menu with three dots), then try again.";
  }
  if (name === "NotFoundError") return "No microphone was found. Plug one in or switch it on, then try again.";
  if (name === "OverconstrainedError") return "The chosen microphone is not connected. Plug it in or choose another one.";
  if (name === "NotReadableError") return "The microphone could not be opened. Another program is probably using it: close that program, then try again.";
  return `The microphone could not be opened (${message}).`;
};

// loudness that reads as nothing and as a firm voice, in dB below full scale, after Chrome has set the gain
const QUIET = -50, FIRM = -12;

export async function openMic({ deviceId, onFrame, onEnded }) {
  if (!navigator.mediaDevices) throw new Error("The microphone only works when this page is opened at http://localhost or over https.");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: {
    deviceId: deviceId ? { exact: deviceId } : undefined,
    channelCount: 1, noiseSuppression: true, autoGainControl: true,
    // Plain `true` is the mode that fits here. On desktop Chrome it cancels everything Chrome itself plays to
    // the default speaker, Web Audio included. "remote-only" would leave the being's voice in (it is not a
    // WebRTC call), and "all" also covers other programs but holds the microphone back 170 ms to do it.
    echoCancellation: true,
  } }).catch((err) => { throw new Error(explain(err), { cause: err }); });
  const [track] = stream.getAudioTracks();

  // 48 kHz is what Chrome's voice processing puts out, so the only resampling is ours. The context plays only
  // silence, but it keeps the ordinary speaker as its clock: with sinkId "none" Chrome runs it from a timer that
  // falls behind, and a 10 ms piece of speech was lost every second or two.
  const context = new AudioContext({ sampleRate: 48000 });
  let frames;
  const close = () => { if (frames) frames.port.onmessage = null; track.stop(); context.close().catch(() => {}); };
  await context.audioWorklet.addModule(new URL("./mic-worklet.js", import.meta.url)).catch((err) => { close(); throw err; });

  const mono = { channelCount: 1, channelCountMode: "explicit" };
  const source = context.createMediaStreamSource(stream);
  frames = new AudioWorkletNode(context, "mic", mono);
  // The last 21 ms, read whenever the face asks. It leads nowhere on purpose: that is also what stops Chrome from
  // moving this silent context onto the timer after 30 s.
  const meter = new AnalyserNode(context, { fftSize: 1024, ...mono });
  source.connect(frames).connect(context.destination);
  source.connect(meter);
  frames.port.onmessage = ({ data }) => onFrame(data);
  track.onended = () => { // closed first: left open it would go on sending silence beside the microphone that replaces it
    close();
    onEnded?.("The microphone stopped. It was unplugged, or its permission was taken away.");
  };

  const recent = new Float32Array(meter.fftSize);
  return {
    level() {
      meter.getFloatTimeDomainData(recent);
      const db = 10 * Math.log10(recent.reduce((sum, x) => sum + x * x, 0) / recent.length + 1e-10);
      return Math.max(0, Math.min(1, (db - QUIET) / (FIRM - QUIET)));
    },
    get muted() { return !track.enabled; },
    setMuted(on) { track.enabled = !on; }, // a disabled track goes on delivering, but only silence
    deviceLabel: track.label,
    close,
  };
}
