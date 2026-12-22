// FIREFOX_BIN must be a Firefox unpacked for this test: the policy with the
// address of the service is written into its folder.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Builder, By } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';
import { PORT, run, startServer } from './scenario.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const binary = process.env.FIREFOX_BIN;
if (!binary) throw new Error('Set FIREFOX_BIN.');
const id = 'classroom-webfilter@wi-wissen.github.io';
await mkdir(`${dirname(binary)}/distribution`, { recursive: true });
await writeFile(`${dirname(binary)}/distribution/policies.json`, JSON.stringify({
  policies: { '3rdparty': { Extensions: { [id]: { service: `http://127.0.0.1:${PORT}/state`, lists: `http://127.0.0.1:${PORT}/lists/` } } } },
}));

process.env.MOZ_REMOTE_ALLOW_SYSTEM_ACCESS = '1';
const server = await startServer();
const options = new firefox.Options().setBinary(binary).addArguments('-headless')
  .setPreference('network.dns.forceResolve', '127.0.0.1')
  .setPreference('network.proxy.type', 0)
  .setPreference('dom.security.https_first', false)
  .setPreference('intl.accept_languages', 'de')
  .setPreference('layout.css.devPixelsPerPx', '2');
const service = process.env.GECKODRIVER ? new firefox.ServiceBuilder(process.env.GECKODRIVER) : new firefox.ServiceBuilder();
const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options).setFirefoxService(service).build();
try {
  await driver.manage().window().setRect({ width: 1280, height: 800 });
  await driver.manage().setTimeouts({ pageLoad: 5000, script: 3000 });
  await driver.execute(new (await import('selenium-webdriver/lib/command.js')).default.Command('install addon')
    .setParameter('path', `${root}dist/classroom-webfilter-firefox.xpi`).setParameter('temporary', true).setParameter('allowPrivateBrowsing', true));
  // WebDriver may not look into pages of an extension; the browser itself may.
  const inBrowser = async (action) => {
    await driver.setContext('chrome');
    try {
      return await action();
    } finally {
      await driver.setContext('content');
    }
  };
  const topWindow = 'const win = Services.wm.getMostRecentWindow("navigator:browser"); const page = win.gBrowser.selectedBrowser;';
  await run({
    go: (url) => driver.get(url).catch(() => {}), // a redirected load counts as an error
    url: () => inBrowser(() => driver.executeScript(`${topWindow} return page.currentURI.spec`)),
    text: () => inBrowser(() => driver.executeAsyncScript(`${topWindow}
      const done = arguments[0];
      const listener = ({ data }) => { page.messageManager.removeMessageListener('text', listener); done(data); };
      page.messageManager.addMessageListener('text', listener);
      page.messageManager.loadFrameScript('data:,sendAsyncMessage("text", content.document.body.innerText)', false);`)),
    frameUrl: () => inBrowser(() => driver.executeScript(`${topWindow} return page.browsingContext.children[0].currentWindowGlobal.documentURI.spec`)),
    click: (selector) => driver.findElement(By.css(selector)).click().catch(() => {}),
    back: () => inBrowser(() => driver.executeScript(`${topWindow} page.goBack()`)),
    push: (path) => driver.executeScript('history.pushState(null, "", arguments[0])', path),
    shot: (name) => inBrowser(async () => {
      await mkdir(`${root}dist/shots`, { recursive: true });
      await writeFile(`${root}dist/shots/firefox-${name}.png`, await driver.takeScreenshot(), 'base64');
    }),
    privateTab: async () => {
      await driver.setContext('chrome');
      await driver.executeScript('window.OpenBrowserWindow({private: true})');
      await driver.setContext('content');
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const handles = await driver.getAllWindowHandles();
      await driver.switchTo().window(handles.at(-1));
    },
    idle: 35000,
  });
} finally {
  await driver.quit();
  server.close();
}
