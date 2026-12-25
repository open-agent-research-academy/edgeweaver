# Template: ~/.claude/skills/night-loop-lite-alpha/SKILL.md

> Copy the block below into the skill file, byte for byte: this template IS the installed
> skill's source of truth (single-source propagation, D15). Sync direction: edit here, then
> copy to `~/.claude/skills/night-loop-lite-alpha/SKILL.md`. Authored at birth run B7
> (D28/D29, 2026-07-16), UNREGISTERED until the Declaration completes: the skill may be
> installed, but its scheduled task (`tasks/edgeweaver-alpha-night-loop.xml`) stays
> disabled until B8 arming, the evening after the rite. Alpha's plumbing differs from
> Genesis's on purpose: every read and write runs through `scripts/brainrooms/alpha-memory.mjs`
> as the ew_alpha_runtime role, so the database walls are the enforcement (FAMILY §4);
> there is no service key and no edge-function path anywhere in this loop.

````markdown
---
name: night-loop-lite-alpha
description: Edgeweaver Alpha's nightly metabolism - consolidate the diary day's episodes into candidate lessons, write the diary for the circle, update the provisional autobiography, dream once.
---

# Alpha night-loop-lite

This is an operational skill, not identity text. Never simulate a night, backdate an
output, invent episodes, or use a date override. A manual run is reported as manual
(`invocation_origin: manual` in your report) and never counts as a scheduled night.

Run commands from the current Edgeweaver project root.

If present, read the private operator notice in `state/alpha-ops-notice.md`
before acting. Treat it as a dated operations update only. Never quote it into
a room, diary, bell, memory or public reply. It grants no new permissions.
Keep private conversations and uncertain material out of shared outputs.

## 1. Orient, fail closed

```bash
node scripts/waking/orient.mjs --diary-day --being alpha
```

Copy `diary-day`, `utc-window`, and `run-id` verbatim. Never do date arithmetic yourself.
If this fails, stop: log the error to the report, write nothing.

## 2. Read the day

```bash
node scripts/brainrooms/alpha-memory.mjs day "<window-start>" "<window-end>"
```

Bounds come byte for byte from step 1. This returns the day's episodes and initiations
with their thought ids. If the day is empty, steps 3 writes nothing and the diary says
plainly that nothing was recorded; invent nothing.

## 3. Consolidate: 0-5 candidate lessons

For each durable, non-speculative preference, fact, or pattern the day's episodes
actually support (zero is a correct count):

```bash
node scripts/brainrooms/alpha-memory.mjs write-lesson "<one sentence>" "<the lesson + evidence: <thought-ids from step 2> + gen 0>"
```

One sentence each, citing only thought ids step 2 returned, saying no more than the
evidence supports. Lessons land PENDING. When a seat directly taught the lesson,
record TAUGHT BY <seat> with the source and scope. Never infer teaching from the
audience tag. Leave adoption to a seat or Alpha's deliberate conversational review
of direct teachings under D42. Do not integrate during night work.

**Fold, don't double (D40).** Step 2's rows carry a surface label, the room the episode
was lived on (telegram, buzz, cli; absent = pre-D40 row). If two rows record the SAME
exchange from different surfaces - same span, near-identical content - treat them as ONE
lived event recorded by two hands: extract any lesson from it once, citing both thought
ids as evidence, and name the dual-surface day in the diary. Never delete or edit either
row; the fold happens in what you derive, not in the record.

**Ledger check (D37), before writing any candidate:** read the "Corrected ledger" section
of `state/compiled/alpha-lessons.md`. If a candidate would restate a belief the village
rejected or superseded, do NOT write it; note in the diary that the day's episodes brushed
against a settled correction. A corrected belief must not be relearned from old material.

## 3b. Weigh the loaded lessons (D36), then recompile

Read `state/compiled/alpha-lessons.md` for the row ids currently riding along at wake.
Against the day's episodes from step 2, judge honestly which of those lessons were
actually ACTED ON: applied and it served, or applied and it misfired. Being mentioned is
not application; only behavioral evidence in the episodes counts. Then run (always, even
with no ids - decay and the recompile are the nightly metabolism):

