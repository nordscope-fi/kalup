# W_RECORD_CAP

A warning from `plan` and `status`: the records HubSpot counts reach the share of the record cap set under `targets.<target>.limits.records` (`warnAt`, 80% by default), or pass the cap. Exit stays 0. Nothing is blocked: Kalup writes configuration, not records.

## When

HubSpot's Limits Tracking API reports how many records each object holds, but not the account-wide record cap of the subscription. A target that states `limits: { records: { cap: 25000 } }` has `plan` and `status` read `GET /crm/limits/2026-09/records` and add up the usage of every standard object and the custom objects' overall usage. `plan --json` holds the count and the per-object breakdown under `preflight.records`, `status --json` under each target's `records`.

## Fix

Archive or delete records before the next import, or raise `cap` under `targets.<target>.limits.records` when the subscription holds more. `warnAt` sets the share it warns from.

## Example

```
W_RECORD_CAP: HubSpot counts 21000 records, 84% of the record cap of 25000 set under targets.production.limits.records (fix: plan the next imports against the records left, or raise cap there if the subscription holds more) (docs: errors/W_RECORD_CAP.md)
```
