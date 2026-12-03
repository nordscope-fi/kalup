# E_DAILY_LIMIT

The portal has used its daily HubSpot API limit. Exit 1.

## When

HubSpot answered 429 with the `DAILY` policy. Kalup does not retry it. Other apps on the portal share the same daily limit. On a Limits Tracking reading, `plan` records it as that reading's issue in `preflight.limits` and carries on. `kalup apply` stops before the write HubSpot refused, so that step and the rest do not run; exit 5 when earlier steps wrote. A read-back after a write that meets it stops polling at once, as one that meets a 401 or a 403 does, and the step is reported unverified or uncertain.

## Fix

Run the command again after the time in the fix. Kalup takes it as the next midnight in the portal's time zone.

## Example

```
E_DAILY_LIMIT: The portal has used its daily API limit. (fix: Try again after 2026-09-23T22:00:00.000Z.) (docs: errors/E_DAILY_LIMIT.md)
```
