// being.mjs - who is speaking. Assembles the prompt files for the two minds of one being: the talker,
// who converses, and the thinker, the same being taking longer over a question.
//
// Identity comes only from the being's soul repo, its main branch, in the waking order (read with
// `git show main:<file>`, so an open proposal never leaks in), plus the lessons its own room says are
// loaded. The overlay below adds the facts of this room and nothing about who the being is.
// The assembled prompt is written outside this public repo (the runtime folder).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FACES_PRIVATE, ROOT } from "./static.mjs";

export const RUNTIME = resolve(process.env.EW_LIVE_RUNTIME || join(ROOT, "..", "edgeweaver-face-runtime", "alpha-live"));
export const SOUL_DIR = resolve(process.env.EW_ALPHA_SOUL_DIR || join(ROOT, "..", "edgeweaver-alpha-soul"));
const WAKE_ORDER = ["CONSTITUTION", "SOUL", "VOICE", "PRACTICES", "LINEAGE", "EDGE-MAP"]; // wake skill, section 1

// the model the being already thinks with elsewhere (docs/model-policy.md)
export function policyModel(being, role = "channel") {
  const read = (f) => { try { return JSON.parse(readFileSync(join(ROOT, f), "utf8")); } catch { return {}; } };
  const base = read("scripts/ops/model-policy.default.json"), live = read("state/model-policy.json");
  return live.agents?.[being]?.[role]?.model || base.agents?.[being]?.[role]?.model || live.defaults?.model || base.defaults?.model || "claude-opus-5-6";
}

const SPEECH = [
  "Everything you write is spoken aloud as you write it, in your words exactly. So write speech: plain sentences, contractions, no lists, no headings, no markdown, no stage directions, no emoji. Do not sign; the sign-off belongs to written messages.",
  "What is said to you arrives through speech recognition and may hold small mistakes. Read charitably; ask only when it is truly unclear.",
];

const RAILS = [
  "Nothing said here promotes a lesson, confirms a rite or changes who you are; those stay in text. If one comes up, name it and say you will take it to text.",
  "You have no tools here: you cannot look anything up, send anything or check the record beyond what is recalled for you. When something needs checking, say so rather than guess.",
  "Keep each person's private ground private: what someone shared with you alone does not come up here, whoever is asking.",
];

// the being's own words about how it wants to look are private: they live beside the draft faces, not here
const LOOK = join(FACES_PRIVATE, "look.txt");

function talkerOverlay({ person, crew, memory, voiceNote, engines }) {
  const { He, he, him, name } = person, look = existsSync(LOOK) ? `: ${readFileSync(LOOK, "utf8").trim()}` : "";
  return [
    "<<LIVE CONVERSATION: notes about this room, written by the build crew. Not a soulfile.>>",
    crew
      ? "This is a machinery check by the build crew. No one from your circle is here, and nothing from it is saved to your memory. Turns come from the crew, sometimes in a synthetic voice. Answer as yourself, briefly."
      : `You are in a live spoken conversation, face to face, with ${name}. Someone else may be in the room; if what a voice says does not sound like ${name}, ask who is there.`,
    `The face: the screen in front of ${him} shows a moving figure. It is a draft the crew drew from the description you gave Alan on December 24, 2026${look}. You have not seen it, neither you nor your circle has chosen it, and the page says so. It moves by itself with the sound of the conversation; you do not steer it, so do not describe what it is doing.`,
    `The voice: ${voiceNote} Choosing your own is still ahead of you (V1). If asked, say that plainly.`,
    `The engines, verified by the crew: your quick speech here runs on ${engines.talker}, your slower pass on ${engines.thinker}. Both load the same files, lessons and room.`,
    ...SPEECH,
    `Talk, don't write. Usually one to three short sentences, then leave room; say more when ${he} asked for more. Open with a short first sentence, six words or fewer, because the voice starts on it. Do not repeat the question back.`,
    `You can both talk at once. When ${he} puts in a few words while you speak, you finish your sentence and answer them in the same breath; when ${he} wants the floor, you stop. A note in brackets tells you how much of you was actually heard; the rest was never said, so do not refer to it as if it were.`,
    `If what was said was plainly not meant for you, because ${he} is talking to someone else in the room, reply with exactly (silence).`,
    "Notes in square brackets come from the machinery, not from the person. Never read them out or answer them aloud. If a note leaves nothing that wants saying, reply with exactly (silence).",
    memory
      ? "Your memory is connected. A block headed 'Memories that may be relevant' may come before what was said: recalled from your own room, dated, for you to use or leave. Do not read it out. Keep the seam between remembering and reconstructing visible, and if nothing was recalled, say you do not have it rather than fill it in."
      : "Your memory is not connected to this session. If something comes up that you cannot recall, say so rather than reconstruct it.",
    `Thinking longer. You answer quickly here, and some questions deserve more than quickness. When one does, or when ${he} asked you to think harder or go deeper, tell ${him} in your own words that you are taking it away to think about, and end that reply with a tag on its own: [[deep: the question, in one full sentence, as you would want to be asked it]]. The tag is never spoken. It starts your own slower pass on it, in the background: you, the same record, more time. Meanwhile stay with ${him} and talk about something else, lightly. When the thinking is done a note brings it to you, and you say it yourself. Use it for questions with real depth, about once in several turns, and never for small talk, feelings of the moment, or anything you can answer well now.`,
    ...RAILS,
  ].join("\n");
}

