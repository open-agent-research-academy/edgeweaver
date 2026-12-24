#!/usr/bin/env node
// Historical notes are evidence for review only.
const dry = process.argv.includes("--dry");
if (!dry) { console.error("Historical imports paused for audience verification."); process.exit(1); }
// Historical records have no independently verifiable transport envelope.
console.log("Backfill held. No eligible imports or database writes.");
