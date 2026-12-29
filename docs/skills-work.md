# 在 OpenVulcan 中验证 Vulcan Work

[Vulcan Work](https://github.com/OpenVulcan/vulcanskills-work) 适用于 DSH 桌面端。请在「设置 → VulcanSkills → 官方技能」中点击「安装」，从所选下载源获取 `vulcanskills-work`。安装后可以在会话中输入 `/vulcan-work`。VulcanSkills 管理技能更新、启用状态、指引和动作。

## 依赖与权限

| 操作 | 会话条件 |
| --- | --- |
| 安装、启用、查看指引 | 只需启用 OpenVulcan 的 VulcanSkills，不要求先开启 Office 只读预览 |
| 结构化读写 | 本地工作区和 DSH 桌面端的 `load_workspace_dependencies`，Python 库版本满足技能清单 |
| `document_convert`、`document_recalculate`、`xlsx_recalculate`、`pptx_export_preview` | 标准或 PTC 模式、原生 `office` 技能及相应的文档工具和 Office Kit |
| `document_render` | 原生渲染工具、支持图片输入的模型和本地附件。按需保存单张或一组 PNG，保留页码、工作表和缺失字体提示 |
| `pdf_ocr_pages` | 原生渲染工具、支持图片输入的模型、本地附件和识别语言包。Windows 使用系统 OCR，其他系统需安装 Tesseract |

向模型描述任务或输入 `/vulcan-work`。模型加载 Work 指引时，插件尝试联动 DSH 自带的 `office`。直接调用依赖 Office 的动作也会按需激活。如果本步工具声明已经固定，下一步再调用。原生工具仍经当前会话的权限检查。停用或卸载 Work 不会关闭 Office，插件也不会修改系统 Python、下载备用运行时或改变用户的预览开关。

## 任务处理

通过 `vulcan_skills_call` 查询参数和执行动作时都要指定 `skill`。例如 `{"operation":"describe","skill":"vulcan-work","actions":["xlsx_list_sheets","xlsx_read_ranges"]}`。

多份工作簿先用 `xlsx_list_sheets` 的 `paths` 参数一次获取各文件的表名。每份结果独立分页，有后续时按该文件的 `path` 和 `start_sheet` 继续。按文件分配选区，重算后将输入、结果、合计和可编辑状态放在同一批次核对。已经覆盖的选区在该批次内复用，后续请求重新打开文件。

有多份成品时，最后一次写入直接使用交付路径。所有成品写完后一次调用 `document_readback` 回读尚未核对的文件，省去逐个复查。Word 原生表格会报告行数、已声明的网格列数和一致的每行单元格数。表格指定输入和结果选区，Word 按正文块读取，PDF 表单只需指定 `include_values: true`，通过 `fields` 中的 `value` 和 `read_only` 核对值与可编辑性。正文提取无法核对表单值。仅查正文时指定 `start_page` 和 `end_page`。两者都需要时在同一项中填写三个参数，复用同一次文件读取。页码只限制正文范围，表单仍按整份文档分页。结合页码传 `include_values: false` 可同时获取字段元数据和正文。仅转换并核验标题时直接检查成品，按需对照原文。逐份比对实际数据，仅对失败、未覆盖、被截断或已变更的内容补查。每次调用重新读取文件。官方 Work 按序列化字节数分页，DSH 在同一次工具调用中按原文件顺序接续并保存完整结果。损坏文件单独报告，单份结果超限时需缩小选区。

可在本地运行 `node scripts/work-metrics.mjs <session.v4.jsonl.zstd>` 检查标准模式中通过 `vulcan_skills_call` 发起的 Excel 读取。批量回读按实际请求的工作簿逐份计数。输出包含尝试次数、成功次数、成功读取的选区数、重复选区、参数完全相同的结构化读取和单独统计的 Work 重复渲染，以及失败或无法从日志确认结果的序号。重复按相同路径、工作表、规范化的 A1 区域和文本偏移统计。PDF 混合回读成功后，字段和正文分别参与重复检查，失败时只计一份文件。`failureCounts` 分别统计读取工具报错次数、批内单项失败次数和没有后续同参数成功记录的失败项数。混合请求需要两部分都补查成功才算恢复，结果未知不计入失败。脚本能识别不同批次中的相同选区，不推断文件是否已修改，也不把部分重叠算作重复。

按需[批量查询动作](codekit-and-skills.md)，通过 `document_inspect` 分页确认批注、工作表实际使用范围、隐藏页、备注、PDF 文本层和表单。对同一份文件的多处修改优先使用 `docx_edit`、`xlsx_edit` 或 `pptx_edit`，全部校验成功后只写一份副本。重算后分别核对公式与缓存。新建文档及追加幻灯片可选 `report` 样式。

原生转换和重算仍由 DSH 执行，Work 负责将结果独占写入指定的 `output_path`。渲染默认在会话中返回图片。需要文件时，用 `output_path` 保存单张 PNG 或用 `output_dir` 批量导出。只有宿主权限链最终返回的图片可传给会话和 OCR。

当用户先加载内置 Office 时，当前会话若可调用官方 Work 的隐式动作，首次加载会附带一次简短提示。Work 主动联动 Office、远程工作区、同名技能覆盖和受限工具不会触发该提示。原生 Office 保留原有入口。

批量核对同一工作簿时使用 `xlsx_read_ranges`。合并后需按字段值定位表单时，可在 `pdf_compose` 明确请求 `include_values`，从返回映射读取目标字段名。只读查询不会跨调用缓存文件内容。单选区、多选区和成品回读共享分批逻辑。每批最多 100 格，每个工作簿每次最多 1,000 格，空白和重叠都计入。工作簿只打开一份快照，按请求顺序返回结果。

合并后还需填表、编辑后还需重算时，分别为 `pdf_compose` 和 `xlsx_edit` 指定 `intermediate: true`，省略 `output_path`。直接把返回的路径交给后续填表或重算动作。Work 在当前工作区根目录生成独立文件。只有同一 Agent 和同一版本的官方 Work 完成后续写入，才会在技能进程内清理身份和内容都未变化的中间稿。失败可重试。重算丢失分组公式时保留编辑稿。清理前先隔离并复核文件，若遇到并发保存则保留新文件，必要时从 `recovery_path` 找到隔离稿。会话结束、进程退出或文件被修改时可能保留中间稿，不扫描或批量删除工作区文件。

## 验证正式包

在仓库根目录执行，使用已安装的开发依赖、`.matrix` 中的 DSH 基线和桌面端运行环境。以下命令在隔离配置中从 npm 安装 Work，并分别验证启用和禁用 Office 的行为。

```powershell
$env:DSH_PRIMARY_RUNTIME = 'D:\developer\DeepSeek Harness\resources\runtime\primary-runtime'
pnpm pack:dsh
$package = Get-Content packages/openvulcan/package.json -Raw | ConvertFrom-Json
$tgz = "dist/$($package.name)-$($package.version).tgz"
node scripts/check-work.mjs $tgz ../vulcanskills-work/tests/fixtures --online
node scripts/check-work.mjs $tgz ../vulcanskills-work/tests/fixtures --online --without-office
```

## 本地包验证

以下命令在本仓库根目录运行，要求 Node.js 24.5 或更新版本、已安装各仓库开发依赖及 `.matrix` 中的 DSH 基线。将桌面端路径替换为实际安装目录。此流程使用本地构建的运行时和 Work 离线归档进行联合验证，不修改正式包的依赖锁或下载源。

```powershell
$env:DSH_PRIMARY_RUNTIME = 'D:\developer\DeepSeek Harness\resources\runtime\primary-runtime'
$env:OV_SKILLS_DIR = (Resolve-Path ../vulcanskills-work).Path + '/dist'
$env:OV_SKILLS_ONLY = 'openvulcan.work'
npm --prefix ../vulcanskills-work test
npm --prefix ../vulcanskills-work run build
npm --prefix ../vulcan-skills test
npm --prefix ../vulcan-skills run pack:both
$version = (Get-Content ../vulcan-skills/package.json -Raw | ConvertFrom-Json).version
$preview = New-Item -ItemType Directory -Force -Path ../vulcan-skills/dist/work-preview
tar -xzf "../vulcan-skills/dist/vulcanskills-$version.tgz" -C $preview.FullName
$env:OV_SKILLS_RUNTIME = Join-Path $preview.FullName 'package'
pnpm check
node --import ./scripts/local-skills-runtime.mjs scripts/build.mjs
node --import ./scripts/local-skills-runtime.mjs scripts/pack.mjs --local
node --import ./scripts/local-skills-runtime.mjs --import tsx --test --test-concurrency=4 tests/*.test.ts tests/*.test.mjs
$package = Get-Content packages/openvulcan/package.json -Raw | ConvertFrom-Json
$tgz = "dist/local/embedded/$($package.name)-$($package.version).tgz"
node --import ./scripts/local-skills-runtime.mjs scripts/check-work.mjs $tgz ../vulcanskills-work/tests/fixtures
node --import ./scripts/local-skills-runtime.mjs scripts/check-work.mjs $tgz ../vulcanskills-work/tests/fixtures --without-office
```

探针使用临时 Web 配置和桌面端的真实依赖目录，通过 DSH 加载已打包的 OpenVulcan。第一次验证标准与 PTC 模式、权限拒绝、产物读回、Windows OCR、启停与卸载。第二次停用原生 Office 技能，验证基础读写仍然可用，重算会明确失败。两次都不启动 Office 只读预览。测试模型只声明图片输入能力，不向模型发送文档。探针成功后删除本次隔离配置，失败时保留目录以便诊断。
