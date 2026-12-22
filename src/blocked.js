// The page shown instead of a blocked one. Its address carries the original
// address after "#"; the background script brings the tab back when the
// filter is switched off.
const api = globalThis.browser ?? globalThis.chrome;
const text = (name, ...values) => api.i18n.getMessage(name, values);
const $ = (id) => document.getElementById(id);

document.documentElement.lang = api.i18n.getUILanguage();
$('title').textContent = text('blockedTitle');
$('intro').textContent = text('blockedIntro');

async function explain() {
  const url = location.hash.slice(1);
  let host = '';
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return;
  }
  document.title = text('tabTitle', host); // Chromium shows the site there, Firefox a fixed title
  const why = await api.runtime.sendMessage({ type: 'why', url, frame: window !== window.top });
  if (why?.action !== 'block') return;
  if (why.mode === 'allow') {
    $('intro').textContent = text('allowOnly');
    $('detail').textContent = why.allowed.length ? text('allowedPages') : '';
    for (const entry of why.allowed) {
      const link = document.createElement('a');
      link.href = /^https?:\/\//i.test(entry) ? entry : `https://${entry.replace(/^\*\./, '')}`;
      link.textContent = entry.replace(/^(https?:\/\/)?(\*\.)?/i, '');
      const item = document.createElement('li');
      item.append(link);
      $('allowed').append(item);
    }
    $('allowed').hidden = !why.allowed.length;
  } else {
    $('detail').textContent = text(why.category ? `category_${why.category}` : '', host) || host;
  }
  $('detail').hidden = !$('detail').textContent;
}
explain();
