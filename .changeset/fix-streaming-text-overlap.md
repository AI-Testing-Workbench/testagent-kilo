---
"TestAgent": patch
---

Fix overlapping/garbled webview text around large outputs: streaming text now renders a constant-size tail window, and completed parts over 256 KB render collapsed behind a "Show full output" button instead of dumping a multi-hundred-KB DOM that corrupted Chromium's paint (overlapping lines, squashed code blocks).
