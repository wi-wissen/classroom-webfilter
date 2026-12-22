# Classroom Webfilter

A web filter for Firefox and Chromium that a service on the same device switches on and off while the browser is running. Made for school computers: the teacher blocks AI or games for a lesson, or allows only certain websites. No cloud, no account, no button in the browser.

![The blocked page in Firefox](site/assets/firefox.png)

## What it does

- **Block:** categories that come with the extension (`ai`, `games`) and single websites.
- **Allow:** only the listed websites can be opened. Only the address of the page counts; images, fonts, scripts and embedded pages of an allowed page load normally.
- **At once:** a change applies within about two seconds, also to pages that are already open. When the filter is switched off, blocked pages come back by themselves.
- **AI in search:** with the category `ai`, DuckDuckGo is sent to [its version without AI](https://duckduckgo.com/duckduckgo-help-pages/ai-features/about-noaiduckduckgocom), and search engines with AI answers (Google, Bing, …) are blocked. Google's other services and captchas keep working.
- **Looks like part of the browser:** the blocked page follows the browser's own, in Firefox and in Chromium, in light and dark, German and English.

It is not a security boundary: a VPN or another browser goes around it. The device has to take care of that.

## Set-up

Without the address of a filter service the extension does nothing. The administrator sets it by policy. It must be `http://` on this device (`127.0.0.1`, `localhost`) or `https://`. Use a port that ordinary users cannot open themselves (below 1024 on Linux), or another program could pose as the service.

Firefox, `policies.json`:

```json
{
  "policies": {
    "ExtensionSettings": {
      "classroom-webfilter@wi-wissen.github.io": {
        "installation_mode": "force_installed",
        "install_url": "https://github.com/wi-wissen/classroom-webfilter/releases/latest/download/classroom-webfilter-firefox.xpi",
        "private_browsing": true
      }
    },
    "3rdparty": {
      "Extensions": {
        "classroom-webfilter@wi-wissen.github.io": { "service": "http://127.0.0.1:910/state" }
      }
    }
  }
}
```

Chromium, managed policy (the id is shown on `chrome://extensions`):

```json
{ "3rdparty": { "extensions": { "<extension id>": { "service": "http://127.0.0.1:910/state" } } } }
```

For Chromium there is only the unpacked extension so far (`classroom-webfilter-chrome.zip`, **Load unpacked**), no package that a policy can install. Switch private windows off there by policy.

## The filter service

The extension asks for the address every two seconds and expects JSON:

```json
{
  "version": 1,
  "revision": "42",
  "mode": "block",
  "categories": ["ai", "games"],
  "block": ["example.net"],
  "allow": ["example.org", "example.com/maths"]
}
```

| Field | Meaning |
| --- | --- |
| `version` | Always `1`. |
| `mode` | `off`, `block` or `allow`. |
| `categories` | With `block`: the lists of the extension that apply. Unknown ones are ignored. |
| `block` | With `block`: further websites. |
| `allow` | With `block`: exceptions, they win over everything. With `allow`: the only websites that can be opened. |
| `revision` | Any text. It comes back in the next request. |

A website is a domain with all its subdomains, or a domain with a path and everything below it. Each request carries `?applied=<revision>&categories=ai,games`: the revision in force and the categories this version of the extension knows.

If the service does not answer, the last state stays in force. If it has never answered since the browser started, nothing is blocked. Pages on the device itself (`localhost`) are never blocked.

To try it: `npm run example` serves [`example/state.json`](example/state.json) on `http://127.0.0.1:8765/state.json`.

## The lists

They are in [`src/lists`](src/lists). The extension brings them along and fetches the current ones from https://classroom-webfilter.wi7.net at the start and every six hours, so a new entry needs no new version. A list that is broken, much shorter than before or out of reach is not used; then the last good one stays.

A school can offer its own lists: the policy `lists`, next to `service`, is the `https://` folder with `ai.txt` and `games.txt`. An empty text switches the fetching off.

The lists are meant to hold the large, common sites, not every one. Missing or wrong entries: open an issue or a pull request. A new category needs a new version: a list, an entry in `categories.json` and its sentence in `src/_locales`.

Sources: [nullgen-inc/ai-blocklist](https://github.com/nullgen-inc/ai-blocklist) and [CasCas2/school-gaming-dns-blocklist](https://github.com/CasCas2/school-gaming-dns-blocklist), both CC0-1.0, selected and extended.

## Privacy

The extension checks addresses on the device. It contacts the configured service and tells it only the revision and its categories, and it fetches the lists from classroom-webfilter.wi7.net (GitHub Pages, which sees the IP address as with any website). Nobody is told which pages were opened.

## Development

```bash
npm ci
npm test               # the rules and the lists
npm run build          # dist/firefox, dist/chrome and their packages
npm run lint           # Mozilla's add-on linter
```

`npm run test:firefox` and `npm run test:chromium` run the same scenario in a real browser, see the comments in `test/e2e` and `.github/workflows/ci.yml`.

`src/core.js` decides what is allowed. Firefox asks it on every navigation (`webRequest`); Chromium gets the same rules as `declarativeNetRequest` rules. `chrome/` holds the look and the wording of the blocked page in Chromium.

## Maintainers

**Lists and website:** a change of `src/lists` or `site` on `main` is tested and published by the workflow *Pages* (repository settings → Pages → Source: *GitHub Actions*). Devices have it within about six hours, or after the next start of the browser if the profile is new.

**Release:** run the workflow *Release* with a version number. It tests, has Mozilla sign the Firefox extension (*unlisted*, not shown on addons.mozilla.org) and publishes it; installed copies update themselves. It needs the repository secrets `AMO_JWT_ISSUER` and `AMO_JWT_SECRET` from https://addons.mozilla.org/developers/addon/api/key/.

The add-on id `classroom-webfilter@wi-wissen.github.io` must never change, and the repository must be public, otherwise installed copies get no updates.

## License

[MIT](LICENSE). Firefox is a trademark of the Mozilla Foundation; this project is not connected with Mozilla.
