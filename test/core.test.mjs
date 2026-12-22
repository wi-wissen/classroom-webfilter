import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import '../src/core.js';

const C = globalThis.WebfilterCore;
const list = (text, redirects = []) => ({ set: C.createSet(text.split('\n')), redirects });
const policy = (doc, categories) => C.createPolicy(C.parseState({ version: 1, ...doc }), categories);
const act = (p, url, frame) => C.decide(p, url, frame).action;

test('entries: domains, addresses, comments, nonsense', () => {
  assert.deepEqual(C.parseEntry('ChatGPT.com. '), { host: 'chatgpt.com', path: '' });
  assert.deepEqual(C.parseEntry('*.x.ai # Grok'), { host: 'x.ai', path: '' });
  assert.deepEqual(C.parseEntry('https://google.com/search?udm=50'), { host: 'google.com', path: '/search' });
  assert.deepEqual(C.parseEntry('müller.de'), { host: 'xn--mller-kva.de', path: '' });
  for (const bad of ['', '# only a comment', 'com', 'a b', 'http://', '||ads.example^', null, 5]) assert.equal(C.parseEntry(bad), null, String(bad));
});

test('off lets everything pass', () => {
  const p = policy({ mode: 'off', block: ['a.de'], categories: ['x'] }, { x: list('b.de') });
  assert.equal(act(p, 'https://a.de/'), 'pass');
  assert.equal(act(p, 'https://b.de/'), 'pass');
});

test('block: subdomains, not lookalikes; exceptions win; category is named', () => {
  const p = policy({ mode: 'block', categories: ['ai', 'unknown', 'constructor'], block: ['own.de'], allow: ['ok.x.ai'] }, { ai: list('chatgpt.com\n\n# c\nx.ai\ngoogle.com/search\n') });
  assert.deepEqual(C.decide(p, 'https://www.chatgpt.com/c/1'), { action: 'block', category: 'ai' });
  assert.deepEqual(C.decide(p, 'https://own.de/'), { action: 'block', category: '' });
  assert.equal(act(p, 'https://CHATGPT.com./'), 'block');
  assert.equal(act(p, 'https://notchatgpt.com/'), 'pass');
  assert.equal(act(p, 'https://chatgpt.com.example.org/'), 'pass');
  assert.equal(act(p, 'https://ok.x.ai/'), 'pass');
  assert.equal(act(p, 'https://grok.x.ai/', true), 'block');
  assert.equal(act(p, 'https://www.google.com/search?q=a'), 'block');
  assert.equal(act(p, 'https://www.google.com/recaptcha/api2/anchor'), 'pass');
  assert.equal(act(p, 'https://www.google.com/searchable'), 'pass');
});

test('allow: only these pages, frames and other schemes stay free', () => {
  const p = policy({ mode: 'allow', allow: ['wikipedia.org', 'https://schule.de/mathe/'] });
  assert.equal(act(p, 'https://de.wikipedia.org/wiki/Fuchs'), 'pass');
  assert.equal(act(p, 'https://schule.de/mathe'), 'pass');
  assert.equal(act(p, 'https://schule.de/mathe/1'), 'pass');
  assert.equal(act(p, 'https://schule.de/'), 'block');
  assert.equal(act(p, 'https://example.org/'), 'block');
  assert.equal(act(p, 'https://player.example.org/', true), 'pass');
  for (const free of ['about:blank', 'moz-extension://x/blocked.html', 'http://localhost:8000/', 'http://127.0.0.1/', 'file:///tmp/a']) assert.equal(act(p, free), 'pass');
});

test('redirects keep path and query, and end', () => {
  const p = policy({ mode: 'block', categories: ['ai'] }, { ai: list('', [{ from: 'duckduckgo.com', to: 'noai.duckduckgo.com' }]) });
  const { url } = C.decide(p, 'https://www.duckduckgo.com/?q=a%20b&ia=web');
  assert.equal(url, 'https://noai.duckduckgo.com/?q=a%20b&ia=web');
  assert.equal(act(p, url), 'pass');
  assert.equal(act(p, 'https://links.duckduckgo.com/d.js'), 'pass');
});

test('an unusable answer is refused', () => {
  for (const doc of [null, [], {}, { version: 2, mode: 'off' }, { version: 1, mode: 'x' }]) assert.throws(() => C.parseState(doc));
  const s = C.parseState({ version: 1, mode: 'block', categories: 'x', allow: [1, 'a.de'] });
  assert.deepEqual([s.categories, s.allow], [[], ['a.de']]);
});

