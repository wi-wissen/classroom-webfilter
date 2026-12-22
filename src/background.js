// Asks the filter service on this device for its state and applies it.
// Firefox: a persistent background page that answers every navigation itself
// (webRequest). Chromium: a service worker that hands the browser rules
// (declarativeNetRequest). What is allowed is decided in core.js for both.
/* global WebfilterCore */
if (typeof importScripts === 'function') importScripts('core.js');

const api = globalThis.browser ?? globalThis.chrome;
const Core = globalThis.WebfilterCore;
const CHROMIUM = typeof importScripts === 'function';

const POLL_MS = 2000;
const TIMEOUT_MS = 1500;
const LISTS = 'https://classroom-webfilter.wi7.net/lists/';
const LISTS_MS = 6 * 60 * 60 * 1000;
const LISTS_RETRY_MS = 10 * 60 * 1000;
const BLOCKED_PAGE = api.runtime.getURL('blocked.html');

let policy = Core.OFF;
let applied = null; // the text of the answer in force
let service = null; // address of the filter service, null: not set up
let categories = null; // the lists in force
let texts = null; // their text by category
let freshTexts = null; // lists from the website, not yet in force
let nextLists = 0; // when to ask the website again
let running = null;

// ---------- the filter service ----------

// Set by the administrator (policy "3rdparty" in Firefox, managed policy in
// Chromium): {"service": "http://127.0.0.1:<port>/<path>"}. Without it the
// extension does nothing.
async function findService() {
  try {
    const { service: address } = await api.storage.managed.get('service');
    const url = new URL(address);
    if (url.protocol === 'https:' || (url.protocol === 'http:' && Core.isLoopback(url))) return url.href;
    console.error('Webfilter: the service must be on this device or use https.');
  } catch {
    // Not managed, or no address.
  }
  return null;
}

// ---------- the lists ----------

const readOwn = async (file) => (await fetch(api.runtime.getURL(`lists/${file}`))).text();

// The lists come with the extension; the last ones from the website, kept in
// the profile, replace them.
async function loadCategories() {
  const known = JSON.parse(await readOwn('categories.json'));
  if (!texts) {
    const { lists } = await api.storage.local.get('lists').catch(() => ({}));
    const kept = lists?.version === api.runtime.getManifest().version ? lists : null;
    texts = Object.fromEntries(await Promise.all(Object.keys(known).map(async (id) => [id, kept?.texts[id] ?? await readOwn(`${id}.txt`)])));
    nextLists = Math.min(kept?.next ?? 0, Date.now() + LISTS_MS); // the clock may have been wrong
  }
  return Object.fromEntries(Object.entries(known).map(([id, { redirects = [] }]) =>
    [id, { redirects, set: Core.createSet(texts[id].split('\n')) }]));
}

// Fetches the current lists from the website. A list that is missing or looks
// wrong is left out, then the last good one stays.
async function fetchLists() {
  nextLists = Date.now() + LISTS_RETRY_MS;
  const { lists: address = LISTS } = await api.storage.managed.get('lists').catch(() => ({}));
  if (!address) return; // switched off by the administrator
  const base = new URL(address.endsWith('/') ? address : `${address}/`);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && Core.isLoopback(base))) return;
  let complete = true;
  const found = { ...texts };
  await Promise.all(Object.keys(texts).map(async (id) => {
    try {
      const answer = await fetch(new URL(`${id}.txt`, base), { cache: 'no-cache', credentials: 'omit', signal: AbortSignal.timeout(20000) });
      const text = answer.ok ? await answer.text() : '';
      if (!Core.isUsableList(text, await readOwn(`${id}.txt`))) throw new Error('not usable');
      found[id] = text;
    } catch (error) {
      complete = false;
      console.debug(`Webfilter: list ${id}:`, error);
    }
  }));
  if (complete) nextLists = Date.now() + LISTS_MS;
  if (Object.keys(found).some((id) => found[id] !== texts[id])) freshTexts = found;
  await api.storage.local.set({ lists: { version: api.runtime.getManifest().version, next: nextLists, texts: found } });
}

