// Render public/logo.svg into the app icon (ICO with PNG entries), a 256 px PNG
// and tray images. Run with Electron: `npx electron scripts/make-icons.mjs`.
// With `mac` it makes the icon of the Mac app instead (remote/app/macos).
import { app, BrowserWindow } from 'electron';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..'), out = resolve(here, '..', 'build');
app.disableHardwareAcceleration();

function ico(images) {
  const header = Buffer.alloc(6); header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  const entries = [], blobs = []; let offset = 6 + 16 * images.length;
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0); entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4); entry.writeUInt16LE(32, 6); entry.writeUInt32LE(png.length, 8); entry.writeUInt32LE(offset, 12);
    entries.push(entry); blobs.push(png); offset += png.length;
  }
  return Buffer.concat([header, ...entries, ...blobs]);
}

app.whenReady().then(async () => {
  const svg = (await readFile(join(root, 'public', 'logo.svg'), 'utf8')).replace(/<title[\s\S]*?<\/desc>/, '');
  let source = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
  const win = new BrowserWindow({ width: 256, height: 256, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  const render = async size => {
    win.setContentSize(size, size);
    await win.loadURL('data:text/html,' + encodeURIComponent(`<html><body style="margin:0;background:transparent;overflow:hidden"><img src="${source}" width="${size}" height="${size}" style="display:block"></body></html>`));
    await new Promise(r => setTimeout(r, 150));
    return (await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size })).resize({ width: size, height: size, quality: 'best' }).toPNG();
  };
  if (process.argv.includes('mac')) {
    // Apple's grid: a shape of 824 on a canvas of 1024, with its shadow inside the canvas.
    const mark = svg.replace(/^[\s\S]*?<defs>/, '<defs>').replace('<rect x="1" y="1" width="62" height="62" rx="18"', '<rect width="64" height="64" rx="14.4"').replace('</svg>', '');
    const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="10" stdDeviation="10" flood-opacity=".3"/></filter><g filter="url(#shadow)"><svg x="100" y="100" width="824" height="824" viewBox="0 0 64 64" fill="none">${mark}</svg></g></svg>`;
    source = 'data:image/svg+xml;base64,' + Buffer.from(icon).toString('base64');
    const folder = join(root, 'remote', 'app', 'macos', 'Runner', 'Assets.xcassets', 'AppIcon.appiconset');
    for (const size of [16, 32, 64, 128, 256, 512, 1024]) await writeFile(join(folder, `app_icon_${size}.png`), await render(size));
    console.log('icons written to', folder);
    return app.quit();
  }
  await mkdir(out, { recursive: true });
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256], images = [];
  for (const size of sizes) images.push({ size, png: await render(size) });
  await writeFile(join(out, 'icon.ico'), ico(images));
  await writeFile(join(out, 'icon.png'), images.at(-1).png);
  await writeFile(join(out, 'tray.png'), images.find(i => i.size === 16).png);
  await writeFile(join(out, 'tray@2x.png'), images.find(i => i.size === 32).png);
  console.log('icons written to', out);
  app.quit();
});
