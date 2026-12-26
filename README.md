# dsh-openvulcan

DeepSeek Harness 独立插件。0.1.10 支持 ChatGPT 套餐在推理和工具调用过程中进行服务端压缩。插件将 ChatGPT 套餐登录、原生供应商的可用模型和两个本地模拟模型整合到 Harness 的「设置 → 模型」。无需 OpenVulcan 账号。

## 安装或升级

支持 0.3.0-rc.1 至 0.3.0-rc.5、0.4.0-alpha.1 和 0.4.0-alpha.2 的 Web 配置。先退出当前 Web 实例，使用插件归档的实际路径。0.1.0 至 0.1.9 用户可在原配置上安装新版。

~~~powershell
dsh plugin --profile web add "file:D:/openvulcan/dsh-openvulcan/dist/openvulcan-dsh-openvulcan-0.1.10.tgz"
dsh web
~~~

使用 Windows Desktop 时，请退出应用，用随附的 CLI 执行安装命令，将上面的 `--profile web` 改成 `--profile desktop`，然后重新打开 Desktop。两个配置相互独立。

## OpenAI 生图与编辑

在 DSH 的「设置 → 模型」配置原生 OpenAI 官方 API Key，也可使用宿主已配置的 `OPENAI_API_KEY`。图像调用单独消耗 OpenAI API 额度。仅登录 ChatGPT 套餐或 Codex 不会启用此技能。自定义中转地址、额外请求头和 OAuth 授权不用于图像请求。

1. 打开「设置 → 模型 → 多模态管理」，展开已配置的供应商，开启所需的图片模型。首次升级和以后新增的模型默认关闭。在可写工作区的普通会话中要求生成图片或编辑已有图片。图片模型不进入对话选择器。
2. `openvulcan-image-gen` 技能按当前配置和签名清单提供。模型通过 `vulcan_tools_call` 查询帮助和执行操作。帮助只列出已开启的型号和参数。关闭后旧会话直接传模型 ID 也无法使用。配置检查只确认本机凭据状态，实际授权由 API 账号决定。
3. 完全权限下，生图和编辑会直接调用付费 API，编辑时会上传指定的图片。普通工作区权限下，每次执行前会显示 DSH 审批卡，请核对模型、上传文件及输出位置。计划模式不执行生图和编辑。生成或编辑后工具返回文件名、尺寸、字节数和上游提供的用量，对话历史不包含图片原始数据。

工具结果保留 `usage` 及文本和图片 token 拆分，并用发起调用时的签名清单费率给出 `cost.total_usd` 和三项分摊。费率单位为美元 / 百万 token，`price_date` 为价格核对日期。金额按 API 实际返回的用量估算，仅含图片调用，未计入对话模型费用、折扣或抵扣。费率或必要明细缺失、计数矛盾时返回 `cost: null` 及 `cost_unavailable_reason`，不会丢弃生成的图片或重新请求。

~~~json
{"name":"image_gen","type":"help","params":{}}
~~~

~~~json
{"name":"image_gen","type":"run","params":{"action":"generate","model":"gpt-image-2.6-sunburst","prompt":"A ceramic teapot on a linen cloth","size":"1024x1024","output":"art/teapot.png"}}
~~~

~~~json
{"name":"image_gen","type":"run","params":{"action":"edit","model":"gpt-image-2.6-flare","images":["art/teapot.png"],"prompt":"Change the glaze to jade green","output":"art/jade.png"}}
~~~

首版每次生成一张 PNG、JPEG 或 WebP。输入和输出均使用本地会话工作目录下的相对路径，禁止覆盖已有文件、跟随符号链接或使用远端执行主机。按顺序提供目标图和参考图。可选的 `mask` 或 `markup` 使用与第一张图尺寸一致、含透明区域的 PNG，二者互斥。每个模型支持的字段和文件上限可用 `help` 加 `params.model` 查询。输入图由 DSH 解码和规范化，再转换为 Images API 请求。超限、拒绝审批或响应异常均返回工具错误，未确认结果的付费请求不可直接重试。

## 模型目录与更新

在「设置 → 模型 → 模型目录」查看供应商、清单接口版本和每个模型的推荐窗口与上限。清单是 OpenVulcan 的数据插件，DSH 只安装一个主插件。当前随包提供 OpenAI 的 ChatGPT 套餐和独立的图像能力，清单接口为 3。标为 1+ 的清单支持接口 1 及以上版本。要求更高接口的版本不会覆盖本地兼容版。

