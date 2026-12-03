# W_YES_LIMIT

A warning from `status`: a target's `yesLimit` is above the default of 25. Exit stays 0.

## When

`--yes` applies a plan with no person confirming it, up to `yesLimit` writes, adoptions and releases on an unprotected target (25 by default). A higher limit lets one `--yes` cover a larger plan that nobody confirmed at a terminal. `status` names each target that sets it above 25, so the choice is made on purpose. Validate, plan and apply accept the setting as it is.

## Fix

If nobody chose the higher limit for a reason, remove `yesLimit` from the target in `kalup.config.ts` or set it to 25 or less. For a larger plan, save it with `kalup plan --target <name> --out`, review it, and apply that file. Otherwise leave it: the warning changes nothing.

## Example

```ts
sandbox: { portalId: 1111111, yesLimit: 200 },
```

```
W_YES_LIMIT: target sandbox sets yesLimit: 200, above the default of 25: one --yes can apply up to 200 writes, adoptions and releases with nobody confirming them (fix: remove yesLimit from targets.sandbox or set it to 25 or less, unless the higher limit is meant) (docs: errors/W_YES_LIMIT.md)
```
