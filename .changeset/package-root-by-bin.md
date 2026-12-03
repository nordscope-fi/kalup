---
'kalup': patch
---

The CLI finds its own package by the `oclif.bin` field instead of the package name, so a build published under another name, for example a scoped one, starts instead of failing with E_UNEXPECTED.
