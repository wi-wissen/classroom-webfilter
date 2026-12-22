// The rules of the filter: pure functions, no browser API. Used by the
// background script of both browsers and by the unit tests.
(function (root) {
  'use strict';

  const MODES = ['off', 'block', 'allow'];

  // "Example.org.", "*.example.org", "https://www.example.org/a?b" -> {host, path}.
  // An entry covers the host, all its subdomains and, with a path, only
  // addresses at or below that path. Returns null for anything unusable.
  function parseEntry(text) {
    if (typeof text !== 'string') return null;
    let entry = text.replace(/(^|\s)#.*$/, '').trim();
    if (!entry || /\s/.test(entry)) return null;
    entry = entry.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^\*\./, '');
    let url;
    try {
      url = new URL('http://' + entry);
    } catch {
      return null;
    }
    const host = normalHost(url.hostname);
    if (!host || !/^[a-z0-9._[\]:-]+$/.test(host)) return null;
    // A bare top-level domain would cover far too much.
    if (!host.includes('.') && !host.includes(':') && host !== 'localhost') return null;
    return { host, path: url.pathname.replace(/\/+$/, '') };
  }

  function normalHost(host) {
    return host.toLowerCase().replace(/\.$/, '');
  }

  // A set of entries: host -> true (everything) or a list of paths.
  function createSet(entries) {
    const hosts = new Map();
    for (const text of entries) {
      const entry = parseEntry(text);
      if (!entry) continue;
      const known = hosts.get(entry.host);
      if (!entry.path) hosts.set(entry.host, true);
      else if (known === undefined) hosts.set(entry.host, [entry.path]);
      else if (known !== true && !known.includes(entry.path)) known.push(entry.path);
    }
    return hosts;
  }

  function coversPath(prefix, path) {
    return path === prefix || path.startsWith(prefix + '/');
  }

  // Looks up the host and every parent domain, so the size of a list does
  // not matter.
  function setCovers(hosts, url) {
    if (!hosts.size) return false;
    let host = normalHost(url.hostname);
    const literal = host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host);
    for (;;) {
      const value = hosts.get(host);
      if (value === true) return true;
      if (value && value.some((prefix) => coversPath(prefix, url.pathname))) return true;
      const dot = literal ? -1 : host.indexOf('.');
      if (dot < 0) return false;
      host = host.slice(dot + 1);
    }
  }

  function parseList(text) {
    return String(text).split(/\r?\n/).filter((line) => parseEntry(line));
  }

  // Whether a list from the website may replace the one of the extension: only
  // websites in it, no whole top-level domain, and not suddenly much shorter.
  function isUsableList(text, builtIn) {
    const lines = String(text).split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
    return lines.every((line) => parseEntry(line) && /^[^/]*[^/.]\.[^/.]/.test(line)) && lines.length * 2 >= parseList(builtIn).length;
  }

  function strings(value) {
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
  }

  // Checks the answer of the filter service. Throws if it is not usable.
  function parseState(doc) {
    if (!doc || typeof doc !== 'object' || doc.version !== 1) throw new Error('unknown version');
    if (!MODES.includes(doc.mode)) throw new Error('unknown mode');
    return {
      mode: doc.mode,
      revision: typeof doc.revision === 'string' ? doc.revision.slice(0, 200) : '',
      categories: [...new Set(strings(doc.categories))],
      block: strings(doc.block),
      allow: strings(doc.allow),
    };
  }

  // state: the result of parseState; categories: the lists of the extension,
  // id -> {set, redirects}. A category it does not know (yet) has no effect.
  function createPolicy(state, categories = {}) {
    const block = [{ category: '', set: createSet(state.block) }];
    const redirects = [];
    for (const id of state.mode === 'block' ? state.categories : []) {
      if (!Object.hasOwn(categories, id)) continue;
      block.push({ category: id, set: categories[id].set });
      redirects.push(...categories[id].redirects);
    }
    return {
      mode: state.mode,
      revision: state.revision,
      allow: createSet(state.allow),
      allowEntries: state.allow.filter((e) => parseEntry(e)),
      block: state.mode === 'block' ? block : [],
      redirects,
    };
  }

  const OFF = createPolicy({ mode: 'off', revision: '', categories: [], block: [], allow: [] });

  function isLoopback(url) {
    const host = normalHost(url.hostname);
    return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d+){3}$/.test(host);
  }

  // What happens to an address: {action: 'pass'}, {action: 'redirect', url}
  // or {action: 'block', category}. frame: an embedded page, checked against the
  // block lists only (an allowed page may embed what it needs).
  function decide(policy, address, frame = false) {
    const pass = { action: 'pass' };
    if (policy.mode === 'off') return pass;
    let url;
    try {
      url = new URL(address);
    } catch {
      return pass;
    }
    if (!/^https?:$/.test(url.protocol) || isLoopback(url)) return pass;
    if (frame && policy.mode === 'allow') return pass;
    if (setCovers(policy.allow, url)) return pass;
    if (policy.mode === 'allow') return { action: 'block', category: '' };
    const host = normalHost(url.hostname);
    const redirect = policy.redirects.find((r) => host === r.from || host === 'www.' + r.from);
    if (redirect) {
      url.hostname = redirect.to;
      return { action: 'redirect', url: url.href };
    }
    const hit = policy.block.find((l) => setCovers(l.set, url));
    return hit ? { action: 'block', category: hit.category } : pass;
  }

  // ---------- the same rules for Chromium's declarativeNetRequest ----------

  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const ANY = '^https?://.*';

  // One condition for all whole hosts, one for each path (Chromium allows
  // 1000 regular expressions, but any number of domains in one rule).
  function conditions(hosts) {
    const whole = [];
    const byPath = new Map();
    for (const [host, value] of hosts) {
      if (value === true) whole.push(host);
      else for (const path of value) byPath.set(path, [...(byPath.get(path) || []), host]);
    }
    const out = whole.length ? [{ regexFilter: ANY, requestDomains: whole }] : [];
    for (const [path, domains] of byPath) {
      out.push({ regexFilter: `^https?://[^/?#]+${escape(path)}(?:[/?#].*)?$`, requestDomains: domains, isUrlFilterCaseSensitive: true });
    }
    return out;
  }

  function createRules(policy, blockedPage) {
    if (policy.mode === 'off') return [];
    const rules = [];
    const add = (priority, action, condition, resourceTypes) =>
      rules.push({ id: rules.length + 1, priority, action, condition: { ...condition, resourceTypes } });
    const pages = policy.mode === 'allow' ? ['main_frame'] : ['main_frame', 'sub_frame'];
    const block = { type: 'redirect', redirect: { regexSubstitution: `${blockedPage}#\\0` } };

    add(3, { type: 'allow' }, { requestDomains: ['localhost', '127.0.0.1', '[::1]'] }, pages);
    for (const { from, to } of policy.redirects) {
      add(2, { type: 'redirect', redirect: { transform: { host: to } } },
        { regexFilter: `^https?://(?:www\\.)?${escape(from)}(?::\\d+)?(?:[/?#].*)?$` }, pages);
    }
    for (const condition of conditions(policy.allow)) add(3, { type: 'allow' }, condition, pages);
    if (policy.mode === 'allow') add(1, block, { regexFilter: ANY }, pages);
    else for (const { set } of policy.block) for (const condition of conditions(set)) add(1, block, condition, pages);
    return rules;
  }

  root.WebfilterCore = { parseEntry, parseList, isUsableList, parseState, createSet, createPolicy, createRules, decide, isLoopback, OFF };
})(globalThis);
