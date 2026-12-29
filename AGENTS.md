# OpenVulcan 开发约定

- 新增或调整页面、侧栏、主题和交互前，先读 [界面设计规则](DESIGN.md)。通用规则只在该文件维护。
- 设置页复用[设置布局](packages/settings/page.tsx)和[共享页签](packages/settings/tabs.tsx)。核对[原生布局](packages/settings/page.css)、[Vulcan 设置样式](packages/theme/vulcan-settings.css)和[顶栏布局](packages/theme/workspace-panels.css)。
- 界面变更同时检查原生和 Vulcan 风格。验证入口见[主题检查](scripts/theme-check.mjs)和[宿主回归](scripts/matrix.mjs)。
- DSH 更新时按[宿主变更影响检查](docs/compatibility.md#宿主变更影响检查)从上次审查点比较到目标提交，按受影响的调用链选测，不逐个版本重复跑全套。
