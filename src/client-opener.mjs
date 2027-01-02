// Bringing a session up in its own app, for the Dynamic Island. The service
// works out what to open; the desktop app opens it, because on Windows only
// the app the user just clicked may bring another app to the front.
//
// A plan is a short list of steps, which the desktop app checks against its
// own rules before it runs them:
//   { launch: 'vscode' | 'cursor' | 'antigravity', args: [path], foreground }
//     starts the app registered for that link scheme; a running app takes
//     the arguments over and comes to the front. With `foreground`, the next
//     steps wait until it has.
//   { url, afterForeground } opens a link. VS Code hands a link to whichever
//     of its windows is in front, so a session link only follows once the
//     window holding that project is.
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientApp } from '../public/island-state.mjs';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const fold = path => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
const samePath = (a, b) => fold(a) === fold(b);
function filePath(uri) {
  try { return typeof uri === 'string' && uri.startsWith('file:') ? fileURLToPath(uri) : null; } catch { return null; }
}
export async function directory(path) {
  try { return typeof path === 'string' && path && (await stat(path)).isDirectory() ? resolve(path) : null; } catch { return null; }
}

// Where VS Code keeps its record of open windows.
export function vscodeStateFile({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  const base = platform === 'win32' ? env.APPDATA || join(home, 'AppData', 'Roaming')
    : platform === 'darwin' ? join(home, 'Library', 'Application Support') : env.XDG_CONFIG_HOME || join(home, '.config');
  return join(base, 'Code', 'User', 'globalStorage', 'storage.json');
}

async function workspaceFolders(file) {
  try {
    const data = JSON.parse(await readFile(file, 'utf8'));
    return (Array.isArray(data.folders) ? data.folders : [])
      .map(folder => typeof folder?.path === 'string' ? resolve(dirname(file), folder.path) : filePath(folder?.uri)).filter(Boolean);
  } catch { return []; }   // a workspace file with comments is not plain JSON: it does not match
}

// VS Code's own record of its windows. Remote ones are left out.
async function recordedWindows(stateFile) {
  let state;
  try { state = JSON.parse(await readFile(stateFile, 'utf8')).windowsState; } catch { return []; }
  return [state?.lastActiveWindow, ...(Array.isArray(state?.openedWindows) ? state.openedWindows : [])]
    .filter(window => window && typeof window === 'object' && !window.remoteAuthority);
}
/** The folders and workspace files that are open in VS Code. */
export const openFolders = async stateFile => (await recordedWindows(stateFile)).map(w => filePath(w.folder) ?? filePath(w.workspaceIdentifier?.configURIPath)).filter(Boolean);

// The folder, or workspace file, of an open VS Code window that holds `cwd`;
// null when none does.
export async function openWindowFor(stateFile, cwd) {
  const windows = await recordedWindows(stateFile);
  for (const window of windows) {
    const folder = filePath(window.folder);
    if (folder && samePath(folder, cwd)) return folder;
  }
  for (const window of windows) {
    const config = filePath(window.workspaceIdentifier?.configURIPath);
    if (config && (await workspaceFolders(config)).some(folder => samePath(folder, cwd))) return config;
  }
  return null;
}

// What to open for a session: { app, steps } or { app: null, reason }.
export async function openPlan(session, { antigravity = null, stateFile = vscodeStateFile() } = {}) {
  const app = clientApp(session);
  if (!app || !ID.test(String(session.id))) return { app: null, reason: '这个会话没有可以打开的客户端。' };
  // Antigravity turns to the conversation itself; starting it again brings
  // its window up (or starts it).
  if (app.id === 'antigravity') {
    const focused = antigravity ? await antigravity.focus(session.id) : false;
    return { app: app.name, focused, steps: [{ launch: 'antigravity', args: [] }] };
  }
  const cwd = await directory(session.cwd);
  if (!cwd) return { app: null, reason: '找不到这个会话的项目文件夹。' };
  // Grok Build has no link to a conversation on this computer: its window
  // for the project comes up.
  if (app.id === 'grok') return { app: app.name, steps: [{ launch: 'cursor', args: [cwd] }] };
  // VS Code: only a window that already holds the project, since a link
  // that reached any other window would open the session there a second time.
  const target = await openWindowFor(stateFile, cwd);
  if (!target) return { app: null, reason: '没有找到打开这个项目的 VS Code 窗口。' };
  const url = session.client === 'claude' ? `vscode://anthropic.claude-code/open?session=${session.id}` : `vscode://openai.chatgpt/local/${session.id}`;
  return { app: app.name, steps: [{ launch: 'vscode', args: [target], foreground: true }, { url, afterForeground: true }] };
}
