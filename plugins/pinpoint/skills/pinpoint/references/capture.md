# Pages the app view cannot show, and apps Pinpoint does not recognise

## Not recognised
When `init` ends with **Not recognised** (`needs` in the config), ask the person in one question where the app runs
and the command that starts it, then `$LM init --url <address> [--cmd "<command>"] [--cwd <dir>]`. Any address
works, local or remote (`https://staging…`); without `--cmd` Pinpoint only passes it through. If there is no running
app at all, skip this: Connect alone works. To change the address later: `$LM init --url …` again (the rest of the
config is kept).

## Connect
Anything the app view cannot show (real data, a page behind a sign-in, a desktop app's window, a site with no source
here) comes in through the workspace's **Connect** button, which the person uses: a URL (Pinpoint's headless
browser), a debugging port (a desktop web view or their own Chrome started with `--remote-debugging-port=9222`;
WebView2: `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`). Screenshots come in a message instead. A capture opens on
the stage and is pointed at like the app; its pins arrive as ordinary PINs. When the workspace warns that the app did
not load through Pinpoint (a sign-in redirect to another site, an error answer, a refused certificate), suggest
Connect through their own browser. From the command line: `$LM snapshot <url|current> --live`.

Routes: `#/path` for hash routes, `/path` for a server's paths, `current` for what a live window shows. Git Bash
rewrites path-like arguments (`/x`, `#/x`); the CLI undoes that.

An approved change to a capture does not update it: say "Reconnect".
