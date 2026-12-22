// Prepares the website: site/, the current lists for installed extensions,
// and the newest release, so that Firefox can install it with one click.
// Usage: GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo node scripts/site.mjs _site
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';

const out = process.argv[2] || '_site';
const repo = process.env.GITHUB_REPOSITORY || 'wi-wissen/classroom-webfilter';
const XPI = 'classroom-webfilter-firefox.xpi';

await mkdir(`${out}/lists`, { recursive: true });
await cp('site', out, { recursive: true });
for (const id of Object.keys(JSON.parse(await readFile('src/lists/categories.json', 'utf8')))) {
  await cp(`src/lists/${id}.txt`, `${out}/lists/${id}.txt`);
}

const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'classroom-webfilter-site' };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
const answer = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers });
if (!answer.ok && answer.status !== 404) throw new Error(`GitHub API ${answer.status}`);
const release = answer.ok ? await answer.json() : null;
const asset = release?.assets.find(({ name }) => name === XPI);
if (asset) {
  const file = await fetch(asset.browser_download_url);
  if (!file.ok) throw new Error(`Download of ${XPI} failed: ${file.status}`);
  await writeFile(`${out}/${XPI}`, Buffer.from(await file.arrayBuffer()));
}
await writeFile(`${out}/latest.json`, JSON.stringify(asset ? { version: release.tag_name.slice(1) } : {}) + '\n');
console.log(asset ? `Site with ${release.tag_name}` : 'Site without a release');
