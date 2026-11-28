/**
 * One-click web clipper (Obsidian-model step 2).
 *
 * The server side already exists: POST /api/library/clip authenticates with
 * an Agent API key (Settings → API Keys) and saves the page through the same
 * handler as the in-app save-from-URL flow, so a clipped page lands in the
 * Inbox exactly like a manual save. This module only builds the bookmarklet
 * that calls it, so the snippet in docs/vault/clipper.md is generated from
 * one source instead of hand-copied.
 *
 * A bookmarklet runs on a page the user is reading, so it cannot use the
 * MindFerry session cookie (cross-origin). It sends the key as a Bearer
 * header instead; the backend answers `Access-Control-Allow-Origin: *`
 * (app.use(cors())), so the preflight passes from any page. The key is a
 * bearer credential sitting in the bookmark: the setup guide tells the user
 * to create one key named "Clipper" and revoke it if the bookmark leaks.
 */

export const CLIPPER_DEFAULT_ORIGIN = 'https://mindferry.boetha.com';

/** Placeholder the user replaces with their own API key when installing. */
export const CLIPPER_API_KEY_PLACEHOLDER = 'PASTE_YOUR_API_KEY_HERE';

/**
 * The bookmarklet, readable, with sentinels the builder substitutes. The tab
 * is opened synchronously in the click handler (so popup blockers allow it),
 * then pointed at the saved document on success, or closed on failure.
 */
export const CLIPPER_SOURCE = `(function () {
  var origin = '{{origin}}';
  var apiKey = '{{apiKey}}';
  if (!apiKey || apiKey === '${CLIPPER_API_KEY_PLACEHOLDER}') {
    alert('MindFerry clipper: paste your API key into the bookmark first (Settings → API Keys).');
    return;
  }
  var tab = window.open('about:blank', '_blank');
  fetch(origin + '/api/library/clip', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
    body: JSON.stringify({ url: location.href }),
  })
    .then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok) {
          throw new Error((body && body.error && body.error.message) || 'HTTP ' + res.status);
        }
        return body;
      });
    })
    .then(function (body) {
      if (tab) {
        tab.location.href = origin + '/library/' + body.document.id;
      }
    })
    .catch(function (err) {
      if (tab) {
        tab.close();
      }
      alert('MindFerry clip failed: ' + err.message + '\\n' + location.href);
    });
})();`;

function assertHttpOrigin(origin: string): void {
  if (typeof origin !== 'string' || !/^https?:\/\/[^/]+$/.test(origin)) {
    throw new Error('clipper origin must be an http(s) URL without a trailing path');
  }
}

/**
 * Build the `javascript:` URL for the bookmark. The origin defaults to the
 * live site; pass another origin only for a different deployment.
 */
export function buildClipperBookmarklet({
  origin = CLIPPER_DEFAULT_ORIGIN,
  apiKey,
}: {
  origin?: string;
  apiKey: string;
}): string {
  assertHttpOrigin(origin);
  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    throw new Error('clipper needs an API key');
  }
  const source = CLIPPER_SOURCE.replace('{{origin}}', origin).replace('{{apiKey}}', apiKey.trim());
  return 'javascript:' + encodeURIComponent(source);
}
