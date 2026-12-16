# Pinpoint

**Point at your running app, say what should change, review an HTML preview, approve to implement.**

Pinpoint is a Claude Code plugin for any web UI: a React or Vue app, a Django or Rails site, a desktop app built on a
web view, or a page that only exists on staging. Instead of describing a UI problem or pasting screenshots, you open
the real thing in the Pinpoint workspace, press **Point** and click the exact element. Claude answers each note with
an **HTML preview** of the change, listed under **Previews** next to your app. You adjust it until it is right, then
**Approve**: only then does Claude change your source code, and it leaves the change uncommitted for you to review.

```
 the workspace: your app          .pinpoint/<slug>.html             your source code
 ┌───────────────────────┐ pin   ┌──────────────────────────┐ approve ┌────────────────┐
 │ [New project]  notes ▸│ ────▶ │ Before │ After │ Changes │ ──────▶ │ Button.tsx  ✎  │
 └───────────────────────┘       └──────────────────────────┘         └────────────────┘
          ▲                         pin on it / modify ⟲                (uncommitted)
```

## Install

```text
/plugin marketplace add ChiragChrg/cstack
/plugin install pinpoint@cstack
```

Needs Node 22+, and Chrome or Edge for Connect (set `PINPOINT_BROWSER` to use another Chromium). Nothing else.

## Use

In any repo, ask Claude: **`/pinpoint`**. It will:

1. **Find your app** and write `.pinpoint/config.json` for you to confirm (and add `.pinpoint/` to `.gitignore`).
   It knows Vite, Next.js, SvelteKit, Astro, Angular, Create React App, Vue CLI, Parcel, Django, Rails, Laravel,
   Phoenix, Flask, FastAPI, Jekyll, Hugo and plain HTML. For anything else Claude asks where the app runs and how it
   starts.
2. **Open the workspace** in your browser: your app, fully clickable, beside a panel of notes, previews and archive.
   It is your dev server passed through Pinpoint (started for you when it isn't running; saved changes show at
   once), or a build when there is no dev server.
3. **Connect** brings in anything else, to point at the same way:

   | Connect to | What you get |
   |---|---|
   | **a URL** | staging, production, any website, opened in Pinpoint's own headless browser |
   | **a running app or browser** | whatever listens on a debugging port: a desktop app (Wails, Tauri, Electron) or your own Chrome with your logins |

   A capture opens on the stage like a preview (**App** goes back, **Reconnect** takes it fresh; the Connect menu shows what is connected now, with **Reset to default**). Recent
   captures are listed in the Connect menu. For anything else, attach screenshots to a message (paste them with Ctrl+V).

Then:

