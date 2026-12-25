// realtime.mjs - "cedar", the voice this family of beings has on Telegram, for a live talk. OpenAI's Realtime model is used
// as a voice and nothing else: it does not hear anyone and answers nobody. It is handed a line and says it.
//
// Why this model (measured 25 December 2026, eight lines each, all with cedar): the first sound comes after about 0.6 s,
// against 1.3 to 1.8 s for GPT-Live when that is given lines to say; every line came out word for word; and a line can be
// cancelled at once, which GPT-Live has no way to do. Left at its usual setting this model thinks before it speaks, which
// doubles the wait, so its reasoning is turned down as far as it goes.
//
// A reply is spoken in two or three breaths, not sentence by sentence: the first sentence at once, because someone is waiting,
// then whatever else has been written by the time it is needed, in one go, so that the melody runs through it. Where each
// sentence ends is then found in the pauses of the sound.
//
//   const supply = realtimeSupply(key)       the same shape as the supplies in mouth.mjs: warm(voice), take(voice), cool()
import WebSocket from "ws";

export const MODEL = "gpt-realtime-2.1";
const MS = 48;                       // bytes in a millisecond of PCM16 mono 24 kHz
const RENEW_MS = 40 * 60000;         // the service ends a session after an hour; a new one is opened well before, between replies
const AHEAD_MS = 1700;               // how much sound may be left to play when the next breath has to be asked for
const BREATH = 320;                  // letters in one breath, about 20 s: what is never heard because he spoke up is paid for all the same
const MUTE_MS = 4000;                // asked for something, and nothing comes for this long
const QUIET = 380, PAUSE_MS = 130;   // a pause in the sound: this soft, for this long

