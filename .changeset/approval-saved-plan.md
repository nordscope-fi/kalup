---
'kalup': patch
---

`kalup apply --target <name> --yes` prints the plan ID and `writesHash` of the plan it made on stderr before any write, so a person can compare them with a plan shown earlier. When no terminal can approve a plan that `--yes` would cover, `E_APPROVAL_REQUIRED`'s fix also offers the saved-plan route: `kalup plan --target <name> --out`, review, then `kalup apply <plan-file> --yes`. `kalup status` warns with `W_YES_LIMIT` when a target's `yesLimit` is above the default of 25.
