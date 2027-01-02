# OpenVulcan 开发约定

- 新增或调整页面、侧栏、主题和交互前，先读 [界面设计规则](DESIGN.md)。通用规则只在该文件维护。
- 设置页复用[设置布局](packages/settings/page.tsx)和[共享页签](packages/settings/tabs.tsx)。核对[原生布局](packages/settings/page.css)、[Vulcan 设置样式](packages/theme/vulcan-settings.css)和[顶栏布局](packages/theme/workspace-panels.css)。
- 界面变更同时检查原生和 Vulcan 风格。验证入口见[主题检查](scripts/theme-check.mjs)和[宿主回归](scripts/matrix.mjs)。
- DSH 更新时，从上次审查点比较到目标提交，按受影响的调用链选测。如果本地有 `.internal/compatibility.md`，查阅并更新其中的宿主变更记录。

## 文档归属

- 仓库根目录的 `.internal/` 专门存放内部设计、方案、架构取舍、调研、审核和验收记录。按需创建，已由 Git 忽略，禁止强制提交。新检出没有这个目录也应能正常构建、测试和使用。
- [DESIGN.md](DESIGN.md) 公开维护可复用的界面与交互规则，写清适用场景、选择依据和用户可见的行为。单项功能的设计过程和备选方案放在 `.internal/`。
- README 和 `docs/` 面向用户，保留安装、使用、权限、兼容性、排障等说明。混合文档按读者拆分，公开文档只链接公开资源。移动文档时同步核对各语言入口和页内锚点。
