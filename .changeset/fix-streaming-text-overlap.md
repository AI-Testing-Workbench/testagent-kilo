---
"TestAgent": patch
---

Fix overlapping/garbled webview text around large outputs: streaming text renders a constant-size tail window, and oversized completed parts render collapsed behind an "展开显示窗口" button instead of dumping a multi-hundred-KB DOM that corrupted Chromium's paint (overlapping lines, squashed code blocks).

Fix jitter when opening oversized history sessions: progressive code highlighting is capped to the last 30 blocks per pass (each <pre> replacement re-measured the list on slower machines, e.g. Windows), and oversized text bodies are capped in the messages API and SSE stream (storage keeps the full content).
