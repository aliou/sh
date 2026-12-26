---
"@aliou/sh": patch
---

Parse `for ((...))` with no space after `for`, and a `{ ...; }` brace group as the body of `for`, `while`, `until`, and `select` loops in place of `do ... done` (bash allows both).