async function update() {
  service ??= await findService();
  if (!service) return;
  if (freshTexts) {
    texts = freshTexts;
    freshTexts = categories = applied = null;
  }
  categories ??= await loadCategories();
  if (Date.now() >= nextLists) fetchLists().catch((error) => console.debug('Webfilter:', error));
  // Tells the service what is in force and which categories there are.
  const address = new URL(service);
  address.searchParams.set('applied', policy.revision);
  address.searchParams.set('categories', Object.keys(categories).join(','));
  const answer = await fetch(address, { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!answer.ok) throw new Error(`the service answers ${answer.status}`);
  const text = await answer.text();
  if (text === applied) return;
  const wanted = Core.createPolicy(Core.parseState(JSON.parse(text)), categories);
  if (CHROMIUM) await setRules(wanted);
  policy = wanted;
  applied = text;
  await checkTabs();
}

// One update at a time. If the service does not answer, the last state stays.
function poll() {
  running ??= update()
    .catch((error) => console.debug('Webfilter:', error))
    .finally(() => { running = null; });
  return running;
}

// ---------- pages that are already open ----------

const originalOf = (address) => (address?.startsWith(BLOCKED_PAGE + '#') ? address.slice(BLOCKED_PAGE.length + 1) : null);

async function checkTab(tabId, address) {
  const original = originalOf(address);
  const result = Core.decide(policy, original ?? address);
  let target = null;
  if (result.action === 'redirect') target = result.url;
  else if (result.action === 'block' && original === null) target = `${BLOCKED_PAGE}#${address}`;
  else if (result.action === 'pass' && original !== null && /^https?:/.test(original)) target = original;
  if (!target) return;
  try {
    await api.tabs.update(tabId, CHROMIUM ? { url: target } : { url: target, loadReplace: true });
  } catch {
    // The tab was closed in the meantime.
  }
}

async function checkTabs() {
  const tabs = await api.tabs.query({});
  await Promise.all(tabs.map((tab) => checkTab(tab.id, tab.url)));
}

// Pages that appear without a request: from the back/forward cache, or an
// app that changes its address itself.
for (const event of ['onCommitted', 'onHistoryStateUpdated', 'onReferenceFragmentUpdated']) {
  api.webNavigation[event].addListener(({ tabId, frameId, url }) => {
    if (frameId === 0 && originalOf(url) === null) ready.then(() => checkTab(tabId, url));
  });
}

// ---------- navigation ----------

if (!CHROMIUM) {
  api.webRequest.onBeforeRequest.addListener(async ({ url, type }) => {
    await ready; // the first page after the start waits for the first answer
    const result = Core.decide(policy, url, type === 'sub_frame');
    if (result.action === 'redirect') return { redirectUrl: result.url };
    if (result.action === 'block') return { redirectUrl: `${BLOCKED_PAGE}#${url}` };
    return {};
  }, { urls: ['http://*/*', 'https://*/*'], types: ['main_frame', 'sub_frame'] }, ['blocking']);
}

async function setRules(wanted) {
  const old = await api.declarativeNetRequest.getSessionRules();
  await api.declarativeNetRequest.updateSessionRules({
    removeRuleIds: old.map((rule) => rule.id),
    addRules: Core.createRules(wanted, BLOCKED_PAGE),
  });
}

// ---------- the blocked page ----------

api.runtime.onMessage.addListener((message, sender, answer) => {
  if (message?.type !== 'why') return false;
  ready.then(() => answer({
    ...Core.decide(policy, message.url, message.frame === true),
    mode: policy.mode,
    allowed: policy.mode === 'allow' ? policy.allowEntries.slice(0, 50) : [],
  }));
  return true;
});

// ---------- start ----------

const ready = poll();
setInterval(() => {
  // Calling an API keeps Chromium's service worker alive.
  if (CHROMIUM) api.runtime.getPlatformInfo();
  poll();
}, POLL_MS);
if (CHROMIUM) {
  // Wakes the service worker should the browser end it all the same.
  api.alarms.create('poll', { periodInMinutes: 0.5 });
  api.alarms.onAlarm.addListener(poll);
  api.runtime.onStartup.addListener(poll);
}
