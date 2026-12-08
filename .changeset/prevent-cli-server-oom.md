---
"TestAgent": patch
"opencode": patch
---

Keep streaming output unlimited by default (parity with upstream); runaway-output guards are now opt-in via TESTAGENT_MAX_PART_MB / TESTAGENT_MAX_DISCARD_MB. The detected OOM cause is fixed separately: a capped stream no longer makes the agent re-request the LLM in a loop that grows the history until memory dies. Also raise the server V8 heap to 8 GB via argv, add a periodic memory log, and self-heal the CLI process.
