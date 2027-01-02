# 在 DSH 中使用 VulcanSkills、CodeKit 和 Vulcan Work

DSH 只需安装 `dsh-openvulcan` 主包。VulcanSkills 是主包内可单独开关的插件，CodeKit 是由它管理的第一个官方原生技能包。安装主包不会安装 CodeKit。[CodeKit 独立仓库](https://github.com/OpenVulcan/vulcanskills-codekit)维护原生内核、语言规则、工具和技能清单。

## 安装 Vulcan Work

在 DSH 桌面端打开「设置 → VulcanSkills → 官方技能」，选择 [Vulcan Work](https://github.com/OpenVulcan/vulcanskills-work) 并点击「安装」。VulcanSkills 从所选下载源获取 `vulcanskills-work`。安装后才注册 `/vulcan-work` 和文档操作，默认通过 `vulcan_skills_call` 按需调用。基础读写使用 DSH 桌面端的工作区 Python。Office 只读预览可以保持关闭。重算、转换和扫描识别依赖会话内的原生 Office 工具。详见[安装条件与文档处理方法](skills-work.md)。

## 安装 CodeKit

1. 如果在同一个 DSH 配置中单独安装了 `vulcanskills`、`@openvulcan/vulcanskills`、旧版运行器 `@openvulcan/vulcan-skills` 或旧版插件 `@openvulcan/dsh-codekit`，请在 DSH 插件页移除对应的独立插件并重启 DSH。检测到独立运行器时，内置管理页会显示冲突的包名。检测到旧 CodeKit 时仅阻止该技能重复注册。已有技能目录保留。
2. 在「插件 → OpenVulcan」启用 VulcanSkills。通过左侧快捷入口或「设置 → VulcanSkills」进入首页。CodeKit 默认显示为「未安装」，打开页面不下载任何技能。点击「安装」查询并校验版本，安装后默认启用。可在「官方技能」里查看同一条记录。
3. 「下载源」默认使用「推荐 · 跟随 DSH」。点击已安装技能右侧的刷新图标检查更新，确认后再更新。更新保留开关、指引和同名工具的设置。CodeKit 包中已包含对应平台的 `rg`，无需另从 GitHub 下载。
4. 「已安装」包含「已启用」和「未启用」。未安装的技能不会出现在上述三项中。展开一行可管理指引、工具与卸载。首次启用 CodeKit 时提供七个显式工具。用户可输入 `/codekit` 加载完整指引。整包设置与单工具覆盖都可恢复为包默认值。停用后撤销工具和指引，卸载还会清除安装记录。正在运行的任务可能依赖旧文件，所以版本目录会保留。

安装和更新时，技能行或「添加技能」表单显示当前阶段和耗时。下载源提供可靠的总大小时，进度条显示下载百分比，否则显示已下载量和动态进度条。下载完成后还会显示校验、解压、保存及刷新工具的进度。

## 下载源与依赖

DSH 选择 npmmirror 时，推荐组合使用下表的国内镜像。也可以统一选择「官方源」或「国内镜像」。使用私有源的 DSH 用户请为需要下载的资源显式选择公共源。

| 资源 | 官方源 | 国内镜像 |
| --- | --- | --- |
| 技能包、pnpm、Node 依赖 | npm | npmmirror |
| Node.js | nodejs.org | npmmirror |
| uv、Python 依赖 | PyPI | 阿里云 PyPI |
| Python | Astral | npmmirror |

展开「分项设置」可分别指定这七类资源的下载源。切换组合时保留分项选择。「恢复推荐」清除分项选择，重新跟随 DSH 并开启自动切源。设置保存在 DSH 主机的 VulcanSkills 目录，仅用于技能，不会修改系统的 npm、pnpm 或 Python 配置。

- 点击「测速」比较各源返回第一批数据的耗时。不可用的源显示为「—」。点击「应用最快源」才会保存选择，两边都不可用时保留原选择。
- 开启自动切源时，下载连接失败或超时将为当前资源尝试另一个公共源一次。进度条会标明资源和切换方向，临时切换不会改写偏好。取消、版本缺失和完整性校验失败直接停止。镜像同步较慢时，可单独切换技能包的来源。
- Node.js 和 Python 技能可展开后点击「准备依赖」查看进度，也可在首次调用时自动准备。工具链和依赖继续使用锁定版本，已安装的技能文件保持原样。

## 添加其他技能

「添加技能」接受 DSH 主机上的技能目录或 npm 格式 `.tgz` 绝对路径，也可输入 `npm:包名@精确版本`。包需含 `vulcan-skill.json`。只安装可信的包。普通 Node.js 和 Python 包在首次调用时按需准备运行环境，可用 [Echo 示例](../tests/fixtures/echo) 的绝对路径试用。已安装目录沿用 `VULCANSKILLS_HOME` 或 DSH 数据目录中的 `vulcan-skills`。

包内可选放置 `assets/skill.png`，建议 192 × 192 像素。只读取包内 PNG，宽高均不超过 512 像素，文件不超过 128 KiB。缺失或不可用时显示通用图标。

## 技能指引与工具

普通技能使用清单的 `guide`，原生技能使用 `registration.guide`。声明 `SKILL.md` 后，启用时保留用户的斜杠命令。指引注册控制 AI 能否在 DSH 技能目录发现和加载它。工具调用方式决定 AI 能否直接看到每个工具的参数。两项分别保存。

| 技能状态 | 自动模式下的 AI 目录 | 工具调用 |
| --- | --- | --- |
| 只有文档 | 提供摘要，按需加载正文 | 无工具 |
| 全部显式 | 省略摘要，用户仍可以手动加载 | 直接调用各工具 |
| 全部隐式或混合 | 提供摘要，指引列出隐式动作 | 显式工具直接调用，隐式动作使用统一入口 |
| 无指引 | 无摘要和斜杠命令 | 仅显式 |
| 停用 | 撤下摘要和命令 | 全部撤下 |

「技能指引注册」默认跟随技能包。作者可在 `SKILL.md` 顶部的 YAML 头部声明 `vulcan-guide: always`，适用于需要 AI 主动查阅操作规范的技能。可选值还有 `auto`（缺省）和 `manual`。用户可按包覆盖为「自动」「始终注册」「仅用户调用」。只要有隐式工具，指引就需对 AI 可见。此时页面提示实际状态，切回全部显式后自动恢复已保存的偏好。「始终注册」提供摘要，正文仍按需加载。

官方短名由宿主清单指定。第三方沿用 `vs-` 命名空间，例如 `openvulcan.echo` 对应 `/vs-openvulcan-echo`。名称过长或冲突时使用带摘要的短名。按 DSH 的作用域和优先级解析同名指引。模式变更会同步刷新工具和指引，已有会话在下一步收到更新后的技能目录。历史消息保持原样。

## 查询与调用隐式动作

存在隐式工具时，统一入口 `vulcan_skills_call` 可用。在缺少 `skill` 工具的极简模式下也能先查询再调用。以下是将 CodeKit 的 `repo_map` 切为隐式后的三个独立请求。

```json
{"operation":"list"}
```

返回当前会话可用的隐式技能、简介和动作名。显式工具继续使用各自的名称。

```json
{"operation":"describe","skill":"codekit","action":"repo_map"}
```

单项查询返回动作的说明和输入参数 Schema。多个动作可用 `actions` 一次查询，或用 `group` 选择第一个下划线前的同名分组。三种选择方式互斥。按名称查询时，任一动作不可见会拒绝整批。分组只列出当前可用的隐式动作。所有查询都不会启动技能进程。

```json
{"operation":"describe","skill":"vulcan-work","actions":["document_inspect","xlsx_edit","document_recalculate"]}
```

```json
{"operation":"describe","skill":"vulcan-work","group":"pptx"}
```

```json
{"operation":"call","skill":"codekit","action":"repo_map","arguments":{}}
```

实际执行仍逐次经过 DSH 权限链和参数校验。为兼容旧会话，省略 `operation` 时按 `call` 校验，旧版带摘要的名称也可用于统一入口。所有查询和调用都检查当前会话的有效指引及工具模式。被同名指引覆盖、切回显式或停用的动作不能通过旧名称执行。

## 原生技能兼容性

安装原生技能时，VulcanSkills 会分别核对运行时版本、技能协议和操作系统。CodeKit 要求 VulcanSkills 0.1.0 或更高版本和协议 1，支持 Windows、macOS、Linux 的 x64 和 ARM64。

原生技能只接受官方清单内的包。离线导入也要与官方版本的摘要一致。如果提示校验失败，请重新下载对应版本的完整归档。普通 Node.js 和 Python 技能使用各自的运行环境。

## 大结果

原生工具和隐式调用共享同一处理逻辑。运行器完成输出校验后，32 KiB 以内的值保留原类型。更大的结果由 DSH 按会话保存全文，调用方收到首尾预览、字节数、位置和读取提示。保存失败会明确报错。运行器原有的单帧 4 MiB 限制仍适用，包括 JSON 封装。

使用本地存储时，调用 `vulcan_skills_read`，传入 `resultId`，从 `offset: 0` 开始按返回的 `nextOffset` 继续，直到其为 `null`。拼接各段 `text` 后再解析 JSON。每段最多 8 KiB，按 UTF-8 字符边界切分。读取编号仅限生成结果的会话使用，插件本次运行保留最近 512 个编号。重启或编号过期后，仍可按 DSH 提供的文件位置和提示读取，文件有效期由 DSH 管理。

## 原生 CodeKit

标准模式直接调用下表工具。PTC 模式使用 DSH 的 `run_code`。目录和文件均相对于会话工作目录，拒绝绝对路径、父目录和符号链接。仅支持本地会话。工具使用当前会话沙箱，每次调用启动独立进程，默认不传递供应商凭据。Windows 上 DSH 可能报告部分隔离。

| 需求 | 工具 | 使用方式 |
| --- | --- | --- |
| 了解仓库 | `vulcan_codekit_repo_map` | `path` 默认为当前目录，用 `max_depth` 控制目录统计深度 |
| 找候选文件 | `vulcan_codekit_ast_tree` | 按目录分组，返回每个文件的声明总数及前 8 个声明摘要 |
| 从文本定位源码 | `vulcan_codekit_rg` | `rg_pattern` 为正则，默认使用 Rust 引擎，需要环视时指定 `regex_engine: "pcre2"`。按字节范围返回最内层所属节点，文件级命中也保留 |
| 查文档目录 | `vulcan_codekit_markdown_menu` | `path` 可按换行分隔文件与目录。默认只查看当前层，`recursive: true` 递归。列出代码围栏外的 1 至 3 级标题 |
| 查看具体声明 | `vulcan_codekit_ast_detail` | `path` 可按换行分隔最多 20 个源文件，`comment: true` 附带简短的前置注释 |
| 读准确源码 | `vulcan_codekit_node_source` | 传入 `path` 与 `node`，或使用 `nodes` 批量读取 |
| 替换函数或方法 | `vulcan_codekit_patch` | 先看节点源码。传入 `path`、`node`、`replacement`，或用 `patches` 提交最多 20 项。替换文本应覆盖整个节点，保留节点范围外的修饰符和缩进 |

树和正则搜索使用 `dir` 指定目录，`extensions` 可按逗号列出扩展名或语言名。默认遵守忽略规则，需要扫描被忽略路径时显式传 `noignore: true`。有 `next` 时将其作为下一次的 `offset`，其他查询参数保持不变。AST 分析单文件上限为 1 MiB，超限或无解析规则的文件仍可提供文本命中。Markdown 目录单文件上限为 8 MiB。

节点 ID 绑定路径、文件版本和 AST 范围。源码变化后重新定位。替换前会在临时目录解析候选内容，核验节点类型和范围，拒绝过期、重叠、定位不明确的变更。此检查不能代替编译和测试。实际文件读写通过 DSH 的 `read` 和 `apply_patch` 执行，沿用工具可见性、审批与文件版本检查。成功后重新读取文件并返回新节点与源码。

所有目标一起预检。宿主按顺序写入，写入阶段发生错误时，已写入的文件可能保留变更，重试前应重新读取。文件末尾换行按 DSH 补丁工具的规则处理。
