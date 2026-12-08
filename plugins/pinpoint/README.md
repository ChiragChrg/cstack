# Pinpoint

**Point at your running app, say what should change, review an HTML preview, approve to implement.**

Pinpoint is a Claude Code plugin. Instead of describing a UI problem or pasting screenshots, you open your actual app
in the Pinpoint workspace, press **Point** and click the exact element. Claude answers each note with an
**HTML preview** of the change, as a tab next to your app. You adjust it until it is right, then **Approve**: only
then does Claude change your source code, and it leaves the change uncommitted for you to review.

```
 the workspace: your app          .pinpoint/<slug>.html             your source code
 ┌───────────────────────┐ pin   ┌──────────────────────────┐ approve ┌────────────────┐
 │ [New project]  notes ▸│ ────▶ │ Before │ After │ Changes │ ──────▶ │ Button.tsx  ✎  │
 └───────────────────────┘       └──────────────────────────┘         └────────────────┘
          ▲                         pin on it / modify ⟲                (uncommitted)
```

## Install

```text
/plugin marketplace add <path-or-git-url-of-the-cstack-repo>
/plugin install pinpoint@cstack
```

Needs Node 22+ and, for snapshots, a Chromium browser (Chrome or Edge; set `PINPOINT_BROWSER` to use another).
No other dependencies.

## Use

In any repo, ask Claude: **`/pinpoint`**. It will:

1. **Detect the app** and write `.pinpoint/config.json` (shown to you to confirm), and add `.pinpoint/` to your
   `.gitignore`.
2. **Get the app in**, one of three ways:
   | Source | What you see | Works for |
   |---|---|---|
   | **dev** | your running dev server, clickable and live: an approved change shows as soon as it is saved | anything with a dev server (Vite, Next.js, SvelteKit, CRA, Angular, …) |
   | **build** | the real frontend, clickable, on mock data or empty states (no backend) | Vite, CRA, Angular, Astro, Vue CLI, Parcel, plain static sites |
   | **snapshot** | real data, frozen (not clickable) | a running dev server; a desktop web view (WebView2 / Electron) started with a debugging port; Next.js, SvelteKit |
   | **screenshots** | the screenshots you upload | anything else |

   Live (the dev server) is the default whenever one is set up; Pinpoint starts it if it is not running (its
   output goes to `.pinpoint/dev.log`) and stops it again when it closes. Switch between **Live** and **Build**
   in the workspace header, next to the logo.
3. **Open the workspace** in your browser: one page with your app, a tab per preview, and a side panel.

Then:

| You | Claude |
|---|---|
| press **Point** (or hold **Alt**) and click any element (buttons, inputs and disabled controls too), or drag a box over an area, say what should change, then **Send to Claude** | saves the page exactly as you saw it and makes a preview, which opens as a tab |
| look at it: **Before / After**, **Slide** (drag a handle across) or **Split** (side by side), **Changes** outlines what changed; point at something in it, or write a note under **Previews** and press **Modify** | edits that same preview |
| press **Approve** | implements it in your source, runs the project's check (e.g. typecheck), rebuilds, moves it to the **Archive** |
| press **Discard** | archives it, changes nothing |

Notes wait in the panel until you press **Send to Claude**, so you can collect several first and edit or remove them.
Claude's replies show in the same panel. Start a note with `!` to skip the preview and have it implemented straight
away. For a screen the workspace can't show, upload screenshots under **Screenshot**.

### Real data from a desktop app

A WebView2 app (Wails, Tauri, WinUI) shows its window to Pinpoint when started with:

```sh
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222  <your dev command>
```

(Electron: `--remote-debugging-port=9222`.) Then `pinpoint snapshot current --live` saves what the window shows.

## Where things go

Everything is in the repo you are working on, under `.pinpoint/` (added to `.gitignore`):

```
.pinpoint/
  config.json          how to build / snapshot / check this app
  state.json           notes, previews, archive, Claude's replies
  <slug>.html          one preview per change, named after it (sidebar-compact-nav.html, …)
  app/                 the built app
  snaps/               pages captured when you pin, and snapshots
  shots/               uploaded screenshots
```

Nothing is written to your source until you approve, and nothing is ever committed.

## How it works

- `pinpoint open` starts a small server for the repo (its own port, from the repo's path): your app at `/` (your dev
  server passed through, hot reload included, or the build; switched in the header), the workspace at
  `/__pinpoint/`. Same origin, so the workspace reaches into the app's frame directly: nothing is injected into
  your app.
- Point mode listens in the frame before the app does (opening on pointer-up, so disabled buttons work too). When you
  add a note the page is serialised in the browser (styles, fonts and images inlined, form values kept) and saved, so
  the preview starts from exactly what you saw.
- Writes need a token the workspace page carries and a same-origin request. The workspace updates live over
  server-sent events; `pinpoint wait` blocks until you press Send.
- `snapshot` drives Chrome/Edge over the DevTools protocol (Node 22's built-in WebSocket, no Playwright).

## CLI

The skill drives it; you rarely need it directly: `node plugins/pinpoint/scripts/pinpoint.mjs help`.

## Develop

```sh
npm test            # node --test, no dependencies
claude plugin validate .
```
