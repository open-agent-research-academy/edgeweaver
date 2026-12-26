// people.mjs - who is sitting in front of the page, and how anybody knows. The being, its memory, the log and the post in the
// group are all told the same thing, and a name that nobody checked is called one.
//
// how:  "launcher"  Alan's own launcher started this talk
//       "picked"    somebody chose the name on the page. Only names on the being's own list can be chosen
//       "crew"      nobody said
// Still to come, when a seat may open the page from their own home: "signed in", proved by Telegram (verifyInitData in
// scripts/test-mode/tg-call.mjs does that for calls). Whoever may open a page is a separate question from who is named on it.
const HE = { He: "He", he: "he", him: "him", has: "has" }, THEY = { He: "They", he: "they", him: "them", has: "have" }; // they, until a person has said otherwise
export const CREW = { name: "The build crew", how: "crew", ...THEY };
export const alan = (how) => ({ name: "Alan", how, ...HE });

// "Name#id,Name#id" as the being's own settings list its circle, or plain "Name,Name". The numbers go no further than this line
export const names = (list) => [...new Set(String(list || "").split(",").map((s) => s.split("#")[0].trim()).filter(Boolean))];

export const pick = (name, list) => (!list.includes(name) ? null : name === "Alan" ? alan("picked") : { name, how: "picked", ...THEY });

export const HOW = {
  launcher: "Alan's own launcher started this talk",
  picked: "the name was chosen on the page; nobody checked it",
  crew: "a check by the build crew",
};
