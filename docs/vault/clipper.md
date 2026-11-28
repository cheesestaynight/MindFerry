# MindFerry Clipper — save a web page in one click

Step 2 of the Obsidian-model plan (28/11/2026). The server side already
existed: `POST /api/library/clip` authenticates with an Agent API key and
saves the page through the same handler as the in-app save-from-URL flow.
This page is the one-click front end for it: a bookmarklet you click while
reading any page.

## How it works

1. You click the bookmarklet on a page.
2. It POSTs `{ url: <the page you are on> }` to
   `https://mindferry.boetha.com/api/library/clip` with your API key as a
   `Bearer` header. The backend fetches the page, extracts clean Markdown,
   and saves it as a Library document.
3. A new tab opens on the saved document (`/library/<id>`). The document
   lands in the Inbox, like a manual save, and exports to `Sources/Web/`
   under the vault rules (see `structure.md`).
4. If the save fails, the tab closes and an alert shows the error plus the
   page URL, so you can paste it manually in the Library instead.

The bookmarklet runs on the page you are reading, so it cannot use your
MindFerry session cookie (cross-origin). It sends the key as a Bearer
header instead; the backend answers `Access-Control-Allow-Origin: *`, so
the preflight passes from any page.

## One-time setup (5 minutes)

1. **Create a key.** In MindFerry, go to Settings → API Keys → create a
   key named `Clipper`. The full key (starting with `sk-`) is shown **once**,
   with a copy button — copy it now. Afterwards only its first 8 characters
   are shown, so a lost key means creating a new one. Leave the expiry
   unset: an expired key silently stops clipping.
2. **Make the bookmark.** Copy the code block below (it is one line), create
   a bookmark in your browser, paste the code as the bookmark's URL, and
   name it `Clip to MindFerry`. Then edit the bookmark and replace
   `PASTE_YOUR_API_KEY_HERE` with the key from step 1.
3. **Clip.** Open any article and click the bookmark. The saved document
   opens in a new tab.

The snippet is generated from `packages/api/src/library/clipper.ts`
(`buildClipperBookmarklet`); regenerate it from there if the template
changes. The readable source is in that file.

```
javascript:(function%20()%20%7B%0A%20%20var%20origin%20%3D%20'https%3A%2F%2Fmindferry.boetha.com'%3B%0A%20%20var%20apiKey%20%3D%20'PASTE_YOUR_API_KEY_HERE'%3B%0A%20%20if%20(!apiKey%20%7C%7C%20apiKey%20%3D%3D%3D%20'PASTE_YOUR_API_KEY_HERE')%20%7B%0A%20%20%20%20alert('MindFerry%20clipper%3A%20paste%20your%20API%20key%20into%20the%20bookmark%20first%20(Settings%20%E2%86%92%20API%20Keys).')%3B%0A%20%20%20%20return%3B%0A%20%20%7D%0A%20%20var%20tab%20%3D%20window.open('about%3Ablank'%2C%20'_blank')%3B%0A%20%20fetch(origin%20%2B%20'%2Fapi%2Flibrary%2Fclip'%2C%20%7B%0A%20%20%20%20method%3A%20'POST'%2C%0A%20%20%20%20headers%3A%20%7B%20'Content-Type'%3A%20'application%2Fjson'%2C%20Authorization%3A%20'Bearer%20'%20%2B%20apiKey%20%7D%2C%0A%20%20%20%20body%3A%20JSON.stringify(%7B%20url%3A%20location.href%20%7D)%2C%0A%20%20%7D)%0A%20%20%20%20.then(function%20(res)%20%7B%0A%20%20%20%20%20%20return%20res.json().then(function%20(body)%20%7B%0A%20%20%20%20%20%20%20%20if%20(!res.ok)%20%7B%0A%20%20%20%20%20%20%20%20%20%20throw%20new%20Error((body%20%26%26%20body.error%20%26%26%20body.error.message)%20%7C%7C%20'HTTP%20'%20%2B%20res.status)%3B%0A%20%20%20%20%20%20%20%20%7D%0A%20%20%20%20%20%20%20%20return%20body%3B%0A%20%20%20%20%20%20%7D)%3B%0A%20%20%20%20%7D)%0A%20%20%20%20.then(function%20(body)%20%7B%0A%20%20%20%20%20%20if%20(tab)%20%7B%0A%20%20%20%20%20%20%20%20tab.location.href%20%3D%20origin%20%2B%20'%2Flibrary%2F'%20%2B%20body.document.id%3B%0A%20%20%20%20%20%20%7D%0A%20%20%20%20%7D)%0A%20%20%20%20.catch(function%20(err)%20%7B%0A%20%20%20%20%20%20if%20(tab)%20%7B%0A%20%20%20%20%20%20%20%20tab.close()%3B%0A%20%20%20%20%20%20%7D%0A%20%20%20%20%20%20alert('MindFerry%20clip%20failed%3A%20'%20%2B%20err.message%20%2B%20'%5Cn'%20%2B%20location.href)%3B%0A%20%20%20%20%7D)%3B%0A%7D)()%3B
```

## Limits (honest)

- **Rate limit:** 20 saves per minute per user. Past that the clip fails
  with a rate-limit message; wait a minute and click again.
- **Paywalled and logged-in pages:** the server fetches the page itself,
  so it only sees the public version. A page behind a login saves the
  login wall, not the article. Sending the rendered page from the browser
  instead is a follow-up (the server already accepts `html` in the same
  endpoint).
- **Strict page CSP:** a few sites (GitHub, X, and similar) block
  cross-origin fetches from their pages. The clip then fails with a
  network error and the alert shows the URL to paste manually.
- **The key is a bearer credential in the bookmark.** Anyone who can read
  the bookmark can save pages to your Library (and nothing else — the key
  cannot read, delete, or act as you elsewhere). Use one key named
  `Clipper` only for this, and revoke it in Settings → API Keys if the
  bookmark ever leaks.

## What it does not do

- No browser extension (no store listing, no install). If a real extension
  is wanted later, it calls the same `/api/library/clip` endpoint.
- No background sync: each clip is one explicit click, one page.
- No agent involvement: clipping only saves. The note-taking skill that
  processes the Inbox is step 3.
