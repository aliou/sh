---
"@aliou/sh": patch
---

Anchor nested substitution bodies (command substitution, backticks, process substitution) to the source. Bodies parsed inside an already-reparsed substitution fragment were shifted twice, so in `echo $(echo $(rm -rf x))` the inner `rm` resolved past the end of the input. Also exclude the closing quote from double-quoted literal positions.
