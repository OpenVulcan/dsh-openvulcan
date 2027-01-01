<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="84" />

# OpenVulcan for DeepSeek Harness

**Organize projects, switch models and accounts, track token costs, and add coding tools to DSH on desktop and web.**

[![npm](https://img.shields.io/npm/v/dsh-openvulcan)](https://www.npmjs.com/package/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

**English** | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

[Install or update](#install-or-update) · [Project groups and themes](#project-groups-and-themes) · [Providers and accounts](#providers-and-accounts) · [Usage statistics](#usage-statistics) · [VulcanSkills](#vulcanskills) · [Command line](#command-line)

</div>

![Vulcan dark theme with project groups, persistent search and a chat about organizing workspaces](docs/screenshots/workspace.png)

*Screenshots show the development version of OpenVulcan running in DSH with sample data. Features may differ from the published npm package.*

## Install or update

Requires **DSH 0.4.0-rc.1 or later**.

We reviewed the changes in DSH `0.4.0-rc.2` and `0.4.1-alpha.1`. OpenVulcan 0.1.48 uses the updated APIs to authorize additional DeepSeek accounts and save generated media. See [how we select tests based on DSH changes](docs/compatibility.md) (in Chinese).

In DSH, open **Plugins → Add plugin**. Paste the package name below, check the publisher and version, then confirm the installation.

~~~text
dsh-openvulcan
~~~

Install only one package. Existing users can keep updating `@openvulcan/dsh-openvulcan` and retain their settings.

OpenVulcan is an open-source plugin that works with your existing provider accounts. You don’t need an OpenVulcan account. Each provider sets its own quotas and prices.

### Connect your first model

1. Open **Settings → Models → Model library → Add provider**. For an existing provider, use **Add entry** for a different service or **Add account** for another login on the same service.
2. Sign in or enter an API key. Enable a model, then choose it and the account from the model menu in the chat composer.

Under **Plugins → OpenVulcan → Settings**, leave the controller on. You can enable model management, project groups, usage statistics, archive management, notifications, VulcanSkills, environment variables and the Vulcan theme independently.

In **Settings → Notifications**, choose whether to be notified when a background reply finishes or fails. Click a notification to return to the chat. Notifications are off by default on each device, and chat titles stay hidden unless you choose to show them.

## Project groups and themes

Choose **Settings → Project groups → Group by project**. Select several workspaces and create a group for them, or drag projects onto a group in the sidebar. Pin a project or a whole group. Switching back to the DSH layout preserves your groups and their order. Files stay where they are.

In the Vulcan layout, project and session search stays open below **New Session**. The buttons next to it change the view and add a workspace. Pick a theme in **Settings → General** and adjust text size, reading width and language from the top bar. You can also keep the native DSH interface and use the other components.

Use the icon above Settings to open the model library. The chat footer shows account usage, turns and context. Click the GitHub icon to open this repository. When a compatible npm release is available, click the update notice at the bottom right to review it in Plugins.

## Git and review

Open **Git operations** in the session panel or the local changes toolbar. Stage individual files, inspect diffs, commit, switch branches, browse history, pull with fast-forward only or push to the tracked upstream. To draft a commit message with AI, review the staged excerpt and confirm before sending it to the selected model.

Open **Git operations → Refresh settings** to adjust automatic updates for the current DSH profile. Local changes are grouped into batches at least 5 seconds apart by default. While Git operations or local review is visible, Auto Fetch checks the tracked branch every 5 minutes. You can change the interval or turn it off. Fetch never merges changes into your working tree.

**Git & review** is enabled by default and takes over DSH’s built-in change requests and worktrees. Turn it off under **Plugins → OpenVulcan** to restore the previous selection. Enabling the built-in component also hands control back to DSH. Local Git actions you initiate in the UI use your host permissions, even in a read-only chat. AI tools keep their session permissions.

## Providers and accounts

The model library keeps the full catalog. **Only enabled chat models appear in DSH and in native plugins that use its model list.** Use **Entry models** to control a service across all its accounts, then narrow the selection for each account.

Manage ChatGPT plans, OpenAI API access and Codex subscriptions separately. Switch between compatible accounts in chat and check remaining quota where available. Hiding a service preserves each account’s model choices.

An OpenAI API account can also be used for image generation and transcription. Expand a Codex or ChatGPT model to select Fast or Ultrafast if your account supports it. Standard is the default. Higher speeds may use more credits.

The model catalog is read-only. New compatible chat models on OpenVulcan-managed services are enabled automatically. In **Entry models**, turn off a model or add one by ID without replacing the built-in list. Your choices survive catalog updates. OpenDesign accounts appear after sign-in succeeds.

OpenDesign lists the models available to each API key or signed-in account. Claude uses Anthropic Messages and GPT uses OpenAI Responses. Enable image and video models in **Multimodal** before using them with AI. Check [plan limits](https://open-design.ai/zh/model-credits/) before generating media. Supported sizes can exceed the promotional allowance and cost credits.

For a manually added model, select a protocol and set **Reasoning level mapping** when adding it or click its ID in **Entry models** to edit it later. Choose **Custom levels** to map each level to a value the provider accepts. **Provider default** restores the catalog mapping when available. All accounts on the same service entry share these settings. Access to each model still depends on the individual account.

![OpenAI API and Codex subscription entries with sample quota and reset times](docs/screenshots/accounts.png)

For Anthropic Messages, choose the thinking mode per model. If a service rejects `thinking.budget_tokens`, choose **Adaptive thinking** for that model. Other models keep their settings.

In **Model fingerprint detection**, select an account and the models to compare. Quick mode sends one request per model and standard mode sends three. Check the request count before starting. The provider may charge for these requests.

## Usage statistics

Open **Settings → Usage statistics** to see how many tokens each model used and how much each request would cost at current reference rates. Select a day on the heatmap to inspect its requests. Compare providers and accounts, or combine accounts for the same service.

**Model pricing** checks the [signed price catalog](https://github.com/OpenVulcan/openvulcan-models/tree/main/pricing) daily for updates to publisher rates. Select a request to see its service tier, context tier, peak or off-peak window and cache costs. Use **Price matching** for model aliases or custom rates. Unpriced requests stay visible and are excluded from cost totals. Estimates can differ from your bill.

OpenVulcan records new usage as sessions run. It reads missing events when needed so an active conversation does not have to be scanned in full after every turn.

In **Settings → Archive management**, filter by project, restore conversations or preview permanent deletion and its effect on related sessions. Usage stays in a separate local database until you clear it in **Usage statistics → Data management**. Picking a cutoff date keeps that day.

![Token trend, annual heatmap and recent requests in DSH](docs/screenshots/usage.png)

## Bots and memory

Open **Bots** below **New Session** or move the launcher to the top bar in the window settings. Drag, resize or maximize the window, then press Esc or click × to minimize. Expand the widget to jump to a Bot. Choose Hide for × in settings to show a separate minimize button. The main assistant uses your DSH model. Manage members, groups, workspace grants, schedules and workflows inside the window.

**Settings → Memory** manages Markdown profiles, global notes and project notes independently of Bots. Automatic extraction is opt-in. Filter the shared **Usage statistics** overview by source to inspect Bots or memory requests. Includes selected MIT-licensed [CoBot](https://github.com/PersistentJZH/dsh-cobot) components. [Credits and licenses](THIRD_PARTY_NOTICES.md)

## VulcanSkills

The skill manager comes with OpenVulcan. To add local code search, open **Settings → VulcanSkills → Official skills** and install [CodeKit](https://github.com/OpenVulcan/vulcanskills-codekit). Type `/codekit` in chat to load its guide, then ask for a repository map or the syntax tree of a file.

For local documents, install [Vulcan Work](https://github.com/OpenVulcan/vulcanskills-work) from the same list in DSH Desktop. Type `/vulcan-work` to fill PDF forms, check Excel formulas or edit Word and PowerPoint files. Work and CodeKit are optional and update separately.

Expand a skill to choose how the assistant calls each tool. For example, expose `repo_map` directly and let the assistant look up `ast_tree` on demand through `vulcan_skills_call`. Long results include a preview and can be read in full, one page at a time.

![CodeKit with six explicit tools and one implicit action in VulcanSkills](docs/screenshots/vulcanskills.png)

Use **Add skill** for a trusted skill directory on the DSH host, a `.tgz` archive or a pinned `npm:package@version`.

## Multimodal tools and search

With OpenDesign, expand a chat model under its account to allow PDF, MP4 or audio attachments. Each option starts off and appears only for eligible models with verified input support on that protocol. Enabled attachments in one message can total up to 16 MiB. The selected model receives their contents directly. Transcription and analysis by a separate model have their own settings.

Choose providers separately for image generation, speech and web search. Your chat model can stay the same.

In **Multimodal models → Available**, check a model or set it as the default to let AI use it. New models start unchecked. You can select multiple models per task and choose an account for each. Search and fetch use DSH service settings. Skills such as `openvulcan-video-gen` load the selected models and the default for that task automatically. Use `openvulcan-media-list` to see all selections.

![Tavily Search selected in the shared DSH web search settings](docs/screenshots/multimodal.png)

### Qwen Token Plan

Choose HappyWan or Wan 3.0 for video, Qwen Image 3.0 Pro or Wan 2.7 for images, and Qwen Audio for transcription or speech synthesis.

![HappyWan is the default video model alongside other selected Qwen Token Plan models](docs/screenshots/token-plan.png)

### Token Rhythm

Add a Token Rhythm API key in **Model library** to use chat, image and video models with one account. Select Qwen Image or Wan for images and HappyWan or Wan 3.0 for video in **Multimodal models**. Models marked Testing may require access from the provider.

![Token Rhythm chat models and image and video tools in one account](docs/screenshots/tokenrhythm.png)

## Context compaction

For a model with a **1M** context window, click the usage ring and choose **500K** for this chat. When usage reaches 500K, DSH compacts the history at the next safe point. The model still has a 1M window. Set a default per model or choose a custom threshold. The menu only shows values that fit.

![A 500K compaction threshold for one chat with a 1M context window](docs/screenshots/compaction.png)

## Scoped environment variables

Session values override workspace values, which override global ones. Enter secrets in the dedicated dialog. Original-name injection applies only to local commands and new tool terminals launched by DSH. Your system and user environment stay unchanged. Only grant access to trusted processes, which can read the original value.

![Global, workspace and session variables with hidden values and an MCP reference](docs/screenshots/environment.png)

## Command line

Desktop and Web use separate plugin profiles. Choose your client below and repeat its install command to update.

### Desktop

Quit the app, run this command with the DSH CLI bundled with Desktop, then reopen the app.

~~~sh
dsh plugin --profile desktop add "dsh-openvulcan@latest"
~~~

### Web

Stop the running DSH web server, then install the plugin and restart the server.

~~~sh
dsh plugin --profile web add dsh-openvulcan
dsh web
~~~

To install from GitHub instead, use the following command before starting the server.

~~~sh
dsh plugin --profile web add github:OpenVulcan/dsh-openvulcan
~~~

The repository root is a DSH bundle. It loads the matching release of `@openvulcan/dsh-openvulcan` from npm and uses the same plugin IDs as the npm package. To try unpublished source changes, [build the local packages](docs/guide.zh-CN.md#结构与验证).

## Documentation and contributions

[User guide (中文)](docs/guide.zh-CN.md) · [VulcanSkills and CodeKit (中文)](docs/codekit-and-skills.md) · [Compaction (中文)](docs/context-threshold.md) · [Compatibility checks (中文)](docs/compatibility.md) · [Signed model catalog](https://github.com/OpenVulcan/openvulcan-models)

Code and translation contributions are welcome. When reporting a problem on [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues), include your DSH and plugin versions, client and steps to reproduce. Remove credentials and personal information first.

## License

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.
