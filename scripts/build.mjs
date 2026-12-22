// Builds dist/firefox and dist/chrome from src/ and zips them. For Chromium,
// chrome/ replaces what makes the blocked page look like Firefox's.
// Usage: VERSION=1.2.0 node scripts/build.mjs
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const version = process.env.VERSION || '0.0.0';
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`Invalid version "${version}". Use three numbers like 1.2.0.`);
  process.exit(1);
}
const SKIP = {
  firefox: ['managed-schema.json', 'icons/icon-48.png', 'icons/icon-128.png'],
  chrome: ['icons/icon.svg'],
};

const readJson = async (path) => JSON.parse(await readFile(root + path, 'utf8'));
const base = await readJson('manifest/base.json');
await rm(root + 'dist', { recursive: true, force: true });
for (const target of ['firefox', 'chrome']) {
  const out = `${root}dist/${target}/`;
  const skip = new Set(SKIP[target].map((file) => `${root}src/${file}`));
  await mkdir(out, { recursive: true });
  await cp(root + 'src/', out, { recursive: true, filter: (file) => !skip.has(file) });
  if (target === 'chrome') {
    await cp(root + 'chrome/blocked.css', out + 'blocked.css');
    await cp(root + 'chrome/icons/', out + 'icons/', { recursive: true });
    for (const [language, texts] of Object.entries(await readJson('chrome/messages.json'))) {
      const file = `_locales/${language}/messages.json`;
      const messages = await readJson('src/' + file);
      for (const [name, message] of Object.entries(texts)) messages[name] = { message };
      await writeFile(out + file, JSON.stringify(messages, null, 2) + '\n');
    }
  }
  const manifest = { ...base, ...await readJson(`manifest/${target}.json`), version };
  await writeFile(out + 'manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  const zip = `${root}dist/classroom-webfilter-${target}.${target === 'firefox' ? 'xpi' : 'zip'}`;
  execFileSync('zip', ['-qrX', zip, '.'], { cwd: out });
  console.log(zip, version);
}
