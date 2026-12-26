---
"@aliou/sh": patch
---

Parse substitutions and array indexing inside arithmetic. `${name}`, `$name`, `$(cmd)`, backticks, and `name[expr]` subscripts inside `$(( ))` and `(( ))` now produce `ParamExp` and `CmdSubst` nodes anchored to the source instead of throwing; `CmdSubst` joined the `ArithExpr` union. Substitutions in arithmetic subscripts stay visible in the tree for static analysis (previously `(( a[$(...)]=1 ))` was rejected outright).
