# Pinpoint

**Point at your running app, say what should change, review an HTML preview, approve to implement.**

Pinpoint is a Claude Code plugin. Instead of describing a UI problem or pasting screenshots, you open your actual app
in the Pinpoint workspace, press **Point** and click the exact element. Claude answers each note with an
**HTML preview** of the change, listed under **Previews** next to your app. You adjust it until it is right, then **Approve**: only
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
2. **Show your app** in one of two views, switched in the workspace header:
   | View | What you see | Clickable | Data |
   |---|---|---|---|
   | **Browser** | your app in the browser: your dev server (Pinpoint starts it if needed), or a build when there is none | ✅ | whatever the browser can reach; a desktop app's own backend is not, so its data is sample data |
   | **Desktop** | a snapshot of your running desktop app's window, with **Update** to take a new one | Point works, buttons don't | **real** |

   **Desktop** only appears for apps that have a desktop window (Wails, Tauri, Electron). With nothing to show at
   all, upload **screenshots** from the panel instead.
3. **Open the workspace** in your browser: one page with your app and a side panel (notes, previews, archive).

Then:

| You | Claude |
|---|---|
| press **Point** (or hold **Alt**) and click any element (buttons, inputs and disabled controls too), or drag a box over an area, say what should change, then **Send to Claude** | saves the page exactly as you saw it and makes a preview, listed under **Previews**: open it from there, **← App** goes back |
| look at it: **Before / After**, **Slide** (drag a handle across) or **Split** (side by side), **Changes** outlines what changed; point at something in it, or write a note under **Previews** and press **Modify** | edits that same preview |
| press **Approve** | implements it in your source, runs the project's check (e.g. typecheck), rebuilds, moves it to the **Archive** |
| press **Discard** | archives it, changes nothing |

Notes wait in the panel until you press **Send to Claude**, so you can collect several first and edit or remove them.
Claude's replies show in the same panel. Start a note with `!` to skip the preview and have it implemented straight
away. For a screen the workspace can't show, upload screenshots under **Screenshot**.

### The Desktop view

Pinpoint reads your desktop app's window through its debugging port (`snapshot.cdpPort` in `.pinpoint/config.json`).
Start the app with that port open, go to the screen you want, and press **Update**:

```sh
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222  <your dev command>   # WebView2: Wails, Tauri, WinUI
<your app> --remote-debugging-port=9222                                                  # Electron
```

If your project has its own way (a debug build, a flag), put that command in `snapshot.start`: the Desktop view
shows it when the app is not running.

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
