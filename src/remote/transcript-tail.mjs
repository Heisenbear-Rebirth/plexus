import { open } from 'node:fs/promises';
import { slimMessage } from '../claude-live-feed.mjs';

// Reads a Claude transcript backwards, one page at a time. Transcripts reach
// hundreds of MB, and more than half of that is request logs, so the file is
// never read whole and log lines are skipped without parsing.
//
// A transcript is a tree: editing an earlier prompt leaves the old branch in
// the file. Only the branch that ends at the newest message is returned.
const BLOCK = 512 * 1024, MAX_SCAN = 48 * 1024 * 1024, MAX_LINE = 32 * 1024 * 1024;
const SKIP = /^\{"(?:type":"(?:api-request|file-history|queue-operation|last-prompt|ai-title|call-started|atis-latch|cost-state|mode|session-owner|tools-used|summary|custom-title|agent-)|hash":)/;
const SHOWN_SYSTEM = new Set(['compact_boundary', 'local_command', 'api_error', 'informational', 'stop_hook_summary', 'model_fallback']);

function record(line) {
  if (SKIP.test(line)) return null;
  let r; try { r = JSON.parse(line); } catch { return null; }
  if (!r?.uuid || r.isSidechain === true) return null;
  return ['user', 'assistant', 'system', 'attachment'].includes(r.type) ? r : null;
}
// What the view shows of a record, or null for one that only links the tree.
export function transcriptMessage(r) {
  if (r.type === 'user' || r.type === 'assistant') {
    return { ...slimMessage(r), at: r.timestamp ?? null, ...(Number.isFinite(r.thinkingDurationMs) ? { thinkingMs: r.thinkingDurationMs } : {}) };
  }
  if (r.type === 'attachment' && r.attachment?.type === 'queued_command') {
    const a = r.attachment;
    return { ...slimMessage({ type: 'user', uuid: a.source_uuid ?? r.uuid, message: { role: 'user', content: a.prompt } }), at: r.timestamp ?? null, queued: true,
      ...(a.commandMode && a.commandMode !== 'prompt' ? { mode: a.commandMode } : {}), ...(a.origin?.kind ? { origin: a.origin.kind } : {}), ...(a.isMeta ? { meta: true } : {}) };
  }
  if (r.type === 'system' && SHOWN_SYSTEM.has(r.subtype)) {
    const { type, subtype, uuid, timestamp, content, compactMetadata, compact_metadata, level, error } = r;
    return { type, subtype, uuid, at: timestamp ?? null, data: { content: typeof content === 'string' ? content.slice(0, 20000) : null, ...(compactMetadata || compact_metadata ? { compact_metadata: compactMetadata ?? compact_metadata } : {}),
      ...(level ? { level } : {}), ...(error ? { error: typeof error === 'string' ? error : error.message ?? error.status ?? null } : {}) } };
  }
  return null;
}

// `cursor` continues where an earlier page stopped. Returns messages oldest
// first and the next cursor, or null at the beginning of the conversation.
export async function readPage(filename, { cursor = null, minimum = 60, block = BLOCK, maxScan = MAX_SCAN } = {}) {
  const file = await open(filename, 'r');
  try {
    let position = cursor?.offset ?? (await file.stat()).size, want = cursor?.want ?? null, following = Boolean(cursor), rest = Buffer.alloc(0), scanned = 0, consumed = position, ended = false;
    const kept = [], aside = new Map(); // tool results beside the branch, by the call they answer
    const take = r => {
      const message = transcriptMessage(r); if (message) kept.push(message);
      if (r.type !== 'assistant') return;
      // Parallel calls: only one result continues the branch, the others hang off their own call.
      const beside = aside.get(r.uuid); if (beside) { aside.delete(r.uuid); kept.splice(message ? kept.length - 1 : kept.length, 0, ...beside); }
    };
    const see = line => {
      const r = record(line); if (!r) return;
      if (!following) { if (r.type === 'attachment' && r.attachment?.type !== 'queued_command') return; following = true; want = r.uuid; }
      if (r.uuid === want) { want = r.parentUuid ?? r.logicalParentUuid ?? null; if (!want) ended = true; return take(r); }
      if (r.type === 'user' && Array.isArray(r.message?.content) && r.message.content.some(b => b?.type === 'tool_result')) {
        const call = r.sourceToolAssistantUUID ?? r.parentUuid, message = transcriptMessage(r);
        if (call) aside.set(call, [...(aside.get(call) ?? []), message]);
      }
    };
    while (position > 0 && !ended && kept.length < minimum && scanned < maxScan) {
      const size = Math.min(block, position), chunk = Buffer.alloc(size);
      await file.read(chunk, 0, size, position - size); position -= size; scanned += size;
      let data = rest.length ? Buffer.concat([chunk, rest]) : chunk, end = data.length;
      // Whole lines only; the first piece may continue in the previous block.
      let start = data.lastIndexOf(10, end - 1);
      while (start >= 0 && !ended && kept.length < minimum) {
        if (end - start > 1) see(data.toString('utf8', start + 1, end));
        end = start; consumed = position + end; start = end > 0 ? data.lastIndexOf(10, end - 1) : -1;
      }
      rest = data.subarray(0, end);
      if (rest.length > MAX_LINE) rest = Buffer.alloc(0);
      if (position === 0 && !ended && kept.length < minimum && rest.length) { see(rest.toString('utf8')); consumed = 0; }
    }
    // A result whose call lies on an older page is still shown, with what this page has.
    for (const beside of aside.values()) if (consumed > 0 && !ended) kept.push(...beside);
    return { messages: kept.reverse(), cursor: ended || consumed <= 0 ? null : { offset: consumed, want } };
  } finally { await file.close(); }
}
