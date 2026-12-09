# OPTIONS: variants of one change

A note with `options: <n>`, or one asking for options in words ("show me 2 ways", "a few options"). Otherwise always
one preview: never make variants nobody asked for.

1. Work out `n` really different approaches for this note and this element: different layouts, placements,
   treatments or interactions, never the same idea with another value (a colour or a size alone is not a variant).
   Name each for its approach in a few words ("Ghost button", "Moved to the toolbar", "Inline error"). The names
   come from this note; nothing is fixed. `n` is the note's `options`, or the number asked for in words (2 to 4;
   "a few" = 3).
2. `$LM propose --title "…" --ids <id> --variants <n> --labels "<A>|<B>|<C>"`. It writes `<slug>.html` (A),
   `<slug>.b.html`, `<slug>.c.html`…, each a whole proposal from the same Before. Make each variant's change in its
   own file, as for one preview (`data-pinpoint-changed` on what changed; `excerpt <slug> --variant <id>`).
3. Reply only when every variant is done (the reply opens them up), naming the variants in one line.

A MODIFY or PIN ON PREVIEW with `, variant <id>`: edit only that variant's file (`<slug>.<id>.html`, `<slug>.html`
for a) and add `--variant <id>` to `state note`, unless the note asks for the change in all of them.
An APPROVE with `, variant <id>`: `state set <slug> approved --variant <id>` and implement that variant's After; the
others stay as the record. A DISCARD with `, variant <id>`: `discard <slug> "…" --variant <id> --wait` drops only
that one (the last one left discards the preview).
