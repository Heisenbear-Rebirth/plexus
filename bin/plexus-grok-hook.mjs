#!/usr/bin/env node
// Grok Build hook → Plexus. Grok Build runs this for a few conversation events
// (see src/grok-setup.mjs) with the event's JSON on stdin and reads a JSON
// answer from stdout. The script forwards the event to the local Plexus
// service and prints what it answers. Whatever goes wrong, it prints {} and
// exits 0, so Grok Build simply carries on.
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Tests point it at another Plexus folder.
const root = process.env.PLEXUS_HOOK_ROOT ? resolve(process.env.PLEXUS_HOOK_ROOT) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const event = process.argv[2] || '';
const KEEP = ['conversation_id', 'generation_id', 'session_id', 'model', 'status', 'loop_count', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens',
  'workspace_roots', 'tool_name', 'hook_event_name', 'cursor_version', 'transcript_path', 'composer_mode', 'reason', 'trigger'];

// PowerShell may pass the answer on in the console code page; ASCII survives any.
const print = value => process.stdout.write(JSON.stringify(value).replace(/[\u007f-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));

function readInput(limitMs = 3000) {
  return new Promise(done => {
    const chunks = []; let size = 0;
    const finish = () => done(Buffer.concat(chunks).toString('utf8'));
    const timer = setTimeout(finish, limitMs);
    process.stdin.on('data', chunk => { size += chunk.length; if (size <= 4 * 1024 * 1024) chunks.push(chunk); });
    process.stdin.on('end', () => { clearTimeout(timer); finish(); });
    process.stdin.on('error', () => { clearTimeout(timer); finish(); });
  });
}

try {
  const raw = JSON.parse((await readInput()).replace(/^﻿/, '') || '{}');
  const payload = Object.fromEntries(KEEP.filter(key => raw[key] !== undefined).map(key => [key, raw[key]]));
  // Only the start of a prompt is kept, to name the conversation.
  if (typeof raw.prompt === 'string') payload.prompt = raw.prompt.slice(0, 300);
  const connection = JSON.parse(await readFile(join(root, '.plexus', 'connection.json'), 'utf8'));
  const url = new URL('/api/grok/hook', connection.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('not local');
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ event, payload, cwd: process.cwd(), projectDir: process.env.CURSOR_PROJECT_DIR || null }) });
  const result = response.ok ? await response.json() : {};
  print(result?.response && typeof result.response === 'object' ? result.response : {});
} catch { print({}); }
