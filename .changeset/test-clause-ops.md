---
"@aliou/sh": patch
---

Parse `[[ ]]` comparison and regex syntax: `<` and `>` as binary operators (no longer tokenized as redirects inside `[[ ]]`), and regex right-hand sides of `=~` containing parens and single `|`/`&` (e.g. `[[ a =~ (x|y)z ]]`). Quoting rules are unchanged; a `=~` right-hand side is treated as a single word up to the next whitespace.
