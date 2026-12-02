// Stand-in for `codex app-server` (stdio JSON-RPC), answering like CLI 0.164.
// Modes: chatgpt (account with windows), apikey (account null), hang (never answers).
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
// The adapter appends the `app-server` subcommand after the fixture's own arguments.
const [mode = 'chatgpt', log] = process.argv.slice(2).filter(arg => arg !== 'app-server');
const reply = (id, body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (log) appendFileSync(log, message.method + '\n');
  if (mode === 'hang' || message.id === undefined) return;
  if (message.method === 'initialize') return reply(message.id, { result: { userAgent: 'fake' } });
  if (message.method === 'account/read') return reply(message.id, { result: mode === 'apikey'
    ? { account: null, requiresOpenaiAuth: false } : { account: { type: 'chatgpt', email: 'private@example.invalid', planType: 'plus' }, requiresOpenaiAuth: true } });
  if (message.method === 'account/rateLimits/read') {
    // A notification arrives first, as the real server sends status updates.
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'account/rateLimits/updated', params: {} }) + '\n');
    return reply(message.id, { result: { accountId: 'private-account', ordinaryUsageAllowed: true,
      rateLimits: { limitId: 'codex', primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 7, windowDurationMins: 10080, resetsAt: 1900500000 } } } });
  }
  reply(message.id, { error: { code: -32601, message: 'unknown method' } });
});
// Like the real server, exit when the client closes stdin.
process.stdin.on('end', () => process.exit(0));