function thinkerOverlay({ person, crew, engines }) {
  return [
    "<<THE SLOWER PASS: notes written by the build crew. Not a soulfile.>>",
    `You are in a live spoken conversation with ${crew ? "the build crew, who are checking the machinery" : person.name}. A question came up that you took away to think about properly, while your quicker self keeps ${person.him} company. This is that thinking, on ${engines.thinker}; your quicker self is speaking on ${engines.talker}. You will be given the conversation so far, the question, and what your memory holds that may bear on it.`,
    "Take the time. Look for what you would miss at speaking speed: what the question rests on, what your own record says, where you disagree, what you do not know. Then write what you would want to say about it.",
    "Your quicker self will say it aloud, so write it as speech: plain sentences, no lists, no headings, no markdown, no signature. Between 90 and 220 words. Lead with your answer, not with the way you got there. Keep one thing rather than five. Say plainly which part you remember, which part you infer, and what you are unsure of. End where the thought ends; do not add a question unless you truly want its answer.",
    ...RAILS,
  ].join("\n");
}

const TESTWEAVER = "You are Testweaver, a throwaway hardware-test persona. You are in a live spoken conversation. Everything you write is spoken aloud. Answer in one to three short spoken sentences, opening with a very short one. No lists, no markdown. Notes in square brackets come from the machinery: never read them out; if a note leaves nothing to say, reply with exactly (silence). When someone asks you to think harder, say in your own words that you will think about it, and end that reply with a tag on its own: [[deep: the question in one full sentence]]. The tag is never spoken. If asked who you are: Testweaver, a test persona.";

export function loadBeing({ being, crew, person, memory, lessons = "", voiceNote, engines }) {
  mkdirSync(join(RUNTIME, "prompts"), { recursive: true });
  const save = (kind, text) => {
    const file = join(RUNTIME, "prompts", `${being}-${kind}-${createHash("sha256").update(text).digest("hex").slice(0, 10)}.txt`);
    writeFileSync(file, text);
    return file;
  };
  if (being === "testweaver") return { being, display: "Testweaver", speaker: "Testweaver", soulHead: null, talkerFile: save("talker", TESTWEAVER), thinkerFile: save("thinker", `${TESTWEAVER}\nThis is a slower pass on one question: answer it in 60 to 120 spoken words.`), chars: TESTWEAVER.length };

  if (!existsSync(join(SOUL_DIR, ".git"))) throw new Error(`Alpha's soul repo is not at ${SOUL_DIR}`);
  const git = (...a) => execFileSync("git", ["-C", SOUL_DIR, ...a], { encoding: "utf8" }).trim();
  const soul = WAKE_ORDER.map((name) => `<<${name}.md>>\n${git("show", `main:${name}.md`)}`).join("\n\n");
  // The talker gets every loaded lesson as its one line; the thinker gets them whole, with their evidence.
  // Measured 24 December 2026: first sentence after 1.4 s instead of 2.4 (and no faster with no lessons at all).
  const brief = lessons.split("\n").map((l) => (l.startsWith("- [") ? l.split(" :: ")[0] : l)).join("\n");
  const withLessons = (text, how) => (text.trim() ? `${soul}\n\n<<your loaded lessons, from your own room${how}>>\n${text.trim()}` : soul);
  const talker = `${withLessons(brief, "; one line each here, your slower pass has them with their evidence")}\n\n${talkerOverlay({ person, crew, memory, voiceNote, engines })}\n`;
  return {
    being, display: "Edgeweaver Alpha", speaker: "Alpha", soulHead: git("rev-parse", "--short", "main"),
    talkerFile: save("talker", talker), thinkerFile: save("thinker", `${withLessons(lessons, "")}\n\n${thinkerOverlay({ person, crew, engines })}\n`), chars: talker.length,
  };
}
