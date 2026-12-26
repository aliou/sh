---
"@aliou/sh": patch
---

Parse more bash syntax: `|&` stderr pipelines, `;;`/`;&`/`;;&` case item terminators, patterns wrapped in parens (`case x in (a) ...`), and subshell function bodies (`f() ( ... )`, with or without the `function` keyword). `|&` parses as a pipeline; the AST does not yet distinguish it from `|`.
