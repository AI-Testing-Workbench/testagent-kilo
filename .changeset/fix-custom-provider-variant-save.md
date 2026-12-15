---
"TestAgent": patch
---

Fix saving custom provider variants: deleting or renaming a variant no longer fails with an empty "请求失败" error, and editing other variant fields keeps the variant's `disabled` flag.
