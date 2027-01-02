// Opens a closed Claude session in VS Code while nobody may be at the computer,
// because a paired phone asked for it. The phone only names a session that is
// already known here; the program, the folder and the link are settled below.
//
// VS Code hands a link to the window that was last in front, and nobody can
// bring a window to the front from afar. Its own status report names every
// window with a number, and a link may carry that number.
import { execFile, spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { directory, openFolders, openWindowFor, vscodeStateFile } from './client-opener.mjs';

const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sleep = ms => new Promise(done => setTimeout(done, ms));
const output = (file, args, options) => new Promise(done => execFile(file, args, { windowsHide: true, encoding: 'utf8', timeout: 15000, ...options }, (error, stdout) => done(stdout ?? '')));

/** The environment of a program that the user starts: nothing of this service's own. */
export function userEnvironment(env = process.env) {
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !/^(ELECTRON_|VSCODE_|CLAUDE|PLEXUS_|NODE_OPTIONS$)/i.test(name)));
  if (env.LOCALAPPDATA) clean.TEMP = clean.TMP = join(env.LOCALAPPDATA, 'Temp'); // The service has one of its own.
  return clean;
}

// What the user has installed as the program for vscode: links.
async function installedCode() {
  const found = /"([^"]+\\Code\.exe)"/i.exec(await output('reg.exe', ['query', 'HKCR\\vscode\\shell\\open\\command', '/ve']))?.[1];
  try { await access(found); return found; } catch { throw new Error('这台电脑上没有找到 VS Code。'); }
}

/** What `code --status` says: its windows, [{ id, title }], and the names of all folders in them. */
export const windowsIn = report => ({ windows: [...report.matchAll(/window \[(\d+)\] \((.*)\)\s*$/gm)].map(([, id, title]) => ({ id: Number(id), title })),
  folders: [...report.matchAll(/^\|\s+Folder \((.*)\): /gm)].map(([, name]) => name) });

/** The windows of this project. A title ends with the project, perhaps the
 *  profile, and the program; before that stands a tab, which may have any name. */
export function windowsOf({ windows, folders }, target) {
  const name = basename(target).toLowerCase(), space = name.replace(/\.code-workspace$/, ''), own = space === name ? [name] : [space + ' (workspace)', space + ' (工作区)'];
  const names = [...new Set([...own, ...folders.map(f => f.toLowerCase())])].sort((a, b) => b.length - a.length);
  const project = title => {
    let rest = title.toLowerCase();
    for (let cut = rest.lastIndexOf(' - '), more = 2; cut >= 0 && more--; cut = rest.lastIndexOf(' - ')) {
      rest = rest.slice(0, cut); const found = names.find(n => rest === n || rest.endsWith(' - ' + n)); if (found) return found;
    }
    return null;
  };
  return windows.filter(w => own.includes(project(w.title)));
}

export function createWaker({ code = installedCode, args = [], env = userEnvironment(), stateFile = vscodeStateFile(), pollMs = 1500, windowMs = 28000, settleMs = 2000,
  report = async file => output(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${join(dirname(file), 'bin', 'code.cmd')}" ${[...args, '--status'].map(a => `"${a}"`).join(' ')}"`], { env, windowsVerbatimArguments: true }),
  start = (file, more) => { const child = spawn(file, [...args, ...more], { env, detached: true, stdio: 'ignore' }); child.on('error', () => {}); child.unref(); } } = {}) {
  let work = null;
  async function wake(session) {
    if (session?.client !== 'claude' || !SESSION.test(session.id)) throw new Error('只能打开 Claude 会话。');
    const cwd = await directory(session.cwd); if (!cwd) throw new Error('找不到这个会话的项目文件夹。');
    const file = await code(), open = await openWindowFor(stateFile, cwd), target = open ?? cwd, look = async () => windowsIn(await report(file));
    const before = await look(), fresh = now => now.windows.filter(w => w.title && !before.windows.some(old => old.id === w.id));
    // Another project of the same name may be open while this one is not.
    const another = !open && (await openFolders(stateFile)).some(path => basename(path).toLowerCase() === basename(cwd).toLowerCase());
    let fits = another ? [] : windowsOf(before, target);
    if (!fits.length) {
      // Opens the project, or brings up its window if that one has another kind of title.
      start(file, [target]);
      for (const until = Date.now() + windowMs; !fits.length;) {
        if (Date.now() > until) throw new Error('VS Code 没有打开这个项目的窗口，可能在等电脑上的确认。');
        await sleep(pollMs); const now = await look(); fits = another ? [] : windowsOf(now, target);
        if (!fits.length) fits = fresh(now);
      }
      await sleep(settleMs); // Its extensions are still starting.
    }
    // In the wrong window the session would be opened a second time.
    if (fits.length > 1) throw new Error('有几个同名项目的 VS Code 窗口，分不清是哪一个。请在电脑上打开。');
    start(file, ['--open-url', '--', `vscode://anthropic.claude-code/open?session=${session.id}&windowId=${fits[0].id}`]);
    return { window: fits[0].id };
  }
  // One after the other: two at once would not know each other's windows.
  return { wake(session) { const mine = (work ?? Promise.resolve()).catch(() => {}).then(() => wake(session)); work = mine; return mine; } };
}
