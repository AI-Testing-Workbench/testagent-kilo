---
"TestAgent": minor
---

Hot-reload config files while the server is running: edits to global or project opencode.json/testagent.json, plus agent/command/skill markdown under .opencode/.testagent, now apply without restarting. MCP servers and provider config reconnect automatically when their fields change, and plugin list changes trigger an automatic instance rebuild (with npm install) when no task is running.