- 启动时在后台从 npm 公共仓库检查已安装清单。点击「下载更新」可手动更新，或用「安装清单」获取新增的兼容供应商。网络故障时继续使用已验证的数据。
- 离线时，使用「导入清单文件」选择发布包中的签名 JSON。程序验证内置公钥、目录、版本和供应商文件摘要后再启用。供应商清单不能引入脚本或更换登录地址。
- npm 发布后也可运行 `npx @openvulcan/models@latest list`、`check` 或 `update openai`。将 `DSH_HOME` 指向同一配置根目录，默认是 `~/.dsh`。重新进入模型目录即可读取缓存。主插件不运行 npx，也不使用账号凭据请求 npm。
- 关联到 Harness 自带供应商的清单只在点击添加或补充配置时写入原生模型设置。独立接入的模型须同时满足账号授权和当前宿主适配器支持范围。更新不会主动切换默认模型、登录账号或固定窗口档位。

## 模型管理

- 打开「设置 → 模型」。顶部模型库使用 Harness 的 `settings.models.footer` 扩展位，保留原页面和首次配置引导。通过供应商、名称或模型 ID 查找模型，展开可用模型查看适配器声明的上下文窗口、输出限制和输入类型。没有声明的字段不展示。
- 选择思考等级并点击「设为默认」，将路由和思考等级一起写入 Harness 默认模型设置。未指定模型的新会话会沿用该设置，已选定模型的会话保留原选择。随后在原生选择器中切换并发送消息仍遵循 Harness 的默认模型更新规则。
- ChatGPT 和本地模拟模型可逐项控制在选择器内的可见性。隐藏默认模型不会替你改选另一个模型。原生供应商的模型、密钥、协议和辅助模型继续在下方原生区域配置，点击「供应商设置」可跳转。插件不会复制原生供应商的密钥。

## ChatGPT 上下文窗口

展开可用的 ChatGPT 模型，在「窗口大小」中选择档位。默认跟随[账号模型目录](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)的 `context_window`。可选档位包含 272K、375K、500K、1M 和账号声明的上限，高于 `max_context_window` 的选项不可用。1M 表示 1,000,000 tokens。只返回推荐值时不扩大窗口，只返回上限时使用该上限。两者都缺失时使用已验证的套餐清单窗口。

设置按当前 Harness 配置和模型保存。切回「跟随套餐推荐」后，刷新模型将采用最新值。手动选择超过新账号的限制时按新上限运行，并保留原选择供用户调整。窗口值供 Harness 计算请求预算和自动压缩，缩小窗口可能导致下一次请求触发压缩。插件不会额外扣除 Codex 的预留比例，也不会向 Responses 请求添加窗口参数。

## ChatGPT 套餐远端压缩

