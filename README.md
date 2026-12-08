# Livemark

**Point at your running app, say what should change, review an HTML preview, approve to implement.**

Livemark is a Claude Code plugin. Instead of describing a UI problem or pasting screenshots, you open your actual app
in the browser (through [Lavish](https://github.com/kunchenguid/lavish-axi)) and **Alt+click** the exact element.
Claude answers each note with an **HTML preview** of the change. You annotate the preview until it is right, then
**Approve**: only then does Claude change your source code, and it leaves the change uncommitted for you to review.

```
 your app in Lavish         .lavish/livemark/<slug>.html        your source code
 ┌──────────────┐  pin     ┌──────────────────────────┐ approve ┌────────────────┐
 │ [New project]│ ───────▶ │ Before │ After │ changes │ ──────▶ │ Button.tsx  ✎  │
 └──────────────┘          └──────────────────────────┘         └────────────────┘
        ▲                     annotate / modify ⟲                  (uncommitted)
```

## Install

```text
/plugin marketplace add <path-or-git-url-of-this-repo>
/plugin install livemark@livemark
```

Needs Node 22+, a Chromium browser (Chrome or Edge; set `LIVEMARK_BROWSER` to use another), and `npx` (Lavish runs
through `npx -y lavish-axi`). No other dependencies.

## Use

In any repo, ask Claude: **`/livemark`**. It will:

1. **Detect the app** and write `.lavish/livemark/config.json` (shown to you to confirm).
2. **Open the app in Lavish**, one of three ways:
   | Source | What you see | Works for |
   |---|---|---|
   | **build** | the real frontend, clickable, on mock data or empty states (no backend) | Vite, CRA, Angular, Astro, Vue CLI, Parcel, plain static sites |
   | **snapshot** | real data, frozen (not clickable) | a running dev server; a desktop web view (WebView2 / Electron) started with a debugging port; Next.js, SvelteKit |
   | **screenshots** | your screenshots on the board | anything else |
3. **Open the review board** (`.lavish/livemark/review.html`).

Then:

| You | Claude |
|---|---|
| **Alt+click** any element (buttons, inputs and disabled controls too), type what should change, press **Send to Agent** | saves the page exactly as you saw it and writes a preview, `.lavish/livemark/<slug>.html` |
| open the preview: **Before / After / Show changes**; Alt+click in it to adjust, or write a note on the board and press **Modify** | edits that same preview |
| press **Approve** on the board | implements it in your source, runs the project's check (e.g. typecheck), rebuilds the preview, archives the item |
| press **Discard** | archives it, changes nothing |

Start a note with `!` to skip the preview and have it implemented straight away. Lavish's own annotate mode
(**Ctrl+I** toggles annotate / use the app) still works for text and plain elements.

### Real data from a desktop app

A WebView2 app (Wails, Tauri, WinUI) shows its window to Livemark when started with:

```sh
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222  <your dev command>
```

(Electron: `--remote-debugging-port=9222`.) Then `livemark snapshot current --live` saves what the window shows.

## Where things go

Everything is in the repo you are working on, under `.lavish/` (kept out of git through `.git/info/exclude`, never by
editing `.gitignore`):

```
.lavish/livemark/
  review.html                  the board
  <slug>.html                  one preview per change, named after it (sidebar-compact-nav.html, …)
  state.js, config.json        queue/archive, and how to build this app
  app/                         the built app (the interactive preview)
.lavish/livemark-snaps/        pages captured when you pin, screenshots: kept apart so a pin never reloads the app
```

Nothing is written to your source until you approve, and nothing is ever committed.

## How it works (for the curious)

- Lavish shows pages in a sandboxed frame with no origin, from which the browser refuses an app's JS modules. So
  `livemark serve` serves the build on `127.0.0.1:47390` with CORS, `index.html` loads its assets from there, and a
  shim gives the app in-memory `localStorage`.
- Lavish's annotate mode treats buttons and inputs as things to use. Livemark's pin (Alt+click, captured before the
  app sees it, opened on pointer-up so disabled buttons work too) annotates any element and queues the note into the
  same Lavish conversation, with the element's selector, text, route and HTML.
- At pin time the page is serialised in the browser (styles, fonts and images inlined, form values kept) and posted
  to the local server with a per-repo token, so the preview starts from exactly what you saw.
- `snapshot` drives Chrome/Edge over the DevTools protocol (Node 22's built-in WebSocket, no Playwright).

## CLI

The skill drives it; you rarely need it directly: `node plugins/livemark/scripts/livemark.mjs help`.

## Develop

```sh
npm test            # node --test, no dependencies
claude plugin validate .
```