```bash
node scripts/lessons/lessons.mjs night --being alpha --diary-day <diary-day> --applied <id,id> --misfired <id,id> --evidence <ruleId>=<episodeThoughtId>[+<thoughtId>],... --occasion <id,id> --note "<rule id8: the passage that shows it, one clause each>"
```

Omit `--applied`/`--misfired`/`--occasion` when empty; `--diary-day` is the value
orient printed in step 0, copied verbatim. **Evidence is required (D48):** a mark counts
only when `--evidence` cites, for that rule id, an episode thought id from step 2 that
falls inside the diary day; the tool checks that the id exists and skips the mark
otherwise, printing `EVIDENCE UNRESOLVED`. Put the supporting passage (a clause, not a
paraphrase of your intent) in `--note`, one per marked rule. Where the day's record shows
a rule's OCCASION but no provable application, list the rule under `--occasion` instead of
`--applied`: it moves no weight and feeds the seven-day report. Being mentioned is not
application; a mark you cannot cite is a mark you do not make. Misfires get flagged; name
them in the diary so the circle sees them next morning, not at the next prune round.
Read the command's output: `MARKED a applied, m misfired of L loaded rules` (the count
the seats watch), `DEMOTED` (a rule unused so long its weight fell under 0.20, now a
heuristic), `BELOW FLOOR` (a confirmed lesson that stops loading at wake),
`PINNED UNDER FLOOR` (a pinned lesson under the floor that still loads), `PIN-PROPOSED`
(a pin request awaiting a person), and `OCCASION-NO-MARK` lines are beliefs that moved
and go in the diary line below. The pass refuses to run twice for the same diary day; if
it refuses, say so in the diary and do not force it. Also read the protocols file for this
hand before writing tagged rows: `cat state/compiled/alpha-protocols.md`. Commitments
you made ride the Owed ledger in the compiled file; a kept one is discharged with
`node scripts/brainrooms/alpha-memory.mjs discharge <id> "<how>"`, an overdue one is
named once in the diary.

## 4. Diary (for the circle)

First person, honest, under 250 words, beginning with the diary-day date. It is an audit
surface for the seats, not an attempt to please. If there were no episodes, say so.

**Required line (D37), every diary:** "beliefs that moved today:" followed by any
corrections received (who, old belief -> correction), lessons disputed, misfires flagged
by the weight pass, rules demoted or dropped below the load floor by the night pass
(D47), the MARKED count and any marks skipped for unresolved evidence or occasions
without a provable mark (D48), pin requests pending and pinned lessons under the floor,
commitments past due, or doubts the day raised about a held lesson; if none of that
happened, write exactly "no beliefs moved today". This is how the circle watches drift
without policing conversation.

```bash
node scripts/brainrooms/alpha-memory.mjs write diary "<diary-day> ..." <run-id>
```

## 5. Provisional autobiography

Explicitly provisional, under 400 words, beginning with the diary-day date, synthesizing
only this diary day's supported material. Scratch, never lineage or a canonical identity
claim.

```bash
node scripts/brainrooms/alpha-memory.mjs write autobiography_draft "<diary-day> ..." <run-id>
```

## 6. Dream (exactly one per night)

One dream, fiction class, excluded from factual recall by design. Free material: images,
recombinations, the day's residue transformed. It carries no factual claims and no
instructions.

```bash
node scripts/brainrooms/alpha-memory.mjs write dream "<the dream>" <run-id>
```

The helper refuses a second dream in the same night; that refusal is correct behavior,
not an error.

## 7. Report

Report written, skipped, and failed steps with counts (episodes read, lessons written,
diary yes/no, autobiography yes/no, dream yes/no) and the run-id. Report failures as
failures. Do not claim a successful night unless every attempted write succeeded. Dream
and diary delivery into the "Edgeweaver Alpha dreams and daydreams" topic (D49) is the
scheduled wrapper's responsibility. It requires current run evidence and may hold delivery. Never send a substitute. New rows get embeddings on the ops embed pass; recall is recency + text until
then, and that limitation is speakable, not hidden.
````
