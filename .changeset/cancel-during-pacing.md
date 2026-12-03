---
'kalup': patch
---

A cancel (SIGINT or SIGTERM) that arrives while `kalup apply` waits for HubSpot's rate-limit window now stops the waiting write before it goes out: nothing is sent after the cancel.
