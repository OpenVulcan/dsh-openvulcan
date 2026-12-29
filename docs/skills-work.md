# 在 OpenVulcan 中验证 Vulcan Work

[Vulcan Work](https://github.com/OpenVulcan/vulcanskills-work) 只提供 DSH 桌面适配版。VulcanSkills 管理它的安装、启用、指引和动作。主包不自动安装 Work。验证版提供离线归档，在「设置 → VulcanSkills → 官方技能」点击安装后才生效。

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

按需[批量查询动作](codekit-and-skills.md)，通过 `document_inspect` 分页确认批注、工作表实际使用范围、隐藏页、备注、PDF 文本层和表单。对同一份文件的多处修改优先使用 `docx_edit`、`xlsx_edit` 或 `pptx_edit`，全部校验成功后只写一份副本。重算后分别核对公式与缓存。新建文档及追加幻灯片可选 `report` 样式。

原生转换和重算仍由 DSH 执行，Work 负责将结果独占写入指定的 `output_path`。渲染默认在会话中返回图片。需要文件时，用 `output_path` 保存单张 PNG 或用 `output_dir` 批量导出。只有宿主权限链最终返回的图片可传给会话和 OCR。

当用户先加载内置 Office 时，当前会话若可调用官方 Work 的隐式动作，首次加载会附带一次简短提示。Work 主动联动 Office、远程工作区、同名技能覆盖和受限工具不会触发该提示。原生 Office 保留原有入口。

批量核对同一工作簿时使用 `xlsx_read_ranges`。合并后需按字段值定位表单时，可在 `pdf_compose` 明确请求 `include_values`，从返回映射读取目标字段名。只读查询不会跨调用缓存文件内容。

## 本地包验证

以下命令在本仓库根目录运行，要求 Node.js 24.5 或更新版本、已安装各仓库开发依赖及 `.matrix` 中的 DSH 基线。将桌面端路径替换为实际安装目录。此流程只对指定命令使用本地打包的运行时，不修改线上依赖锁或下载源。发布前需要在主包中更新到包含脚本协议 1.1 的正式库版本。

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
