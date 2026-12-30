// The last step: waits until Plexus itself has gone, then turns the computer
// off the normal way. Without /f and with no delay (a delay would imply /f),
// Windows still lets any other app that has something unsaved stop it. If
// Plexus is still there after a minute, the computer stays on.
//   finish-shutdown.mjs <process ids> [dry run: a file to write instead]
// Run by Plexus's own Node, detached: a detached PowerShell ends at once
// without having done anything, and says that all went well.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , ids = '', dryRun] = process.argv, waiting = ids.split(',').map(Number).filter(Number.isInteger), sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const system = args => spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'shutdown.exe'), args, { stdio: 'ignore', windowsHide: true }).status;
for (const until = Date.now() + 60_000; Date.now() < until && waiting.some(alive);) await sleep(200);
if (dryRun) writeFileSync(dryRun, `left ${waiting.filter(alive).length}, shutdown.exe answers ${system(['/a'])}`); // 1116: nothing to call off.
else if (!waiting.some(alive)) for (let i = 0; i < 3 && system(['/s', '/t', '0']) !== 0; i++) await sleep(5000);
