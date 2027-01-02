// Puts the built phone app into phone/, where Plexus offers it to paired
// phones (src/remote/phone-release.mjs) and the desktop package picks it up.
//   node scripts/pack-phone-app.mjs [--abi arm64-v8a] [--out phone]
//   node scripts/pack-phone-app.mjs --mac <folder with Plexus-Mac-<version>.zip from GitHub> [--key <private key>]
// The Mac app is signed here, with a key that never leaves this computer.
// Build it first: flutter build apk --release --split-per-abi (see remote/app).
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const option = (name, usual) => { const at = process.argv.indexOf('--' + name); return at < 0 ? usual : process.argv[at + 1]; };
// Each file is there as a whole or not at all, the description last.
const put = async files => { for (const [name, content] of files) { await writeFile(join(out, name + '.tmp'), content); await rename(join(out, name + '.tmp'), join(out, name)); } };
const abi = option('abi', 'arm64-v8a'), out = resolve(root, option('out', 'phone')), built = join(root, 'remote/app/build/app/outputs/apk/release');
if (process.argv.includes('--mac')) {
  const [, version, code] = /^version:\s*(\S+)\+(\d+)/m.exec(await readFile(join(root, 'remote/app/pubspec.yaml'), 'utf8'));
  const data = await readFile(join(resolve(root, option('mac')), `Plexus-Mac-${version}.zip`)), key = createPrivateKey(await readFile(resolve(root, option('key', '.plexus/mac-key/update-key.pem'))));
  // The installed app only trusts the key that is written into its source.
  const own = createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  if (!(await readFile(join(root, 'remote/app/macos/Updater/main.swift'), 'utf8')).includes(`"${own}"`)) throw new Error('This key is not the one that the Mac app trusts.');
  const release = { version, code: Number(code), size: data.length, sha256: createHash('sha256').update(data).digest('hex'), signature: sign(null, data, key).toString('base64') };
  await mkdir(out, { recursive: true }); await put([['plexus-mac.zip', data], ['mac.json', JSON.stringify(release, null, 2) + '\n']]);
  console.log(`Mac app ${version} (${code}): ${(data.length / 1048576).toFixed(1)} MB in ${out}`); process.exit(0);
}
const { elements } = JSON.parse(await readFile(join(built, 'output-metadata.json'), 'utf8'));
const element = elements.find(e => e.filters.some(f => f.filterType === 'ABI' && f.value === abi)); if (!element) throw new Error(`No package for ${abi} in ${built}`);
const wanted = /^version:\s*(\S+)\+(\d+)/m.exec(await readFile(join(root, 'remote/app/pubspec.yaml'), 'utf8'));
if (element.versionName !== wanted[1] || element.versionCode % 1000 !== Number(wanted[2])) throw new Error(`The build is ${element.versionName} (${element.versionCode}), pubspec.yaml says ${wanted[1]}+${wanted[2]}: build it again.`);
const data = gzipSync(await readFile(join(built, element.outputFile)), { level: 9 });
const release = { version: element.versionName, code: element.versionCode, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
await mkdir(out, { recursive: true });
await put([['plexus.apk.gz', data], ['version.json', JSON.stringify(release, null, 2) + '\n']]);
console.log(`${release.version} (${release.code}, ${abi}): ${(release.size / 1048576).toFixed(1)} MB in ${out}`);
