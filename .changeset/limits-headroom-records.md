---
'kalup': minor
'@kalup/core': minor
---

A new `limits` setting in `kalup.config.ts`, at the top level or per target. `headroom: 'block'` makes `plan` block the creates past a HubSpot limit's room, in address order, where it only warned before (`'warn'` stays the default). `records: { cap, warnAt }` on a target has `plan` and `status` read HubSpot's record counts, show them per object in their JSON (`preflight.records`, `targets[].records`) and warn `W_RECORD_CAP` near the cap, never blocking a write.

A pipelines limit answer without the custom objects' figures keeps the deal and ticket figures, and a pipeline create whose figure is missing, or whose reading HubSpot refused, warns `W_LIMIT_UNREADABLE`. A read pipelines reading in `preflight.limits` may then lack `limit` and `usage`.
