// Connecting Grok Build (formerly Cursor): Plexus adds its hook script to the
// user's ~/.cursor/hooks.json and its MCP server to ~/.cursor/mcp.json, and
// removes exactly those entries again. Other hooks and servers stay as they
// are; each file is backed up under .plexus/grok/backup before the first change.
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { LOOP_LIMIT } from './grok-bridge.mjs';
import { replaceFile } from './replace-file.mjs';

export const HOOK_EVENTS = ['sessionStart', 'sessionEnd', 'beforeSubmitPrompt', 'stop', 'preToolUse'];
const MARK = 'plexus-grok-hook.mjs', SERVER = 'plexus';

export function cursorDirectory(home = homedir()) { return join(home, '.cursor'); }
// Grok Build runs hook commands in PowerShell (`& <command>`), so quoted
// paths work. Inside Plexus.exe (the desktop app) Node needs
// ELECTRON_RUN_AS_NODE, which a small .cmd sets.
export function nodeRuntime(root, execPath = process.execPath) {
  const plain = /^node(\.exe)?$/i.test(basename(execPath));
  return plain ? { command: execPath, env: {} } : { command: join(root, '.plexus', 'grok', 'run-node.cmd'), env: { ELECTRON_RUN_AS_NODE: '1' }, electron: execPath };
}
export function hookCommand(root, event, runtime = nodeRuntime(root)) {
  return `"${runtime.command}" "${join(root, 'bin', MARK)}" ${event}`;
}
export function hookEntry(root, event, runtime) {
  return { command: hookCommand(root, event, runtime), timeout: 10,
    ...(event === 'stop' ? { loop_limit: LOOP_LIMIT } : {}),
    ...(event === 'preToolUse' ? { matcher: 'plexus_(send_message|session_interface)' } : {}) };
}
export function mcpEntry(root, execPath = process.execPath) {
  const plain = /^node(\.exe)?$/i.test(basename(execPath));
  return { command: execPath, args: [join(root, 'bin', 'plexus.mjs'), 'mcp', '--client', 'grok'], ...(plain ? {} : { env: { ELECTRON_RUN_AS_NODE: '1' } }) };
}
const ours = entry => typeof entry?.command === 'string' && entry.command.includes(MARK);
const ourServer = entry => Array.isArray(entry?.args) && entry.args.some(a => typeof a === 'string' && /plexus\.mjs$/i.test(a)) && entry.args.includes('grok');

async function readJson(file) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return { exists: false, data: null }; throw error; }
  if (!text.trim()) return { exists: true, data: {} };
  try { return { exists: true, data: JSON.parse(text.replace(/^﻿/, '')) }; }
  catch { throw new Error(`${file} 不是标准 JSON（可能带注释），为避免改坏它，没有修改。请手动处理后重试。`); }
}
async function writeJson(file, data) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = file + '.plexus-' + process.pid + '.tmp';
  await writeFile(temporary, JSON.stringify(data, null, 2) + '\n');
  await replaceFile(temporary, file);
}
async function backup(root, file) {
  if (!existsSync(file)) return;
  const folder = join(root, '.plexus', 'grok', 'backup'), target = join(folder, basename(file));
  if (existsSync(target)) return;
  await mkdir(folder, { recursive: true }); await copyFile(file, target);
}

export async function grokSetupStatus({ root, home = homedir(), execPath = process.execPath } = {}) {
  const folder = cursorDirectory(home);
  const hooks = await readJson(join(folder, 'hooks.json')).catch(error => ({ error: error.message }));
  const mcp = await readJson(join(folder, 'mcp.json')).catch(error => ({ error: error.message }));
  const runtime = nodeRuntime(root, execPath);
  const present = {}, current = {};
  for (const event of HOOK_EVENTS) {
    const entries = Array.isArray(hooks.data?.hooks?.[event]) ? hooks.data.hooks[event] : [];
    present[event] = entries.some(ours);
    current[event] = entries.some(e => ours(e) && e.command === hookCommand(root, event, runtime));
  }
  const server = mcp.data?.mcpServers?.[SERVER];
  const installed = HOOK_EVENTS.every(e => present[e]) && ourServer(server);
  const upToDate = HOOK_EVENTS.every(e => current[e]) && ourServer(server) && JSON.stringify(server) === JSON.stringify(mcpEntry(root, execPath));
  return { available: existsSync(folder), installed, upToDate, partial: !installed && (Object.values(present).some(Boolean) || ourServer(server)),
    error: hooks.error || mcp.error || null, folder };
}