test('a list of 50,000 domains is fast', () => {
  const p = policy({ mode: 'block', categories: ['x'] }, { x: list(Array.from({ length: 50000 }, (_, i) => `site${i}.example`).join('\n')) });
  const start = performance.now();
  for (let i = 0; i < 10000; i++) C.decide(p, `https://a.b.site${i}.example/`);
  assert.ok(performance.now() - start < 1000);
});

test('rules for Chromium: few rules, unique ids', () => {
  const p = policy({ mode: 'block', categories: ['x'], allow: ['ok.de'] }, { x: list('one.de\ntwo.de\ngoogle.de/search\ngoogle.com/search', [{ from: 'a.de', to: 'b.de' }]) });
  const rules = C.createRules(p, 'chrome-extension://id/blocked.html');
  assert.equal(rules.length, 5);
  assert.equal(new Set(rules.map((r) => r.id)).size, 5);
  assert.deepEqual(C.createRules(C.OFF, ''), []);
});

test('the lists of the extension', () => {
  const read = (file) => readFileSync(new URL(`../src/lists/${file}`, import.meta.url), 'utf8');
  const categories = {};
  for (const [id, { redirects = [] }] of Object.entries(JSON.parse(read('categories.json')))) {
    const lines = read(`${id}.txt`).split('\n').filter((l) => l && !l.startsWith('#'));
    assert.deepEqual(lines.filter((l) => !C.parseEntry(l)), [], `unusable lines in ${id}.txt`);
    assert.equal(new Set(lines).size, lines.length, `double lines in ${id}.txt`);
    categories[id] = list(lines.join('\n'), redirects);
    for (const locale of ['de', 'en']) assert.ok(JSON.parse(readFileSync(new URL(`../src/_locales/${locale}/messages.json`, import.meta.url)))[`category_${id}`]);
  }
  const p = policy({ mode: 'block', categories: Object.keys(categories) }, categories);
  for (const url of ['https://chatgpt.com/', 'https://chat.deepseek.com/', 'https://grok.com/', 'https://gemini.google.com/app', 'https://claude.ai/', 'https://copilot.microsoft.com/', 'https://www.meta.ai/', 'https://duck.ai/', 'https://www.google.de/search?q=a', 'https://www.google.com/ai', 'https://www.bing.com/search?q=a', 'https://poki.com/de', 'https://www.spielaffe.de/', 'https://www.roblox.com/']) assert.equal(act(p, url), 'block', url);
  for (const url of ['https://schulki.de/', 'https://schulki.at/', 'https://schulki.ch/', 'https://5ki.eu/', 'https://fobizz.com/', 'https://telli.schule/', 'https://www.google.com/recaptcha/api2/anchor', 'https://accounts.google.com/', 'https://docs.google.com/', 'https://m365.cloud.microsoft/', 'https://www.microsoft.com/', 'https://github.com/', 'https://de.wikipedia.org/', 'https://www.youtube.com/', 'https://www.deepl.com/', 'https://scratch.mit.edu/', 'https://anton.app/', 'https://kahoot.it/', 'https://lichess.org/', 'https://www.geogebra.org/', 'https://www.schulministerium.nrw/', 'https://www.schulmanager-online.de/']) assert.equal(act(p, url), 'pass', url);
  assert.equal(act(p, 'https://duckduckgo.com/?q=a'), 'redirect');
});

test('only a sound list from the website replaces the built-in one', () => {
  const own = '# list\none.example\ntwo.example/path\nthree.example\nfour.example\n';
  assert.ok(C.isUsableList(own + 'five.example\r\n', own));
  assert.ok(C.isUsableList('one.example\ntwo.example', own));
  assert.ok(!C.isUsableList('one.example', own), 'too short');
  assert.ok(!C.isUsableList('', own));
  assert.ok(!C.isUsableList('<!doctype html>\n<p>Error', own));
  assert.ok(!C.isUsableList(own + 'com', own), 'a whole top-level domain');
  for (const id of ['ai', 'games']) {
    const text = readFileSync(new URL(`../src/lists/${id}.txt`, import.meta.url), 'utf8');
    assert.ok(C.isUsableList(text, text), id);
  }
});
