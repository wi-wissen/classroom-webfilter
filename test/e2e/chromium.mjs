// Needs Playwright with its Chromium. The policy with the address of the
// service goes to CHROMIUM_POLICIES (needs root on Linux).
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORT, run, startServer } from './scenario.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('../../', import.meta.url));
const folder = `${root}dist/chrome`;
// The id of an unpacked extension comes from its path.
const id = [...createHash('sha256').update(folder).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const policies = (process.env.CHROMIUM_POLICIES || '/etc/chromium/policies/managed:/etc/opt/chrome_for_testing/policies/managed').split(':');
for (const path of policies) {
  await mkdir(path, { recursive: true });
  await writeFile(`${path}/webfilter-test.json`, JSON.stringify({ '3rdparty': { extensions: { [id]: { service: `http://127.0.0.1:${PORT}/state`, lists: `http://127.0.0.1:${PORT}/lists/` } } } }));
}

const server = await startServer();
const profile = await mkdtemp(join(tmpdir(), 'webfilter-'));
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, locale: 'de-DE', viewport: { width: 1280, height: 714 }, deviceScaleFactor: 2,
  args: [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`, '--host-resolver-rules=MAP * 127.0.0.1', '--no-proxy-server', '--lang=de', '--disable-features=HttpsUpgrades'],
});
try {
  const page = await context.newPage();
  const shots = `${root}dist/shots`;
  await run({
    go: (url) => page.goto(url, { timeout: 5000 }).catch(() => {}),
    url: async () => page.url(),
    text: () => page.innerText('body', { timeout: 1000 }),
    click: (selector) => page.click(selector),
    back: () => page.goBack({ timeout: 3000 }).catch(() => {}),
    push: (path) => page.evaluate((p) => history.pushState(null, '', p), path),
    frameUrl: () => page.frames()[1].url(),
    shot: async (name) => {
      await page.screenshot({ path: `${shots}/chromium-${name}.png` });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.screenshot({ path: `${shots}/chromium-${name}-dark.png` });
      await page.emulateMedia({ colorScheme: null });
    },
    idle: 35000,
  });
} finally {
  await context.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
  for (const path of policies) await rm(`${path}/webfilter-test.json`, { force: true });
}
