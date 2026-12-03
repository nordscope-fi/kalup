---
'kalup': minor
'@kalup/core': minor
---

`limits.waits` in `kalup.config.ts`, at the top level or per target, sets how many rate-limit waits one `apply` step takes before it stops with `E_RATE_LIMIT`; the default rises from 3 to 10.

- Requests follow HubSpot's rolling rate-limit window: a slot frees a whole window after the request that took it, a 429 fills the window, and a 429 without `Retry-After` waits out `X-HubSpot-RateLimit-Interval-Milliseconds`. A missing or malformed `X-HubSpot-RateLimit-Remaining` no longer reads as zero.
- A read-back after a write stops at once on the daily limit, a 401, a 403 or a paged list, instead of polling for 60 seconds.
- `apply`'s daily budget check (`E_BUDGET`) counts every read-back poll, stage moves and the reads between them, and a margin.
- A properties, groups, schemas or pipelines list that answers with a next page stops the command with `E_INCOMPLETE` instead of being read as the whole list.
