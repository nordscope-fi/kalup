---
'kalup': patch
---

`kalup.config.ts` takes a `//` comment on its own line above a target entry and above an override entry, and `kalup fmt` keeps it there; any other comment inside `defineConfig` is still `E_NOT_DATA`.
