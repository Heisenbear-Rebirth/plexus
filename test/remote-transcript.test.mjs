import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from './fixtures/temporary-directory.mjs';
import { readPage } from '../src/remote/transcript-tail.mjs';

let n = 0;
const at = () => new Date(Date.parse('2026-12-30T00:00:00Z') + ++n * 1000).toISOString();
const user = (uuid, parentUuid, content, extra) => ({ parentUuid, isSidechain: false, type: 'user', message: { role: 'user', content }, uuid, timestamp: at(), ...extra });
const reply = (uuid, parentUuid, content, id = 'm' + uuid, extra) => ({ parentUuid, isSidechain: false, message: { role: 'assistant', id, content: [content] }, type: 'assistant', uuid, timestamp: at(), ...extra });
const text = value => ({ type: 'text', text: value }), call = id => ({ type: 'tool_use', id, name: 'Bash', input: {} }), result = id => [{ type: 'tool_result', tool_use_id: id, content: 'out ' + id }];
async function transcript(t, records) {
  const directory = await mkdtemp(join(tmpdir(), 'plexus-tail-')), file = join(directory, 't.jsonl');
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(file, records.map(r => typeof r === 'string' ? r : JSON.stringify(r)).join('\n') + '\n'); return file;
}
const show = messages => messages.map(m => `${m.uuid}:${(Array.isArray(m.message?.content) ? m.message.content.map(b => b.text ?? b.id ?? b.tool_use_id ?? b.type).join('+') : m.message?.content) ?? m.subtype}`);

test('only the branch that leads to the newest message is shown', async t => {
  const file = await transcript(t, [user('a', null, 'one'), reply('b', 'a', text('old answer')), user('x', 'b', 'abandoned'), reply('y', 'x', text('abandoned answer')),
    { type: 'api-request-blob', hash: 'h', content: 'z'.repeat(5000) }, user('c', 'b', 'edited 提示🙂'), { parentUuid: 'c', type: 'attachment', attachment: { type: 'date' }, uuid: 'd' }, reply('e', 'd', text('new answer')), { type: 'last-prompt', leafUuid: 'e' }]);
  const page = await readPage(file);
  assert.deepEqual(show(page.messages), ['a:one', 'b:old answer', 'c:edited 提示🙂', 'e:new answer']); assert.equal(page.cursor, null);
});

test('results of parallel calls are all kept, next to the call they answer', async t => {
  const file = await transcript(t, [user('a', null, 'go'), reply('b1', 'a', call('t1'), 'm'), reply('b2', 'b1', call('t2'), 'm'), user('r1', 'b1', result('t1'), { sourceToolAssistantUUID: 'b1' }),
    user('r2', 'b2', result('t2'), { sourceToolAssistantUUID: 'b2' }), reply('c', 'r2', text('done'))]);
  assert.deepEqual(show((await readPage(file)).messages), ['a:go', 'b1:t1', 'r1:t1', 'b2:t2', 'r2:t2', 'c:done']);
});

test('pages join without gaps or repeats, whatever the block size, also across a compaction', async t => {
  const records = [user('u0', null, 'start')]; let last = 'u0';
  for (let i = 1; i <= 120; i++) { records.push(reply('n' + i, last, text('消息' + i + '🙂'))); last = 'n' + i; if (i % 7 === 0) records.push('{"type":"api-request","id":"' + 'q'.repeat(900) + '"}'); }
  records.push({ parentUuid: null, logicalParentUuid: last, type: 'system', subtype: 'compact_boundary', uuid: 'cb', timestamp: at(), compactMetadata: { trigger: 'auto', preTokens: 9 } });
  records.push(user('s', 'cb', 'summary', { isCompactSummary: true }), reply('z', 's', text('after')));
  const file = await transcript(t, records);
  for (const block of [97, 1000, 1 << 20]) {
    const all = []; let cursor = null, pages = 0;
    do { const page = await readPage(file, { cursor, minimum: 25, block }); all.unshift(...page.messages); cursor = page.cursor; pages++; } while (cursor && pages < 50);
    assert.equal(all.length, 124, `block ${block}`); assert.equal(new Set(all.map(m => m.uuid)).size, 124);
    assert.deepEqual([all[0].uuid, all[57].uuid, all[121].subtype, all[122].summary, all[123].uuid], ['u0', 'n57', 'compact_boundary', true, 'z']);
  }
});

test('a prompt sent during a turn, thinking time and subagent lines', async t => {
  const file = await transcript(t, [user('a', null, 'go'), reply('b', 'a', { type: 'thinking', thinking: 'secret', signature: 's'.repeat(999) }, 'm', { thinkingDurationMs: 17200 }),
    { ...reply('side', 'b', text('subagent')), isSidechain: true }, { parentUuid: 'b', type: 'attachment', uuid: 'q', timestamp: at(), attachment: { type: 'queued_command', prompt: [text('also this')], source_uuid: 'sent', commandMode: 'prompt' } }, reply('c', 'q', text('ok'))]);
  const { messages } = await readPage(file);
  assert.deepEqual(show(messages), ['a:go', 'b:thinking', 'sent:also this', 'c:ok']);
  assert.equal(messages[1].thinkingMs, 17200); assert.ok(!JSON.stringify(messages).includes('secret')); assert.equal(messages[2].queued, true);
});

test('a missing or half-written last line does no harm', async t => {
  const file = await transcript(t, [user('a', null, 'one'), reply('b', 'a', text('two')), '{"parentUuid":"b","type":"assis']);
  assert.deepEqual(show((await readPage(file)).messages), ['a:one', 'b:two']);
  assert.deepEqual(await readPage(await transcript(t, ['']), {}), { messages: [], cursor: null });
});
