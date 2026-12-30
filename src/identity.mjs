import { readdirSync, readFileSync } from 'node:fs'; // Synchronous for the reason given in client.mjs.
import { join } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

export async function detectSender({ client, metadata = {} } = {}) {
  let turn = metadata['x-codex-turn-metadata'];
  if (typeof turn === 'string') { try { turn = JSON.parse(turn); } catch { turn = null; } }
  const codexId = metadata['openai/threadId'] || metadata['openai/thread_id'] || turn?.thread_id;
  const chosen = client || process.env.PLEXUS_CLIENT || (codexId ? 'codex' : null);
  // Claude Desktop starts one MCP process for all chats; they share one address.
  if (chosen === 'desktop') return { client: 'desktop', id: 'claude-chat' };
  if (chosen === 'antigravity') throw new Error('Antigravity 请使用 Plexus MCP 服务器的 send_message 工具：Antigravity 会在调用里注明是哪个会话；命令行无法确认。');
  if (chosen === 'grok') throw new Error('Grok Build 请使用 MCP 工具 plexus_send_message，由 Plexus 钩子证明会话身份；命令行无法确认是哪个 Grok Build 会话。');
  if (chosen === 'opencode') throw new Error('OpenCode 请使用原生插件 plexus_send_message 发送消息、plexus_context_checkpoint 提交维护回执；共享 CLI/MCP 不提供可验证的会话身份。');
  if (chosen === 'codex' || (!chosen && process.env.CODEX_THREAD_ID && !process.env.CLAUDE_CODE_ENTRYPOINT)) {
    const id = codexId || process.env.CODEX_THREAD_ID;
    if (!id) throw new Error('当前进程没有 Codex 会话身份。');
    return { client: 'codex', id };
  }
  if (chosen && chosen !== 'claude') throw new Error('客户端类型必须是 codex、claude 或 desktop。');
  // Match a real ancestor process to Claude's live registry. No arbitrary --from flag.
  const ancestors = await processAncestors();
  const directory = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions');
  let files;
  try { files = readdirSync(directory); } catch { throw new Error('没有找到当前 Claude 会话的身份。请从 Claude 的工具进程启动此命令。'); }
  for (const pid of ancestors) {
    const filename = `${pid}.json`;
    if (!files.includes(filename)) continue;
    try {
      const record = JSON.parse(readFileSync(join(directory, filename), 'utf8'));
      if (record.pid === pid && record.sessionId) return { client: 'claude', id: record.sessionId };
    } catch { /* A session can end while its process tree is inspected. */ }
  }
  if (!chosen && process.env.CODEX_THREAD_ID) return { client: 'codex', id: process.env.CODEX_THREAD_ID };
  throw new Error('无法从进程来源确认当前会话；请在 Codex 或 Claude Code 的工具环境中调用。');
}
async function processAncestors() {
  if (process.platform === 'win32') {
    const script = `$currentProcessId = ${process.pid}; $ancestorIds = @(); for ($step = 0; $step -lt 16 -and $currentProcessId -gt 0; $step++) { $entry = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $currentProcessId); if (-not $entry) { break }; $ancestorIds += [int]$entry.ProcessId; $currentProcessId = [int]$entry.ParentProcessId }; ConvertTo-Json -Compress -InputObject @($ancestorIds)`;
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 10000 });
    return JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
  }
  const result = [];
  let pid = process.pid;
  for (let index = 0; index < 16 && pid > 1; index++) {
    result.push(pid);
    try { const { stdout } = await exec('ps', ['-o', 'ppid=', '-p', String(pid)], { timeout: 2000 }); pid = Number(stdout.trim()); } catch { break; }
  }
  return result;
}
