// feel.js - reads the few words a being writes about how a line is meant ("amused, a little quieter"), as far as
// simple word lists go. The voice (lib/mouth.mjs) and the face (performer.js) both read them here, so they agree.
// A word it does not know does nothing. The words themselves are never spoken and never shown.
//
//   readFeel("amused, a little quieter")  ->  { amused: 1, quiet: 0.5 }

// Beginnings of words: "laugh" is laughs, laughing and laughter too. ~ marks a weaker sense; a word may have several.
const SENSES = Object.entries({
  laugh:   "laugh giggl chuckl ~snort",
  amused:  "amus playf teas mischie jok kidding funny silly humor humour cheek grin twinkl ~smil ~light ~wry ~dry ~deadpan ~iron ~sarcas ~fond",
  tender:  "tender warm gentl soft kind lov caring affection fond close intimate comfort sooth moved touched heartfelt compassion understand ~sorry ~concern ~grat ~sincer ~honest ~patient ~hopeful ~reassur ~nostalg",
  heavy:   "heav grav seri solemn somb sober weigh matter important griev grief mourn ~sorry ~sad ~concern ~worr",
  sad:     "sad sorrow hurt heartbr ach regret wistful melanchol lonel tear bittersweet griev grief mourn ~sorry ~disappoint ~nostalg",
  curious: "curio wonder intrigu interest inquisit puzzl lean ~ask ~question",
  bright:  "bright excit delight happy happi joy glad thrill eager livel alive energ enthus beam ~proud ~relie ~hopeful ~upbeat ~cheer",
  struck:  "surpris startl astonish amaz disbel stun awe ~wow ~impress",
  firm:    "firm certain sure confident direct resol determin emphat strong insist fierc ~steady ~clear ~plain ~proud ~honest",
  shy:     "shy hesit unsure uncertain nerv tentativ awkward bash embarrass vulnerab ~careful",
  calm:    "calm settl peace relax eas serene compos still ~steady ~quiet ~relie ~patient",
  musing:  "thoughtf think ponder musing reflect consider ~wonder ~wistful",
  angry:   "angr anger annoy frustrat irritat ~fierc ~sharp",
  tired:   "tired wear sleepy worn exhaust",
  sigh:    "sigh exhal",
  whisper: "whisper",
  quiet:   "quiet hush low under whisper ~soft ~gentl ~shy ~restrain ~held",
  loud:    "loud",
  slow:    "slow unhurr unrush measur deliberat paus ~careful ~heav ~tired ~patient",
  quick:   "quick fast brisk rush hurr urgent ~excit",
}).flatMap(([sense, stems]) => stems.split(" ").map((s) => ({ sense, stem: s.replace("~", ""), weight: s[0] === "~" ? 0.5 : 1 })));

const LESS = new Set("little small bit slightly barely almost faint faintly hint touch trace half somewhat".split(" "));
const MORE = new Set("very really so deeply much utterly truly".split(" "));
const NOT = new Set("not no without never less nor isn't don't".split(" "));

export function readFeel(text) {
  const felt = {}, plain = String(text || "").toLowerCase().replace(/\u2019/g, "'").replace(/matter[- ]of[- ]fact/g, "plain").replace(/\b(kind|sort) of\b/g, "half").replace(/\bnot (so )?sure\b/g, "unsure");
  for (const phrase of plain.split(/[^a-z' ]|\b(?:and|but|then)\b/)) {
    const words = phrase.match(/[a-z']+/g) || [];
    words.forEach((w, i) => {
      const known = SENSES.filter((s) => w.startsWith(s.stem)), longest = Math.max(...known.map((s) => s.stem.length)), before = words.slice(Math.max(0, i - 3), i);
      if (!known.length || before.slice(-2).some((b) => NOT.has(b)) || (w === "still" && words[i + 1])) return; // "still laughing" is not stillness
      const amount = before.some((b) => LESS.has(b)) ? 0.5 : before.some((b) => MORE.has(b)) ? 1.5 : 1;
      for (const { sense, stem, weight } of known) if (stem.length === longest) felt[sense] = Math.max(felt[sense] || 0, Math.min(1, weight * amount));
    });
  }
  return felt;
}
