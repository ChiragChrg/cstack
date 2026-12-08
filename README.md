# cstack

ChiragChrg's Claude Code plugins, as one marketplace.

```text
/plugin marketplace add <path-or-git-url-of-this-repo>
/plugin install <plugin>@cstack
```

| Plugin | What it does |
|---|---|
| [pinpoint](plugins/pinpoint/README.md) | Point at the exact element in your running app, say what should change, review an HTML preview, approve to implement. `/pinpoint` |

## Adding a plugin

1. Make `plugins/<name>/` with `.claude-plugin/plugin.json` and its `skills/`, `commands/`, `agents/` or `hooks/`.
2. Add an entry to `.claude-plugin/marketplace.json` (`name`, `source: "./plugins/<name>"`, `description`, `version`).
3. A plugin with code keeps its tests in `plugins/<name>/test/`; `npm test` runs them all.
