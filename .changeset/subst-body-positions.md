---
"@aliou/sh": patch
---

Anchor positions inside command substitution, backticks, and process substitution to the source. Statements and words parsed from a substitution body reported offsets relative to the body instead of the outer source, so `echo $(rm -rf x)` located `rm` at offset 0 (pointing at `echo $(r`). Positions now resolve against the full input in all dialects.
