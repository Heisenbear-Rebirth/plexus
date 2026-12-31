import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createStartup, LOGIN } from '../desktop/startup.mjs';

// As Electron does it on Windows: a value in the Run key, and Windows' own mark whether it may run.
function fakeApp(isPackaged = true) {
  const windows = { entry: null, allowed: true };
  return { windows, isPackaged,
    getLoginItemSettings: ({ args }) => ({ openAtLogin: windows.entry !== null && windows.entry.join() === args.join(), launchItems: windows.entry ? [{ name: 'Plexus', args: windows.entry, enabled: windows.allowed }] : [] }),
    setLoginItemSettings({ openAtLogin, enabled, args }) { windows.entry = openAtLogin ? args : null; if (openAtLogin) windows.allowed = enabled; } };
}
test('starting with Windows is one switch, and says so when Windows itself has switched it off', () => {
  const app = fakeApp(), told = [], startup = createStartup({ app, changed: s => told.push(s.on) });
  assert.deepEqual(startup.state(), { supported: true, on: false });
  assert.deepEqual(startup.set(true), { supported: true, on: true }); assert.deepEqual(app.windows.entry, ['--hidden']);
  app.windows.allowed = false; assert.equal(startup.state().on, false, 'switched off in the Task Manager');
  assert.equal(startup.set(true).on, true, 'and on again here'); assert.equal(startup.set(false).on, false); assert.equal(app.windows.entry, null);
  assert.deepEqual(told, [true, true, false]);
});
test('from source nothing is written', () => {
  const app = fakeApp(false), startup = createStartup({ app }); assert.deepEqual(startup.set(true), { supported: false, on: false }); assert.equal(app.windows.entry, null);
});
test('the installer writes the entry that the app looks for', async () => {
  const script = await readFile(new URL('../desktop/build/installer.nsh', import.meta.url), 'utf8');
  assert.match(script, new RegExp(`WriteRegStr HKCU "Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Run" "${LOGIN.name}" '"\\$INSTDIR\\\\Plexus.exe" ${LOGIN.args.join(' ')}'`));
});
