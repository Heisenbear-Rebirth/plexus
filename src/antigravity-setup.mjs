// Connecting Antigravity: Plexus adds one MCP server, "plexus", to the user's
// ~/.gemini/config/mcp_config.json (Antigravity's global MCP configuration;
// ~/.gemini/antigravity/mcp_config.json links to it) and removes exactly that
// entry again. Other servers stay as they are; the file is backed up under
// .plexus/antigravity/backup before the first change. No hooks are needed:
// Antigravity names the calling conversation in every MCP call.
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { antigravityHome } from './antigravity.mjs';
import { replaceFile } from './replace-file.mjs';

const SERVER = 'plexus';
export function antigravityConfigFile(home = homedir()) { return join(home, '.gemini', 'config', 'mcp_config.json'); }
// Inside Plexus.exe (the desktop app) Node needs ELECTRON_RUN_AS_NODE.
export function antigravityMcpEntry(root, execPath = process.execPath) {
  const plain = /^node(\.exe)?$/i.test(basename(execPath));
  return { command: execPath, args: [join(root, 'bin', 'plexus.mjs'), 'mcp', '--client', 'antigravity'], ...(plain ? {} : { env: { ELECTRON_RUN_AS_NODE: '1' } }) };
}
const ourServer = entry => Array.isArray(entry?.args) && entry.args.some(a => typeof a === 'string' && /plexus\.mjs$/i.test(a)) && entry.args.includes('antigravity');

async function readConfig(file) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return { exists: false, data: {} }; throw error; }
  if (!text.trim()) return { exists: true, data: {} };
  let data;
  try { data = JSON.parse(text.replace(/^﻿/, '')); }
  catch { throw new Error(`${file} 不是标准 JSON（可能带注释），为避免改坏它，没有修改。请手动处理后重试。`); }
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.mcpServers !== undefined && (typeof data.mcpServers !== 'object' || Array.isArray(data.mcpServers)))
    throw new Error(`${file} 的格式不对，没有修改。`);
  return { exists: true, data };
}
// Written in place of the file a link points to, so the link stays a link.
async function writeConfig(file, data) {
  const target = existsSync(file) ? await realpath(file) : file;
  await mkdir(dirname(target), { recursive: true });
  const temporary = target + '.plexus-' + process.pid + '.tmp';
  await writeFile(temporary, JSON.stringify(data, null, 2) + '\n');
  await replaceFile(temporary, target);
}
async function backup(root, file) {
  if (!existsSync(file)) return;
  const folder = join(root, '.plexus', 'antigravity', 'backup'), target = join(folder, 'mcp_config.json');
  if (existsSync(target)) return;
  await mkdir(folder, { recursive: true }); await copyFile(file, target);
}

export async function antigravitySetupStatus({ root, home = homedir(), execPath = process.execPath } = {}) {
  const file = antigravityConfigFile(home);
  let config;
  try { config = await readConfig(file); } catch (error) { return { available: existsSync(antigravityHome(home)), installed: false, upToDate: false, error: error.message, file }; }
  const server = config.data.mcpServers?.[SERVER];
  return { available: existsSync(antigravityHome(home)), installed: ourServer(server), upToDate: ourServer(server) && JSON.stringify(server) === JSON.stringify(antigravityMcpEntry(root, execPath)),
    foreign: Boolean(server) && !ourServer(server), error: null, file };
}

export async function installAntigravity({ root, home = homedir(), execPath = process.execPath, refresh = async () => false } = {}) {
  const file = antigravityConfigFile(home), config = await readConfig(file);
  const existing = config.data.mcpServers?.[SERVER];
  if (existing && !ourServer(existing)) throw new Error(`${file} 里已经有一个名为 plexus 的 MCP 服务器，且不是 Plexus 为 Antigravity 添加的，没有覆盖。`);
  const entry = antigravityMcpEntry(root, execPath);
  let refreshed = false;
  if (JSON.stringify(existing) !== JSON.stringify(entry)) {
    await backup(root, file);
    await writeConfig(file, { ...config.data, mcpServers: { ...(config.data.mcpServers || {}), [SERVER]: entry } });
    refreshed = await refresh();
  }
  return { ...await antigravitySetupStatus({ root, home, execPath }), refreshed };
}

export async function uninstallAntigravity({ root, home = homedir(), execPath = process.execPath, refresh = async () => false } = {}) {
  const file = antigravityConfigFile(home), config = await readConfig(file);
  let refreshed = false;
  if (ourServer(config.data.mcpServers?.[SERVER])) {
    const servers = { ...config.data.mcpServers }; delete servers[SERVER];
    await writeConfig(file, { ...config.data, mcpServers: servers });
    refreshed = await refresh();
  }
  return { ...await antigravitySetupStatus({ root, home, execPath }), refreshed };
}
