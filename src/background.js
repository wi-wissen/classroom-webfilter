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
const BLOCKED_PAGE = api.runtime.getURL('blocked.html');

let policy = Core.OFF;
let applied = null; // the text of the answer in force
let service = null; // address of the filter service, null: not set up
let categories = null; // the lists of this extension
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

// The lists come with the extension and are updated with it.
async function loadCategories() {
  const read = async (file) => (await fetch(api.runtime.getURL(`lists/${file}`))).text();
  const known = Object.entries(JSON.parse(await read('categories.json')));
  return Object.fromEntries(await Promise.all(known.map(async ([id, { redirects = [] }]) =>
    [id, { redirects, set: Core.createSet((await read(`${id}.txt`)).split('\n')) }])));
}

async function update() {
  service ??= await findService();
  if (!service) return;
  categories ??= await loadCategories();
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
