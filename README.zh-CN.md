<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="104" />

# OpenVulcan for DeepSeek Harness

**在 DeepSeek Harness 里切换模型与账号，按任务选用工具**

多账号管理 · 多模态工具 · 上下文压缩 · 环境变量 · Vulcan 主题

[![npm](https://img.shields.io/npm/v/%40openvulcan%2Fdsh-openvulcan)](https://www.npmjs.com/package/@openvulcan/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | **简体中文** | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

</div>

---

## 关于项目

OpenVulcan 是适用于 DeepSeek Harness（DSH）桌面端和网页端的开源插件。你可以用一个账号写代码，用另一个账号转写会议录音，再把转写结果带回会话。直接使用供应商账号或 API Key，无需注册 OpenVulcan。可用模型、额度和费用由供应商决定。

## 安装与更新

需要 **DSH 0.4.0-rc.1 或更高版本**。

在 DSH 中打开「插件 → 添加插件」，将下面的包名粘贴到「包名或地址」。核对发布者和版本后确认安装。

~~~text
@openvulcan/dsh-openvulcan
~~~

### 命令行安装与更新

桌面端和网页端的插件配置相互独立。选择你使用的客户端，更新时重复对应命令即可。

#### Desktop

完全退出桌面端，用它随附的 DSH 命令行工具安装，然后重新打开应用。

~~~sh
dsh plugin --profile desktop add "@openvulcan/dsh-openvulcan@latest"
~~~

#### Web

先停止正在运行的 DSH Web 服务，再安装并启动。

~~~sh
dsh plugin --profile web add "@openvulcan/dsh-openvulcan@latest"
dsh web
~~~

## 接入第一个模型

1. 打开「设置 → 模型服务 → 供应商与模型」，点击「添加供应商」。已有供应商可用「添加入口」接入另一种服务，同一入口下用「添加账号」。
2. 按提示登录或填写 API Key，开启要使用的模型。回到会话，在输入框的模型菜单中选择模型和账号。
3. 打开「插件 → OpenVulcan → 设置」，在组件列表中保持主控开启。模型管理、环境变量和 Vulcan 主题可以分别开关。

## 特色功能

### ⚙️ 供应商与账号

ChatGPT 套餐、OpenAI API 和 Codex 订阅分别管理。会话里可以切换支持当前模型的账号，查看供应商提供的剩余额度。隐藏整个服务入口时，各账号的模型选择会保留。

### 🎙️ 多模态与搜索

到「多模态扩展设置 → 支持列表」查看可用服务。例如，先在服务入口放行语音转写模型，再到「已配置 → 语音转写」启用。Tavily 搜索和抓取可以在 DSH 内置的「网页搜索与获取」里选择。

### 🧠 按会话调整压缩阈值

展开模型设置默认阈值，点击会话底部的用量圈临时切换。新安装提供 200K、256K、272K、373K、500K 和 1M，只显示当前窗口容得下的档位。到达阈值后会在安全时机压缩历史，模型上下文上限保持不变。

### 🔑 限定环境变量的范围

同名变量优先使用会话值，其次是工作区，最后是全局。密钥请在专用弹窗填写。按原名注入只影响 DSH 启动的本地命令和新工具终端，不修改系统或用户环境变量。获授权的进程能读取原值，只向可信任务开放。

### 🎨 Vulcan 工作区

在「设置 → 通用设置」选择主题，从顶栏调整字号、阅读宽度和语言。也可以保留 DSH 原生界面，继续使用模型管理和环境变量。

## 文档与参与

[使用指南](docs/guide.zh-CN.md) · [压缩阈值](docs/context-threshold.md) · [版本验证记录](docs/compatibility.md) · [签名模型清单](https://github.com/OpenVulcan/openvulcan-models)

欢迎提交代码和翻译。通过 [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues) 反馈问题时，请附上 DSH 和插件版本、使用的客户端及复现步骤，并移除密钥和个人信息。

## 许可证

[MIT](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