// Short on purpose. Longer directions ("unhurried", "never like a narrator", "let the feeling move your pace") made it careful:
// 150 words a minute with long pauses, against 200 with this, and less movement in the pitch. People talk at about 200.
const HOW = "Say each line exactly as written and nothing else, warmly and naturally, like a person talking to a friend.";
// How the being means it goes beside the words, never among them. Written in front of a line, in brackets, it was read aloud
// once in 67 recordings ("quiet and tender that must have been hard for you"), and the model's own report did not say so.
const meant = (group) => {
  const feels = group.map((x) => String(x.feel || "").replace(/[[\]"\s]+/g, " ").trim()); if (!feels.some(Boolean)) return undefined;
  const how = feels.every((f) => f === feels[0]) ? feels[0] : feels.map((f, i) => `sentence ${i + 1}, ${f || "plainly"}`).join("; ");
  return `${HOW} Let your voice show how it is meant: ${how}. That is only for you to act; not a word of it is said.`;
};
const SPEED = 1.08;
const REST_IN = 240, REST_END = 400, SLOW = /slow|quiet|heavy|whisper|pause|tender|grave|sad|careful|weigh/i; // no pause longer than this inside a sentence or after it, unless the being asked for slowness

const letters = (t) => t.replace(/[^\p{L}\p{N}]/gu, "").length + 3 * (t.match(/[,;:]/g) || []).length + 6 * (t.match(/[.!?…]/g) || []).length; // pauses take time too

export function realtimeSupply(key, { model = MODEL, url = "wss://api.openai.com/v1/realtime" } = {}) {
  let link = null, voice = null, spent = 0, rate = 62; // ms per letter, learned from what it has said

  function connect(v) {
    const ws = new WebSocket(`${url}?model=${model}`, { headers: { Authorization: `Bearer ${key}` }, handshakeTimeout: 6000, perMessageDeflate: false });
    const l = { voice: v, born: Date.now(), jobs: new Map(), n: 0, why: "", over: false }; let ready, no, beat;
    l.opened = new Promise((a, b) => { ready = a; no = b; }); l.opened.catch(() => {});
    l.send = (o) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); };
    l.close = () => { l.over = true; clearInterval(beat); ws.close(); setTimeout(() => ws.terminate(), 800).unref(); };
    // one response to speak; `on` hears its sound, and once how it ended
    l.speak = (input, on, instructions) => { const id = `${++l.n}`, job = { id, on, response: null, off: false, timer: null }; l.jobs.set(id, job);
      job.alive = () => { clearTimeout(job.timer); job.timer = setTimeout(() => { if (!job.off) { drop(); if (Date.now() - l.heard > MUTE_MS - 100) l.close(); on.lost(); } }, MUTE_MS); }; job.alive(); // a session that went silent altogether is not used again
      const drop = () => { clearTimeout(job.timer); job.off = true; if (job.response) l.send({ type: "response.cancel", response_id: job.response }); };
      l.send({ type: "response.create", event_id: `say-${id}`, response: { conversation: "none", metadata: { id }, output_modalities: ["audio"], ...(instructions && { instructions }), input } });
      return { cancel() { if (!job.off) drop(); } }; };
    const byResponse = (id) => { for (const j of l.jobs.values()) if (j.response === id) return j; };
    ws.on("open", () => {
      l.send({ type: "session.update", session: { type: "realtime", instructions: HOW, reasoning: { effort: "minimal" }, output_modalities: ["audio"], audio: { input: { turn_detection: null }, output: { voice: v, speed: SPEED, format: { type: "audio/pcm", rate: 24000 } } } } });
      setTimeout(() => { if (!l.ready) ws.terminate(); }, 5000).unref(); // open, and never made ready
      let answered = true; ws.on("pong", () => { answered = true; });
      beat = setInterval(() => { if (!answered) return ws.terminate(); answered = false; ws.ping(); }, 10_000); beat.unref?.();
    });
    ws.on("message", (data) => {
      const m = JSON.parse(data);
      l.heard = Date.now(); if (m.type === "session.updated") return ready();
      if (m.type === "response.created") { const j = l.jobs.get(m.response.metadata?.id); if (!j) return; j.response = m.response.id; if (j.off) l.send({ type: "response.cancel", response_id: j.response }); return; }
      if (m.type === "response.done" && m.response.usage) { // dollars, by the price list of December 2026: 64 per million of sound out, 24 of text out, 4 of text in, 0.4 of it when remembered
        const u = m.response.usage, o = u.output_token_details || {}, c = u.input_token_details?.cached_tokens || 0;
        spent += ((o.audio_tokens || 0) * 64 + (u.output_tokens - (o.audio_tokens || 0)) * 24 + (u.input_tokens - c) * 4 + c * 0.4) / 1e6;
      }
      if (m.type === "error") { const j = /^say-(\d+)$/.exec(m.error.event_id || "")?.[1], job = l.jobs.get(j); if (job && !job.off) { l.jobs.delete(j); clearTimeout(job.timer); return job.on.failed(m.error.message); } if (!l.ready && m.error.type !== "cancelled") { l.why ||= m.error.message; } return; }
      const j = byResponse(m.response_id || m.response?.id); if (!j) return; if (!j.off) j.alive();
      if (m.type === "response.done") { l.jobs.delete(j.id); clearTimeout(j.timer); if (!j.off) { const s = m.response; s.status === "completed" ? j.on.done() : j.on.failed(s.status_details?.error?.message || s.status_details?.reason || s.status); } return; }
      if (j.off) return;
      if (m.type === "response.output_audio.delta") j.on.sound(Buffer.from(m.delta, "base64"));
      else if (m.type === "response.output_audio_transcript.delta") j.on.text(m.delta);
    });
    ws.on("error", (e) => { l.why ||= /response: 40[13]/.test(e.message) ? "it refused OPENAI_API_KEY" : /response: 429/.test(e.message) ? "the account is out of credit or over its limit" : "the connection failed"; });
    ws.on("close", (code) => { clearInterval(beat); l.over = true; no(new Error(`OpenAI: ${l.why || `the connection closed (${code})`}`)); if (link === l) link = null; for (const j of l.jobs.values()) { clearTimeout(j.timer); if (!j.off) j.on.lost(); } l.jobs.clear(); });
    l.opened.then(() => { l.ready = true; }, () => {}); // whoever waits for it hears why
    return l;
  }
  const get = (v) => { if (!link || link.over || link.voice !== v || (Date.now() - link.born > RENEW_MS && !link.jobs.size)) { const old = link; link = connect(v); old?.close(); } return link; };

  // one reply, breath by breath
  function take(v) {
    const l = get(v), said = [], waiting = []; let now = null, playedFrom = 0, sent = 0, timer = null, gone = false;
    const line = { voice: v, patience: 90_000, to: null }; // it may rest on purpose while a long breath plays; each breath has its own watch, above

    const next = () => {
      clearTimeout(timer); if (gone || now || !waiting.length) return; if (l.over) return line.to?.lost("The connection to OpenAI dropped."); // between two breaths
      const left = playedFrom ? playedFrom + sent / MS - Date.now() : 0; // sound that is still to be played
      if (said.length && left > AHEAD_MS) { timer = setTimeout(next, Math.min(150, left - AHEAD_MS)); return; } // there is time, and more may be written yet
      const group = [waiting.shift()]; for (let n = group[0].text.length; waiting.length && n + waiting[0].text.length <= BREATH;) { n += waiting[0].text.length; group.push(waiting.shift()); }
      breathe(group);
    };
    function breathe(group) {
      const text = group.map((x) => x.text).join(" "), input = [];
      const say = (t) => ({ type: "message", role: "user", content: [{ type: "input_text", text: t }] });
      if (said.length) input.push(say(`For the feeling only, not to be said: you have just said "${said.slice(-3).join(" ")}" and go on in the same breath.`)); // what the person said stays here; the voice does not need it
      input.push(say(`Say exactly: ${text}`));
      // where the sentences of this breath end: the pause in the sound that is nearest to where the letters put it
      const weight = group.map((x) => letters(x.text)), total = weight.reduce((a, b) => a + b, 0); let at = 0, at0 = 0, i = 0, run = 0, heard = "", lead = true, between = false, buffer = Buffer.alloc(0);
      const starts = () => { line.to.clockRestarts(); line.to.words(times(group[i].text)); };
      const closing = () => between || (i === group.length - 1 && at > expected() * 0.8); // the pause after a sentence, not one inside it
      const expected = () => weight.slice(0, i + 1).reduce((a, b) => a + b, 0) * rate;
      const sure = () => { const c = letters(/^.*[,;:](?=\s)/s.exec(group[i].text)?.[0] || ""); return Math.max(expected() * 0.62, c && expected() - ((weight[i] - c) * rate) / 2); }; // nearer to its end than to the last comma in it
      const ends = () => { line.to?.sentenceDone(); at0 = at; i++; between = i < group.length; }; // the next one starts where the sound does
      now = l.speak(input, {
        text(t) { heard += t; },
        sound(pcm) {
          if (!line.to) return;
          if (lead) { // the silence before the first word would only make him wait
            buffer = Buffer.concat([buffer, pcm]); let k = 0; while (k + 1 < buffer.length && Math.abs(buffer.readInt16LE(k)) < 260) k += 2;
            if (k + 1 >= buffer.length && buffer.length < 900 * MS) return;
            pcm = buffer.subarray(Math.max(0, k - 30 * MS)); lead = false; playedFrom ||= Date.now(); starts();
          }
          // hand it on in small steps, watching for the pauses between its sentences
          for (let k = 0; k < pcm.length && line.to; k += 20 * MS) { // the end of a sentence may be where it is told to stop
            const step = pcm.subarray(k, k + 20 * MS); let peak = 0; for (let q = 0; q + 1 < step.length; q += 8) peak = Math.max(peak, Math.abs(step.readInt16LE(q)));
            if (between && peak >= QUIET) { between = false; starts(); }
            run = peak < QUIET ? run + step.length / MS : 0;
            if (run <= (at0 === at || closing() ? REST_END : REST_IN) * (SLOW.test(group[i]?.feel || "") ? 2 : 1)) { line.to.sound(step); at += step.length / MS; sent += step.length; }
            if (!between && i < group.length - 1 && run >= PAUSE_MS && at > sure() && at - at0 > 250) ends();
          }
        },
        done() {
          now = null; if (!line.to) return;
          if (at > 600 && group.length === 1) rate = Math.min(95, Math.max(38, rate * 0.7 + (at / total) * 0.3));
          group.forEach((x) => said.push(x.text)); line.to.said?.(group.map((x) => x.text).join(" "), heard.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim());
          while (i < group.length && line.to) { if (between) { between = false; starts(); } ends(); }
          if (line.to) next();
        },
        failed(why) { now = null; if (/quota|out of credit|insufficient|billing details|hard limit/i.test(why)) { why = "the account is out of credit"; (l.opened = Promise.reject(new Error(`OpenAI: ${why}`))).catch(() => {}); } line.to?.failed(`OpenAI: ${why}`); }, // the line is open and yet no use: whoever warms it is told
        lost() { now = null; line.to?.lost("The connection to OpenAI dropped."); },
      }, meant(group));
    }
    // word times by letters, at the pace it has been speaking
    function times(text) { let t = 40; return text.split(/\s+/).map((w) => { const s = t, e = s + rate * Math.max(1, w.replace(/[^\p{L}\p{N}]/gu, "").length); t = e + (/[.!?…]$/.test(w) ? 6 * rate : /[,;:]$/.test(w) ? 3 * rate : 8); return { w, s, e }; }); }

    line.say = (sentences) => { waiting.push(...sentences); l.opened.then(next, (e) => line.to?.lost(e.message)); };
    line.hangUp = () => { gone = true; line.to = null; clearTimeout(timer); now?.cancel(); now = null; };
    return line;
  }

  return {
    warm(v) { voice = v; return get(v).opened; },
    take,
    spent: () => spent,
    cool() { voice = null; const old = link; link = null; if (old) setTimeout(() => old.close(), 60000).unref(); }, // a reply may still be speaking through it
  };
}
