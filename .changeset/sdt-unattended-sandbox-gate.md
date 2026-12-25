---
"TestAgent": patch
---

Restrict unattended SDT runs to sandbox environments: `testflow yolo-run` and `testflow run --unattended` fail before execution with a dedicated blocked-status card when `TESTAGENT_CLOUD_MODE=1` is not set, since they grant full permissions without supervision. The `/sdt-yolo-run` slash command description notes it is sandbox-only.
