---
"TestAgent": patch
---

修复转录列表滚动闪屏：为虚拟列表提供逐行尺寸快照（已测高度按行 key 记忆、未测行按均值估算），使行从首帧即可见，不再挂载后隐藏约 1 秒才刷出；补充虚拟列表上方动态元素的 startMargin，并调整 overscan。

修复转录界面崩溃(NotFoundError: replaceChild)：将 parts 水合移出 virtua 的 For 协调回调，改在普通滚动任务与初始尾部按可视范围预水合，消除协调期内的同步 store 写入；转录区新增局部错误边界，首次崩溃自动重挂载并还原滚动位置。
