# dsh-openvulcan

DeepSeek Harness 的独立插件。第一阶段提供模型管理页和本地模拟 Provider，沿用 Harness 的模型选择、会话和设置服务。无需 OpenVulcan 账号或 API Key，尚未接入 ChatGPT 登录、真实推理或技能系统。

## 安装与试用

适用于 Web 配置的 0.3.0-rc.1 至 rc.5，以及 0.4.0-alpha.1、alpha.2。安装前退出对应的 Harness 实例。在安装包所在目录执行以下命令，路径用实际保存位置替换。

~~~powershell
dsh plugin --profile web add "file:D:/openvulcan/dsh-openvulcan/dist/openvulcan-dsh-openvulcan-0.1.0.tgz"
dsh web
~~~

1. 打开「设置 → OpenVulcan」，按需启用模型。默认两项均启用，设置只作用于当前配置。
2. 在输入框的原生模型选择器中找到 OpenVulcan Mock。已选择其他模型时，先展开「模型」子菜单。
3. 选择 Mock Echo 后发送一段文字，检查回显。选择 Mock Count 后发送 A火🌋，结果应为 3，按 Unicode 码点计数。

两个模型仅处理文本，在本机生成模拟回复。它们不会请求模型服务、读取密钥或执行工具。Harness 仍按自身设置保存会话。关闭模型后，原有选择不会自动切换，发送前请重新选择可用模型。

卸载前建议将默认模型切换到其他供应商，并把测试模型的开关恢复为默认值。Harness 会保留用户主动设置的默认模型和配置覆盖项。退出 Web 实例后执行以下命令。

~~~powershell
dsh plugin --profile web remove @openvulcan/dsh-openvulcan
~~~

## 结构

- packages/core 负责供应商和模型标识、目录校验、启用状态。
- packages/harness 封装宿主设置读取、按字段提交、版本冲突处理。
- packages/provider-mock 实现原生 LlmAdapter 和两个离线模型。
- packages/model-manager 提供中英文设置页和模型开关。
- packages/openvulcan 装配宿主模块与 Web 模块，生成一个可安装的 Cordis bundle。运行时使用宿主提供的 LLM、Schema 和 React。

## 开发与回归

使用 Harness 支持的 Node.js 版本（本次为 24.22.3）、pnpm 12.16.1 和 npm。在仓库根目录运行以下命令。

~~~sh
pnpm install --frozen-lockfile
pnpm test
pnpm pack:dsh
pnpm exec playwright-core install chromium
pnpm test:matrix
~~~

打包会先运行类型检查，安装包输出到 dist。矩阵脚本首次运行会用 npm 将七个固定版本分别安装到 .matrix。每次运行都新建临时配置，使用回环地址和随机端口启动 Web，通过 Chromium 检查安装、模型开关、原生选择、两种回复、重启恢复及卸载。结果和截图位于对应的 .matrix/run-* 目录。可通过 MATRIX_NODE 指向兼容的 Node 可执行文件，或通过 node scripts/matrix.mjs 0.3.0-rc.1 单测一个版本。
