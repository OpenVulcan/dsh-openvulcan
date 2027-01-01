<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="84" />

# OpenVulcan for DeepSeek Harness

**在 DSH 桌面端和网页端整理项目、切换模型与账号、查看用量和参考费用，按需安装代码工具。**

[![npm](https://img.shields.io/npm/v/dsh-openvulcan)](https://www.npmjs.com/package/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | **简体中文** | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

[安装与更新](#安装与更新) · [项目分组与主题](#项目分组与主题) · [供应商与账号](#供应商与账号) · [用量统计](#用量统计) · [VulcanSkills](#vulcanskills) · [命令行安装与更新](#命令行安装与更新)

</div>

![Vulcan 暗色工作区，左侧按项目分组，搜索框常驻，右侧会话展示分组方法](docs/screenshots/workspace.png)

*截图来自安装了 OpenVulcan 开发版的 DSH，使用演示数据。npm 已发布版本的功能可能有所不同。*

## 安装与更新

需要 **DSH 0.4.0-rc.1 或更高版本**。

我们已审查 DSH `0.4.0-rc.2` 和 `0.4.1-alpha.1` 的改动。OpenVulcan 0.1.48 已适配 DeepSeek 附加账号授权和多模态文件保存。每次升级都根据上游改动选择受影响的功能进行验证，详见[兼容性记录](docs/compatibility.md)。

在 DSH 中打开「插件 → 添加插件」，将下面的包名粘贴到「包名或地址」。核对发布者和版本后确认安装。

~~~text
dsh-openvulcan
~~~

两个包任选其一。已安装 `@openvulcan/dsh-openvulcan` 的用户可以直接在原包上更新，保留现有设置。

OpenVulcan 是开源插件。你可以直接使用已有的供应商账号，无需注册 OpenVulcan。可用模型、额度和费用由供应商决定。

### 接入第一个模型

1. 打开「设置 → 模型服务 → 供应商与模型」，点击「添加供应商」。已有供应商可用「添加入口」接入另一种服务，同一入口下用「添加账号」。
2. 按提示登录或填写 API Key，开启要使用的模型。回到会话，在输入框的模型菜单中选择模型和账号。

在「插件 → OpenVulcan → 设置」里保持主控开启。模型管理、项目分组、用量统计、归档管理、通知、VulcanSkills、环境变量和 Vulcan 主题都可以单独开关。

在「设置 → 通知」中，可分别开启后台回复完成和失败提醒。点击通知可回到对应会话。每台设备默认关闭通知，开启后默认隐藏会话标题。

## 项目分组与主题

打开「设置 → 项目分组」，选择「按项目分组」。可以先勾选多个工作区，再新建一个组，也可以在侧栏把项目直接拖进分组。常用的项目或整个组都可以置顶。切回原生布局会保留分组和顺序，磁盘上的文件位置不变。

启用 Vulcan 主题后，项目和会话搜索框常驻「新会话」下方。按钮右侧可以调整视图或添加工作区。在「设置 → 通用设置」选择主题，从顶栏调整字号、阅读宽度和语言。也可以保留 DSH 原生界面，继续使用模型管理和环境变量。

左下角齿轮上方的图标直达「模型服务」。会话底栏显示账号用量、轮数和上下文占用。点击右侧 GitHub 图标可打开本仓库。有兼容的 npm 新版本时，点击右下角的更新提示即可进入插件详情页确认更新。

## Git 与变更审查

在会话面板或本地变更工具栏打开「Git 操作」，可以逐个文件暂存或取消暂存、查看差异、提交、切换分支、浏览历史，以及与当前跟踪的上游分支同步。拉取只允许快进合并。选择 AI 生成提交说明后，可以先预览暂存差异，确认后才发送给当前模型。

在「Git 操作 → 刷新设置」调整当前 DSH 配置下所有仓库的刷新频率。本地变化默认每 5 秒最多自动刷新一次。打开 Git 操作或本地审查时，自动 Fetch 默认每 5 分钟检查当前分支的上游，可改间隔或关闭。Fetch 不会合并代码或改动工作区文件。

组件默认接管 DSH 内置的「变更请求与工作树」。在「插件 → OpenVulcan」关闭「Git 与变更审查」会恢复接管前的选择。手动开启官方组件也会交还控制权。在本地界面手动操作 Git 使用本人系统权限，即使会话设为只读也可以提交。AI 工具继续遵守会话权限。[查看设计与验证说明](docs/vulcan-git.md)

## 供应商与账号

模型管理器保留完整目录，**只有启用的对话模型才会出现在 DSH 和使用其模型列表的原生插件里**。先在「入口模型设置」里统一控制该入口下所有账号可用的模型，再按账号单独选择。

ChatGPT 套餐、OpenAI API 和 Codex 订阅分别管理。会话里可以切换支持当前模型的账号，查看供应商提供的剩余额度。隐藏整个服务入口时，各账号的模型选择会保留。

OpenAI API 账号可直接用于生图和语音转写。展开 Codex 或 ChatGPT 模型，可按账号权限选择高速或超高速。默认使用标准速度，提速可能消耗更多额度。

模型目录仅供查看。OpenVulcan 维护的入口会自动加入并启用新增的兼容对话模型。在「入口模型设置」可以关闭不需要的模型，也能按 ID 补充模型，保留原生配置。清单更新会保留手动关闭的选择。OpenDesign 登录成功后才会显示账号卡。

OpenDesign 按每个 API Key 或登录账号的实际权限列出模型。Claude 使用 Anthropic Messages，GPT 使用 OpenAI Responses。图片和视频模型需要在「多模态扩展设置」中手动开启。生成前请核对[套餐权益](https://open-design.ai/zh/model-credits/)，超过活动上限的规格可能消耗旗舰额度。

手动添加模型时，选择协议后可设置「思考级别映射」。已有模型可在账号下展开模型行，或在「入口模型设置」中点击自填模型的 ID，选择「自定义等级」并填写供应商接受的参数值。选择「跟随供应商」可恢复清单中已有的映射。同一服务入口下的所有账号共享模型参数和档位映射，可调用的模型仍取决于各账号的授权。

![OpenAI API 与 Codex 订阅分开管理，账号卡显示演示额度和重置时间](docs/screenshots/accounts.png)

使用 Anthropic Messages 时，可按模型选择思考模式。如果接口拒绝 `thinking.budget_tokens`，将对应模型改为「自适应思考」即可，其他模型的设置不变。

在「模型指纹检测」中选择账号和待测模型。快速模式每个模型发送 1 次请求，标准模式发送 3 次。开始前请核对请求次数，供应商可能按调用计费。

## 用量统计

打开「设置 → 用量统计」，在趋势图和年度热力图之间对照 Token、请求次数与参考费用。点击有记录的日期即可查看当天的请求。明细可按模型、供应商或账号汇总，也可以合并同一服务入口的账号。

「模型定价」每天检查 [OpenVulcan 签名价格目录](https://github.com/OpenVulcan/openvulcan-models/tree/main/pricing) 中的原厂费率更新。点击请求时间可核对服务档位、上下文档位、峰谷时段和缓存费用。模型别名可以在「定价匹配」里手动指定参考模型或自定义单价。未计价请求单独标出，费用按当前参考价估算，实际扣费以供应商账单为准。[统计与定价说明](docs/guide.zh-CN.md#用量统计)

会话运行时会增量记录用量，遇到缺失记录时再补读，避免每轮都重新读取完整会话。

在「设置 → 归档管理」里按项目筛选、批量恢复或彻底删除会话。删除前会列出受影响的关联会话。用量独立保存，默认永久保留。可在「用量统计 → 数据管理」手动清理指定日期之前的记录，保留当天。[查看说明](docs/guide.zh-CN.md#归档管理)

![DSH 用量概览中的 Token 趋势、年度热力图和最近请求](docs/screenshots/usage-zh.png)

## Bots 与记忆

点击「新会话」下方的 **Bots** 打开工作窗口，可在窗口设置中把入口移到顶部。窗口支持拖动、缩放、最大化，按 Esc 或点击 × 可收起为状态小窗，展开后可直接进入各助手会话。在设置中把 × 改为隐藏后，标题栏会单独显示最小化按钮。主助手默认使用 DSH 模型，成员、群聊、项目授权、自动化和高级编排均在窗口内管理。

「设置 → 记忆」独立管理 Markdown 用户画像、全局与项目记忆，自动提炼默认关闭。通过「用量统计」总览按来源筛选 Bots 或记忆服务。[使用与权限说明](docs/collaboration.md)

## VulcanSkills

主包内置技能管理器。在「设置 → VulcanSkills → 官方技能」安装 [CodeKit](https://github.com/OpenVulcan/vulcanskills-codekit)，就能在本地检索代码。在会话中输入 `/codekit` 加载指引，然后让 AI 梳理仓库结构或查看某个文件的语法树。

处理本地文档时，在 DSH 桌面端的「官方技能」中安装 [Vulcan Work](https://github.com/OpenVulcan/vulcanskills-work)。输入 `/vulcan-work`，即可让 AI 填写 PDF 表单、核对 Excel 公式或编辑 Word 和 PowerPoint 文件。Work 和 CodeKit 均按需安装，可分别更新。

展开技能可以逐个设置工具的调用方式。例如，把 `repo_map` 设为显式工具，AI 就能直接调用。把 `ast_tree` 设为隐式动作后，AI 会通过 `vulcan_skills_call` 按需查询和调用。结果过长时先预览首尾内容，全文可分页读取。

![VulcanSkills 中的 CodeKit，六个显式工具和一个隐式动作](docs/screenshots/vulcanskills.png)

「添加技能」还支持 DSH 主机上的技能目录、`.tgz` 归档和指定版本的 `npm:包名@版本号`。请只安装可信来源的技能。

## 多模态与搜索

在 OpenDesign 账号下展开对话模型，可按需打开 PDF、MP4 或音频附件直传。各项默认关闭，仅在账号有权限且对应协议通过内容验证时显示。每条消息直传附件合计最多 16 MiB，内容直接发送给所选模型。语音转写和调用外部模型听音可单独设置。

图像生成、语音转写和网页搜索可以分别指定供应商，会话继续使用原来的对话模型。

在「多模态扩展设置 → 可使用」中，勾选模型或将其设为默认后，AI 才能调用。新增模型默认关闭，每类可多选，同一模型可切换账号。搜索和抓取沿用 DSH 的服务选择。AI 加载 `openvulcan-video-gen` 等专用技能时，会自动获取该类已选模型和默认项。用 `openvulcan-media-list` 可查看全部选择。

![在多模态扩展设置中选择 Tavily 作为 DSH 网页搜索服务](docs/screenshots/multimodal.png)

### 百炼 Token Plan

视频生成可选 HappyWan 和万相 3.0，图片生成可选 Qwen Image 3.0 Pro 和万相 2.7，语音转写与合成可用 Qwen Audio。

![百炼 Token Plan 的视频模型可多选，HappyWan 设为默认](docs/screenshots/token-plan.png)

### 基元律动

在「供应商与模型」添加基元律动 API Key，同一账号即可使用对话、图片和视频模型。在「多模态扩展设置」里，图片可选 Qwen Image 或万相，视频可选 HappyWan 或 Wan 3.0。标注 Testing 的模型以账号实际权限为准。

![基元律动账号下的对话模型、图片和视频工具](docs/screenshots/tokenrhythm.png)

## 按会话调整压缩阈值

例如，模型的上下文窗口是 **1M**，点击用量圈为本会话选择 **500K**。用量达到 500K 后，DSH 会在下一个安全时机压缩历史，模型的上下文上限仍为 1M。每个模型可设置默认值，快捷菜单只显示不超过当前上限的预设和自定义档位。

![上下文窗口为 1M，当前会话的压缩阈值为 500K](docs/screenshots/compaction.png)

## 限定环境变量的范围

同名变量优先使用会话值，其次是工作区，最后是全局。密钥请在专用弹窗填写。按原名注入只影响 DSH 启动的本地命令和新工具终端，不修改系统或用户环境变量。获授权的进程能读取原值，只向可信任务开放。

![全局、工作区和会话三级变量，密钥值隐藏，支持复制 MCP 引用](docs/screenshots/environment.png)

## 命令行安装与更新

桌面端和网页端的插件配置相互独立。选择你使用的客户端，更新时重复对应命令即可。

### Desktop

完全退出桌面端，用它随附的 DSH 命令行工具安装，然后重新打开应用。

~~~sh
dsh plugin --profile desktop add "dsh-openvulcan@latest"
~~~

### Web

先停止正在运行的 DSH Web 服务，再安装并启动。

~~~sh
dsh plugin --profile web add dsh-openvulcan
dsh web
~~~

也可以选择从 GitHub 安装，启动 Web 服务前运行以下命令。

~~~sh
dsh plugin --profile web add github:OpenVulcan/dsh-openvulcan
~~~

仓库根目录是 DSH 插件包，安装时从 npm 获取同版本的 `@openvulcan/dsh-openvulcan` 运行模块，与 npm 安装共用插件 ID。要体验尚未发布的源码改动，请先[构建本地安装包](docs/guide.zh-CN.md#结构与验证)。

## 文档与参与

[使用指南](docs/guide.zh-CN.md) · [VulcanSkills 与 CodeKit](docs/codekit-and-skills.md) · [压缩阈值](docs/context-threshold.md) · [版本验证记录](docs/compatibility.md) · [签名模型清单](https://github.com/OpenVulcan/openvulcan-models)

欢迎提交代码和翻译。通过 [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues) 反馈问题时，请附上 DSH 和插件版本、使用的客户端及复现步骤，并移除密钥和个人信息。

## 许可证

[MIT](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
