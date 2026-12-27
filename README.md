<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="104" />

# OpenVulcan for DeepSeek Harness

**Switch models and accounts, then pick the right tools for each task in DeepSeek Harness**

Multiple accounts · Multimodal tools · Context compaction · Environment variables · Vulcan themes

[![npm](https://img.shields.io/npm/v/%40openvulcan%2Fdsh-openvulcan)](https://www.npmjs.com/package/@openvulcan/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

**English** | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

</div>

---

## About

OpenVulcan is an open-source plugin for DeepSeek Harness (DSH) on desktop and web. Use one account for coding and another for transcription, all in the same workspace. Sign in with your provider or supply an API key. No OpenVulcan account is required. Your provider determines model access, quotas and pricing.

## Install or update

Requires **DSH 0.4.0-rc.1 or later**.

In DSH, open **Plugins → Add plugin**. Paste the package name below, check the publisher and version, then confirm the installation.

~~~text
@openvulcan/dsh-openvulcan
~~~

### Command line

Desktop and Web use separate plugin profiles. Choose your client below and repeat its install command to update.

#### Desktop

Quit the app, run this command with the DSH CLI bundled with Desktop, then reopen the app.

~~~sh
dsh plugin --profile desktop add "@openvulcan/dsh-openvulcan@latest"
~~~

#### Web

Stop the running DSH web server, then install the plugin and restart the server.

~~~sh
dsh plugin --profile web add "@openvulcan/dsh-openvulcan@latest"
dsh web
~~~

## Connect your first model

1. Open **Settings → Models → Model library → Add provider**. For an existing provider, use **Add entry** for a different service or **Add account** for another login on the same service.
2. Sign in or enter an API key. Enable a model, then choose it and the account from the model menu in the chat composer.
3. Open **Plugins → OpenVulcan → Settings** and leave the main component enabled under **Components**. You can toggle model management, environment variables and the Vulcan theme independently.

## Highlights

### ⚙️ Providers and accounts

Manage ChatGPT plans, OpenAI API access and Codex subscriptions separately. Switch between compatible accounts in chat and check remaining quota where available. Hiding a service preserves each account’s model choices.

### 🎙️ Multimodal tools and search

Browse **Multimodal models → Supported**. For transcription, allow a model on its service entry, then enable it for transcription under **Configured**. Tavily Search and Extract are available through DSH’s built-in web search and fetch settings.

### 🧠 Context compaction

Set a default per model or click the context ring to override it for one chat. New installs offer 200K, 256K, 272K, 373K, 500K and 1M. Only presets that fit the model’s window appear. Reaching the threshold triggers compaction at a safe point without changing the context limit.

### 🔑 Scoped environment variables

Session values override workspace values, which override global ones. Enter secrets in the dedicated dialog. Original-name injection applies only to local commands and new tool terminals launched by DSH. Your system and user environment stay unchanged. Only grant access to trusted processes, which can read the original value.

### 🎨 Vulcan workspace

Pick a theme in **Settings → General** and adjust text size, reading width and language from the top bar. You can also keep the native DSH interface and use the other components.

## Documentation and contributions

[User guide (中文)](docs/guide.zh-CN.md) · [Compaction (中文)](docs/context-threshold.md) · [Compatibility checks (中文)](docs/compatibility.md) · [Signed model catalog](https://github.com/OpenVulcan/openvulcan-models)

Code and translation contributions are welcome. When reporting a problem on [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues), include your DSH and plugin versions, client and steps to reproduce. Remove credentials and personal information first.

## License

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
