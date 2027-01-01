---
"@aliou/sh": patch
---

Fix `splitBraces` treating backslash-escaped braces as expansions: `\{a,b\}`, `{a\,b}`, and `{a,b\}` stay plain text.
Keep backslash-escaped characters as their own `Literal` part with `escaped: true` instead of merging them into surrounding text.
