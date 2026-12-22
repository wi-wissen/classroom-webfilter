// What the extension must do, the same in every browser. A local server plays
// both the filter service and every website (the browser resolves all names to
// 127.0.0.1), so nothing here needs the internet. The names are ones no browser
// forces to https.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

export const PORT = Number(process.env.PORT || 8766);
let state = { version: 1, revision: 'start', mode: 'block', categories: ['ai'] };
const aiList = readFileSync(new URL('../../src/lists/ai.txt', import.meta.url), 'utf8');
let applied = '';
let down = false;

export function startServer() {
  const server = createServer((request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (url.hostname === '127.0.0.1') {
      if (down) return request.socket.destroy();
      if (url.pathname === '/state') {
        applied = url.searchParams.get('applied');
        return response.end(JSON.stringify(state));
      }
      // A newer list, and one that is broken: there the built-in one must stay.
      if (url.pathname === '/lists/ai.txt') return response.end(`${aiList}\nfresh.example\n`);
      if (url.pathname === '/lists/games.txt') return response.end('<!doctype html><p>Error');
      return response.writeHead(404).end();
    }
    let post = '';
    request.on('data', (chunk) => { post += chunk; });
    request.on('end', () => {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      const frame = url.searchParams.get('frame');
      response.end(`<title>${url.hostname}</title><h1>site ${url.hostname}</h1><p id=post>${post}</p>
        <form method=post action="http://duckduckgo.com:${PORT}/"><input name=q value=fuchs><button id=go>go</button></form>
        ${frame ? `<iframe src="http://${frame}:${PORT}/"></iframe>` : ''}`);
    });
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

const site = (host, path = '/') => `http://${host}:${PORT}${path}`;

async function until(what, check, ms = 8000) {
  const end = Date.now() + ms;
  let last;
  do {
    try {
      last = await check();
      if (last) return;
    } catch (error) {
      last = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < end);
  assert.fail(`${what} (last: ${last})`);
}

let revision = 0;
async function set(next) {
  state = { version: 1, revision: `r${++revision}`, ...next };
  await until(`state r${revision} applied`, () => applied === state.revision);
}

// b: go(url), url(), text(), click(selector), back(), frameUrl(), push(path), shot(name), privateTab()
export async function run(b) {
  const step = async (name, action) => {
    const start = Date.now();
    await action();
    console.log(`ok  ${name} (${Date.now() - start} ms)`);
  };
  const blocked = (word) => until(`blocked, with "${word}"`, async () => /blocked\.html/.test(await b.url()) && (await b.text()).includes(word));
  const open = (host) => until(`${host} open`, async () => (await b.text()).includes(`site ${host}`));

  await step('blocked by the first state', async () => {
    await until('state applied', () => applied === 'start');
    await b.go(site('www.talkai.info', '/c/1?x=1#y'));
    await blocked('KI');
    await b.shot('blocked');
  });
  await step('a newer list from the website', async () => {
    await b.go(site('fresh.example')); await blocked('KI');
  });
  await step('other pages, and other paths of a listed site, stay open', async () => {
    await b.go(site('example.org')); await open('example.org');
    await b.go(site('www.google.com', '/recaptcha/api2')); await open('www.google.com');
    await b.go(site('www.google.com', '/search?q=x')); await blocked('KI');
  });
  await step('DuckDuckGo without AI, search sent by POST', async () => {
    await b.go(site('example.org')); await open('example.org');
    await b.click('#go'); await open('noai.duckduckgo.com');
    assert.match(await b.text(), /q=fuchs/);
  });
  await step('a blocked page inside an open one', async () => {
    await b.go(site('example.org', '/?frame=talkai.info')); await open('example.org');
    await until('frame blocked', async () => /blocked\.html#.*talkai/.test(await b.frameUrl()));
  });
  await step('an address changed by the page itself', async () => {
    await b.go(site('www.google.com', '/')); await open('www.google.com');
    await b.push('/search?q=x'); await blocked('KI');
  });
  await step('off: the blocked page comes back by itself', async () => {
    await b.go(site('talkai.info', '/c/2')); await blocked('KI');
    await set({ mode: 'off' }); await open('talkai.info');
    assert.equal(new URL(await b.url()).pathname, '/c/2');
    await b.go(site('duckduckgo.com')); await open('duckduckgo.com');
  });
  await step('games and an own page added: an open page is blocked', async () => {
    await b.go(site('spielaffe.de')); await open('spielaffe.de');
    await set({ mode: 'block', categories: ['ai', 'games'], block: ['own.example'] }); await blocked('Spiele');
    await b.go(site('own.example')); await blocked('own.example');
  });
  await step('back to a page that was open before', async () => {
    await set({ mode: 'off' });
    await b.go(site('talkai.info')); await open('talkai.info');
    await b.go(site('example.org')); await open('example.org');
    await set({ mode: 'block', categories: ['ai'] });
    await b.back(); await blocked('KI');
  });
  await step('only certain pages', async () => {
    await set({ mode: 'allow', allow: ['wikipedia.org', 'klexikon.example', 'schule.example/mathe'] });
    await b.go(site('de.klexikon.example', '/?frame=cdn.example')); await open('de.klexikon.example');
    await until('frame open', async () => (await b.frameUrl()).includes('//cdn.example'));
    await b.go(site('schule.example', '/mathe/1')); await open('schule.example');
    await b.go(site('schule.example', '/')); await blocked('wikipedia.org');
    await b.go(site('example.org')); await blocked('wikipedia.org');
    await b.shot('allow');
  });
  await step('service gone: the last state stays', async () => {
    down = true;
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await b.go(site('example.com')); await blocked('wikipedia.org');
    down = false;
  });
  if (b.privateTab) {
    await step('private window', async () => {
      await b.privateTab();
      await b.go(site('example.org')); await blocked('wikipedia.org');
    });
  }
  if (b.idle) {
    await step(`still working after ${b.idle / 1000} s without use`, async () => {
      await new Promise((resolve) => setTimeout(resolve, b.idle));
      await set({ mode: 'block', categories: ['ai'] });
      await b.go(site('talkai.info')); await blocked('KI');
    });
  }
}
