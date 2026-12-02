import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { queueCodexMessage, readCodexRateLimits, MAX_CODEX_QUEUE_CHARS } from '../src/adapters/codex.mjs';
import { publicCodexQuota } from '../src/quota-state.mjs';

const fake = fileURLToPath(new URL('./fixtures/fake-codex-queue.mjs', import.meta.url));
const command = [process.execPath, fake];
const thread = '01a231d9-00be-76e2-bbdd-318e12c75f37';
async function withMode(t, mode) {
  const root = await mkdtemp(join(resolve('.plexus'), 'codex-queue-test-'));
  t.after(async () => { delete process.env.FAKE_CODEX_MODE; delete process.env.FAKE_CODEX_ARGS; assert.ok(root.startsWith(resolve('.plexus') + sep)); await rm(root, { recursive: true, force: true }); });
  process.env.FAKE_CODEX_MODE = mode; process.env.FAKE_CODEX_ARGS = join(root, 'args.json');
  return () => readFile(join(root, 'args.json'), 'utf8').then(JSON.parse);
}

test('a Codex message is queued with the text as one argument, never interpreted by a shell', async t => {
  const args = await withMode(t, 'queued');
  const text = '【Plexus 会话消息】\n"quoted" & echo injected | more ^ %PATH% \\\\server\\share\\ trailing\\';
  const result = await queueCodexMessage({ targetId: thread.toUpperCase(), text, command });
  assert.equal(result.status, 'submitted'); assert.equal(result.transport, 'codex-queue');
  assert.equal(result.queueId, '01a231db-6c2e-74d3-919c-ce56240c7b4a'); assert.equal(result.targetId, thread.toUpperCase());
  assert.deepEqual(await args(), ['queue', '--thread', thread.toUpperCase(), '--message', text]);
});

test('exit 0 without the confirmation line still counts as queued, so it is never resent', async t => {
  await withMode(t, 'silent');
  const result = await queueCodexMessage({ targetId: thread, text: 'hello', command });
  assert.equal(result.status, 'submitted'); assert.equal(result.queueId, null);
});

test('a rejected queue is not submitted and reports the first real diagnostic without the text', async t => {
  await withMode(t, 'missing');
  await assert.rejects(queueCodexMessage({ targetId: thread, text: 'secret body', command }), error => {
    assert.equal(error.code, 'CODEX_QUEUE_REJECTED'); assert.equal(error.outcome, 'not_submitted');
    assert.match(error.message, /no saved session matches/); assert.doesNotMatch(error.message, /rmcp|secret body/);
    return true;
  });
});

test('an unanswered queue is unknown, and invalid or oversized input never starts Codex', async t => {
  const args = await withMode(t, 'hang');
  await assert.rejects(queueCodexMessage({ targetId: thread, text: 'hello', command, timeoutMs: 1500 }), { code: 'CODEX_QUEUE_TIMEOUT', outcome: 'unknown' });
  await assert.rejects(queueCodexMessage({ targetId: thread, text: 'x'.repeat(MAX_CODEX_QUEUE_CHARS + 1), command }), { code: 'CODEX_MESSAGE_TOO_LONG', outcome: 'not_submitted' });
  await assert.rejects(queueCodexMessage({ targetId: 'not-a-thread', text: 'hello', command }), { code: 'CODEX_INVALID_MESSAGE' });
  assert.deepEqual(await args(), ['queue', '--thread', thread, '--message', 'hello'], 'only the timed-out call started the fake');
});

const appServer = fileURLToPath(new URL('./fixtures/fake-codex-app-server.mjs', import.meta.url));
test('account usage is read from a short-lived app-server without exposing account details', async t => {
  const root = await mkdtemp(join(resolve('.plexus'), 'codex-limits-test-'));
  t.after(async () => { assert.ok(root.startsWith(resolve('.plexus') + sep)); await rm(root, { recursive: true, force: true }); });
  const log = join(root, 'methods.txt');
  const raw = await readCodexRateLimits({ command: [process.execPath, appServer, 'chatgpt', log] });
  const quota = publicCodexQuota(raw);
  assert.equal(quota.status, 'available'); assert.deepEqual(quota.windows.map(w => w.usedPercent), [42, 7]);
  assert.doesNotMatch(JSON.stringify(quota), /private/);
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), ['initialize', 'initialized', 'account/read', 'account/rateLimits/read']);
});

test('an API-key login has no account windows, and an unanswered app-server times out', async () => {
  await assert.rejects(readCodexRateLimits({ command: [process.execPath, appServer, 'apikey'] }), { code: 'CODEX_NO_ACCOUNT' });
  await assert.rejects(readCodexRateLimits({ command: [process.execPath, appServer, 'hang'], timeoutMs: 1000 }), { code: 'CODEX_QUOTA_UNAVAILABLE' });
  await assert.rejects(readCodexRateLimits({ command: [process.execPath, join(resolve('.'), 'test', 'fixtures', 'no-such-file.mjs')] }), { code: 'CODEX_QUOTA_UNAVAILABLE' });
});
