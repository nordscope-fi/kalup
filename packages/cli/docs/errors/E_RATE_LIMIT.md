# E_RATE_LIMIT

HubSpot kept answering 429 after three retries of a read, or more waits of one apply step than `limits.waits` allows. Exit 1, or 5 when `kalup apply` had already written.

## When

Kalup honours `Retry-After` up to 60 seconds. A 429 without it waits out HubSpot's rolling window, the `X-HubSpot-RateLimit-Interval-Milliseconds` header (10 seconds), and after any 429 no request goes until that window has moved on. Reads retry three times. `kalup apply` waits out a 429, 423 or 477 on a write up to `limits.waits` times per step (10 by default), reading the resource again before each new attempt, then stops the run with that step not run.

## Fix

Wait a minute and run the command again. When other apps keep the portal busy, raise `limits: { waits: 20 }` (0 to 50) in `kalup.config.ts`, at the top level or under `targets.<target>`, so apply waits longer before it stops.

## Example

```
E_RATE_LIMIT: HubSpot rate limit hit and 3 retries did not clear it. (docs: errors/E_RATE_LIMIT.md)
```