export async function installGrok({ root, home = homedir(), execPath = process.execPath } = {}) {
  const folder = cursorDirectory(home), hooksFile = join(folder, 'hooks.json'), mcpFile = join(folder, 'mcp.json');
  const hooks = await readJson(hooksFile), mcp = await readJson(mcpFile);
  const runtime = nodeRuntime(root, execPath);
  if (runtime.electron) {
    await mkdir(dirname(runtime.command), { recursive: true });
    await writeFile(runtime.command, `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${runtime.electron}" %*\r\n`);
  }
  const hookData = hooks.data && typeof hooks.data === 'object' && !Array.isArray(hooks.data) ? hooks.data : {};
  if (hookData.hooks !== undefined && (typeof hookData.hooks !== 'object' || Array.isArray(hookData.hooks))) throw new Error(`${hooksFile} 的 hooks 字段格式不对，没有修改。`);
  const next = { ...hookData, version: Number.isInteger(hookData.version) && hookData.version > 0 ? hookData.version : 1, hooks: { ...(hookData.hooks || {}) } };
  for (const event of HOOK_EVENTS) {
    const entries = Array.isArray(next.hooks[event]) ? next.hooks[event].filter(e => !ours(e)) : [];
    next.hooks[event] = [...entries, hookEntry(root, event, runtime)];
  }
  const mcpData = mcp.data && typeof mcp.data === 'object' && !Array.isArray(mcp.data) ? mcp.data : {};
  const existing = mcpData.mcpServers?.[SERVER];
  if (existing && !ourServer(existing)) throw new Error(`${mcpFile} 里已经有一个名为 plexus 的 MCP 服务器，且不是 Plexus 为 Grok Build 添加的，没有覆盖。`);
  const nextMcp = { ...mcpData, mcpServers: { ...(mcpData.mcpServers || {}), [SERVER]: mcpEntry(root, execPath) } };
  await backup(root, hooksFile); await backup(root, mcpFile);
  await writeJson(hooksFile, next); await writeJson(mcpFile, nextMcp);
  return grokSetupStatus({ root, home, execPath });
}

export async function uninstallGrok({ root, home = homedir(), execPath = process.execPath } = {}) {
  const folder = cursorDirectory(home), hooksFile = join(folder, 'hooks.json'), mcpFile = join(folder, 'mcp.json');
  const hooks = await readJson(hooksFile), mcp = await readJson(mcpFile);
  if (hooks.data?.hooks && typeof hooks.data.hooks === 'object') {
    const next = { ...hooks.data, hooks: {} };
    for (const [event, entries] of Object.entries(hooks.data.hooks)) {
      const kept = Array.isArray(entries) ? entries.filter(e => !ours(e)) : entries;
      if (!Array.isArray(kept) || kept.length) next.hooks[event] = kept;
    }
    // A file that only ever held Plexus hooks goes away with them.
    if (!Object.keys(next.hooks).length && Object.keys(next).every(k => ['version', 'hooks'].includes(k))) await rm(hooksFile, { force: true });
    else await writeJson(hooksFile, next);
  }
  if (ourServer(mcp.data?.mcpServers?.[SERVER])) {
    const servers = { ...mcp.data.mcpServers }; delete servers[SERVER];
    const next = { ...mcp.data, mcpServers: servers };
    if (!Object.keys(servers).length && Object.keys(next).every(k => k === 'mcpServers')) await rm(mcpFile, { force: true });
    else await writeJson(mcpFile, next);
  }
  await rm(join(root, '.plexus', 'grok', 'run-node.cmd'), { force: true });
  return grokSetupStatus({ root, home, execPath });
}
