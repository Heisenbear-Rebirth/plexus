// Stand-in for `codex queue`: records its argv and answers like Codex CLI 0.164.
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (process.env.FAKE_CODEX_ARGS) writeFileSync(process.env.FAKE_CODEX_ARGS, JSON.stringify(args));
const mode = process.env.FAKE_CODEX_MODE || 'queued';
const thread = args[args.indexOf('--thread') + 1];
if (mode === 'queued') console.log(`Queued message 01a231db-6c2e-74d3-919c-ce56240c7b4a for thread ${thread}.`);
else if (mode === 'silent') process.exitCode = 0;
else if (mode === 'missing') { console.error('2026-12-01T00:00:00Z ERROR rmcp::transport::worker: noise'); console.error(`Error: no saved session matches ${thread}`); process.exitCode = 1; }
else if (mode === 'hang') setTimeout(() => {}, 60000);
