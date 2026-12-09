---
"TestAgent": patch
"opencode": patch
---

Fix sessions that could not be opened because the CLI server ran out of memory. History loading is now size-bounded: an oversized message record or message part is shown as a placeholder instead of being parsed whole (TESTAGENT_MAX_LOAD_INFO_MB / TESTAGENT_MAX_LOAD_PART_MB / TESTAGENT_MAX_LOAD_PAGE_MB), and full-history requests return the latest 1000 messages. On write, provider error bodies are truncated at 64KB and per-turn change-summary patches share a 4MB budget, so message records can no longer grow to hundreds of MB. Stored data is never modified; raise the env values to view full content again.