ChatGPT 套餐的每个 `/v1/responses` 请求都启用 [context_management](https://developers.openai.com/api/docs/guides/compaction/)，保持流式响应和 `store: false`。工具回传和使用该套餐的子代理都适用。其他供应商沿用原有策略。

- 初始阈值在宿主默认压力线前留出窗口的 10%。例如 272K 窗口下为 212,032。高级配置可在 `openvulcan-models` 的 `config.compactThreshold` 设置较低的初始 token 数，默认 0 表示自动。长用户消息可能在压缩后仍占用大量上下文。收到压缩项后，插件会根据该次输入用量适当提高后续阈值，保留宿主的安全余量。
- 只采用已提交回复中的最后一个压缩项及其后续输出。插件在下一步预算检查前或本轮结束时，通过宿主压缩事务替换已覆盖的输入，保留其后的工具结果、插队消息和子代理回流。界面先按历史变化估算，下一次实际用量返回后校准。累计消耗不扣减，也不重复计入摘要调用。
- 原始历史保留在会话日志。加密项只在同一 ChatGPT 账号下回放。普通回复没有单独的文字摘要，切换账号或供应商时只能使用有限的对话摘录及其后续消息，重要信息建议另行保留。
- 可以在空闲时输入 `/compact`。宿主的预算保护、模型切换和超限恢复仍有效。宿主发起的摘要请求继续保存文字摘要，配置了独立摘要模型时由该模型处理。
- 恢复会话需保留完整的 Harness 会话记录。分享或导出日志前请检查其中的用户消息、工具输出和压缩记录。旧版会话仍可使用原摘要，下次压缩时自动采用新流程。

## ChatGPT 套餐

1. 打开「设置 → 模型」，点击「使用 ChatGPT 登录」。浏览器拦截弹窗时，点击「打开登录页面」。在运行 Harness 的同一台电脑上完成 OpenAI 授权。链接五分钟内有效。
2. 返回设置页，确认账号和可用模型。模型清单按账号返回的可见顺序排列，只展示清单内且宿主 pi-ai 已支持的 Responses 对话模型。开关实时影响模型列表，修改会保留在当前配置中。
3. 在对话输入框打开原生模型选择器，选择 ChatGPT 下的模型。已选过其他模型时，先展开「模型」子菜单。登录本身不改变当前会话的模型。实际调用消耗该账号的 ChatGPT 套餐额度。
4. 权限变化后可点击「刷新模型」或「重新授权」。同一时间启用一个账号。断开后会清除令牌，保留本机注册关系。再次登录时选择已保存的账号，或选择「注册其他账号授权」添加新账号。同邮箱的不同注册可通过后缀区分。断开后若无法确认远端撤销，请在 ChatGPT 设置中检查授权。

模型不可见时检查套餐授权、网络和宿主提供的模型能力。浏览器需要能访问宿主回环地址 127.0.0.1。通过局域网在另一台设备上打开 Web 页不会自动转发登录回调。

## 认证和推理边界

- 使用 OpenAI [开放源码应用登录流程](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)。使用稳定的随机安装 UUID、回环回调、PKCE 和 OIDC 校验，登录和刷新使用 Harness 凭据服务的独立记录。保护好 Harness 用户目录，勿分享凭据文件。
- [账号模型目录和流式推理](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)使用 api.openai.com/v1/models 和 api.openai.com/v1/responses，禁用服务端存储。插件不导入 Codex 凭据，不读取 OpenAI API Key，也不在授权失败时切换线路。
- 插件沿用宿主对话、工具回放、附件和历史存储。会话标识进入请求缓存键，同一账号、模型、会话和用户回合内复用服务端返回的路由状态。服务端决定是否命中缓存。
- OpenVulcan Mock 在本机处理文本，不访问模型服务。Mock Echo 回显最近的用户输入，Mock Count 按 Unicode 码点计数。可在同一页面关闭模拟模型。

卸载前请切换到其他可用模型、恢复模型开关和窗口默认值并断开 ChatGPT 连接。Harness 会保留用户主动设置的默认模型、配置覆盖项及未移除的凭据。断开连接后仍会保留安装 UUID 及已注册账号的身份映射。退出 Web 实例后执行以下命令。

~~~powershell
dsh plugin --profile web remove @openvulcan/dsh-openvulcan
~~~

## 结构与验证

- packages/core 和 packages/harness 负责模型标识、可见性和配置版本冲突。
- packages/provider-chatgpt 实现授权、凭据轮换和目录发现，复用 Harness 的 PiAiAdapter。
- packages/provider-mock 提供两个离线模型。
- packages/model-manager 提供原生模型页的中英文模型库。packages/openvulcan 将宿主和 Web 模块装配为一个 Cordis bundle。

开发环境使用 Harness 支持的 Node.js（本次 24.22.3）、pnpm 12.16.1 和 npm。在仓库根目录执行以下命令。

~~~sh
pnpm install --frozen-lockfile
pnpm test
pnpm pack:dsh
pnpm exec playwright-core install chromium
pnpm test:matrix
~~~

产物在 dist。矩阵脚本会将七版 Harness 分别安装到 .matrix，在系统临时目录新建隔离配置，通过 Chromium 测试实际安装包和原生界面。测试进程为 OAuth 和推理提供本地模拟响应，签名、回调、凭据持久化、网络请求组装和流式解析都由真实代码执行。测试服务不进入安装包，不需要真实账号。测试结果、请求结构摘要和截图保存在脚本输出的临时路径。可用 MATRIX_NODE 指向兼容的 Node 可执行文件，或用 node scripts/matrix.mjs 0.3.0-rc.1 测试指定版本。
