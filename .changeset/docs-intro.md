---
'kalup': patch
---

`kalup docs --out` keeps whatever the file holds above the line `<!-- kalup:docs -->` and replaces only what follows it, so a hand-written introduction survives regeneration; a file without the marker is replaced whole and gets the marker.