| You | Claude |
|---|---|
| press **Point** and click any element (buttons, inputs and disabled controls too), or drag a box over an area, say what should change, then **Send** | saves the page exactly as you saw it and makes a preview, numbered **#n** and listed under **Previews** |
| type in the message box at the bottom of the panel: a question, a request, with images, PDFs or text files attached (click the clip, drop, or paste with Ctrl+V); turn on **Include page** to send the screen you are looking at with it | answers in the chat; opens a file only when the message needs it; makes a preview when you ask for a change on the page you sent |
| look at a preview: **Before / After**, **Slide** (drag a handle across) or **Split** (side by side), **Changes** outlines what changed; point at something in it (the note lands on that preview's card), or press **Modify**, write a note and press **Send change**: it goes at once | edits that same preview (with options, only the one you picked), keeping its number |
| press **Approve**: it waits in the message box, where you can still remove it, until you press **Send** | implements it in your source, runs the project's check (e.g. typecheck), moves it to the **Archive** |
| press **Discard** | nothing: the preview goes to the **Archive** at once, with all its options. **Undo** or **Restore** brings it back |
| open **Connected** (the header button: it says **Connect** when nothing is on the stage, **Connecting…** while the dev server starts) and press **Disconnect**, then **Stop** | Pinpoint stops, and so does the dev server if Pinpoint started it (one you started yourself keeps running); Claude stops waiting for notes. Unsent notes stay saved for next time |

The **Notes** tab is one chat: what you sent, Claude's replies, and at the bottom what is not sent yet, which you can
still edit or remove. **Send** sends your message, the notes on your app and your approvals together. A sent note links to
the preview made from it (**Preview ready**) and has the same number, **#3**. What you ask for on that preview afterwards is **#3.1**, **#3.2** and so on.
An outlined number only points at a preview. Start a note with `!` to skip the preview and have it implemented straight
away.

Not sure which way to go? Turn on **Options** in the note (2 or 3), or ask for options in words: Claude makes that
many genuinely different variants, each named for its approach. Pick one on the preview card or with the A / B / C
tabs on the stage, then **Approve** it: that settles the others too. Each button
names the option it acts on, and you can change one while Claude updates another. Options are off unless you ask.

### Where your app runs

Pinpoint shows whatever address is in `dev.url`, local or not. To set it by hand (Claude does this when it asks):

```sh
node <plugin>/scripts/pinpoint.mjs init --url http://localhost:3000 --cmd "npm run dev"   # started when not running
node <plugin>/scripts/pinpoint.mjs init --url https://staging.example.com                 # only passed through
```

An https dev server with a self-signed certificate works on `localhost`. When the app does not load through Pinpoint
(it sends you to a sign-in page on another site, answers with an error, or its certificate is refused), the
workspace says so and offers **Connect instead**.

### Capturing a desktop app or your own browser

Start it with a debugging port, go to the screen you want, then **Connect → From a running app or browser**:

```sh
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222  <your dev command>   # WebView2: Wails, Tauri, WinUI
<your app or Chrome> --remote-debugging-port=9222                                        # Electron, Chrome, Edge
```

Your own Chrome started this way is the way to point at pages behind a sign-in: it captures what you see, logged in.
The last address and port are remembered in `capture` in `.pinpoint/config.json`.

## Where things go

Everything is in the repo you are working on, under `.pinpoint/` (added to `.gitignore`):

```
.pinpoint/
  config.json          where the app runs, how to build and check it, Connect's last address and port
  state.json           notes, previews, captures, archive, Claude's replies
  <slug>.html          one preview per change, named after it (sidebar-compact-nav.html, …)
  before/              each preview's Before, loaded when you flip to it
  res/                 the previews' styles, fonts and images, shared (`pinpoint export <slug>` makes one file)
  app/                 the built app (when there is no dev server)
  snaps/               captures, and the pages saved when you pin
  shots/               images attached to notes and messages
  files/               files attached to messages (PDFs and text only, 10 MB each, checked by content)
  dev.log              the dev server's output, when Pinpoint started it
```

Nothing is written to your source until you approve, and nothing is ever committed.

## How it works

- `pinpoint open` starts a small server for the repo, on its own port (from the repo's path): your app at `/` (the
  dev server passed through, hot reload included, or the build), the workspace at `/__pinpoint/`. Same origin, so
  the workspace reaches into the app's frame directly: nothing is injected into your app.
- Point mode listens in the frame before the app does (opening on pointer-up, so disabled buttons work too). When you
  add a note the page is serialised in the browser (styles, fonts and images inlined, form values kept) and saved, so
  the preview starts from exactly what you saw. The preview the agent edits keeps only the page's markup, with short
  lines: styles and images go to `res/`, the Before to `before/`, so reading a part of it costs few tokens.
- Connect drives Chrome or Edge over the DevTools protocol (Node 22's built-in WebSocket, no Playwright): a headless
  one for a URL, or whatever already listens on the port you give.
- Writes need a token the workspace page carries and a same-origin request. The workspace updates live over
  server-sent events; `pinpoint wait` blocks until you press Send, or prints SESSION ENDED after Disconnect (which
  closes the server, so `pinpoint open` exits too).

## CLI

The skill drives it; you rarely need it directly: `node plugins/pinpoint/scripts/pinpoint.mjs help`.

## Develop

```sh
npm test            # node --test, no dependencies
claude plugin validate .
```
