---
"TestAgent": patch
---

Fix blank webview after the CLI server process dies: the extension now detects the crash, respawns the server and reconnects automatically (with crash-loop protection), and clicking a task-completion notification correctly reveals the TestAgent panel.

Make Stop/Abort responsive under load: the UI now updates optimistically (queued stream deltas are dropped and the session marked idle immediately) and the abort backend call is bounded by a 5s timeout, so a saturated or dead CLI process can no longer leave the chat stuck in "writing" state.

Recover from a dead backend via "恢复任务": when resume fails while the connection is down, the extension now restarts the CLI server (disposing the cached dead instance, respawning) and retries the resume, instead of silently hitting a dead port forever.

Keep the webview responsive after self-heal: text/reasoning bodies are now capped to a 512 KB tail window on the display path (extension→webview snapshots, SSE part updates and the webview's own delta accumulation) while the backend stores the full content, so a runaway stream can no longer freeze the UI even if the CLI process restarts mid-stream.

Preserve streamed text across a backend crash: while a text part is streaming, a snapshot is persisted every 10 s (once at least 1 MB has accumulated), so after an OOM crash and automatic respawn the session history still shows the latest content instead of an empty assistant message.
