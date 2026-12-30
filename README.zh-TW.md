<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="84" />

# OpenVulcan for DeepSeek Harness

**在 DSH 桌面版和網頁版整理專案、切換模型與帳號，按需安裝程式碼工具。**

[![npm](https://img.shields.io/npm/v/dsh-openvulcan)](https://www.npmjs.com/package/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | **繁體中文** | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

[安裝與更新](#安裝與更新) · [專案分組與佈景主題](#專案分組與佈景主題) · [供應商與帳號](#供應商與帳號) · [用量統計](#用量統計) · [VulcanSkills](#vulcanskills) · [命令列安裝與更新](#命令列安裝與更新)

</div>

![Vulcan 深色工作區的專案分組、常駐搜尋欄與對話](docs/screenshots/workspace.png)

*畫面擷取自安裝 OpenVulcan 開發版的 DSH，採用示範資料。npm 已發行版本的功能可能有所不同。*

## 安裝與更新

需要 **DSH 0.4.0-rc.1 或更新版本**。

我們已檢視 DSH `0.4.0-rc.2` 和 `0.4.1-alpha.1` 的變更。OpenVulcan 0.1.48 已調整 DeepSeek 額外帳號的授權流程及多媒體檔案的儲存方式。每次升級都依上游變更選擇受影響的功能進行測試，詳見[相容性紀錄（簡體中文）](docs/compatibility.md)。

在 DSH 的外掛頁面選擇新增外掛，貼上下方的套件名稱。核對發行者和版本後確認安裝。

~~~text
dsh-openvulcan
~~~

兩個套件擇一安裝。已安裝 `@openvulcan/dsh-openvulcan` 的使用者可直接更新原套件，保留現有設定。

OpenVulcan 是開源外掛，可直接使用現有的供應商帳號，無須註冊 OpenVulcan。可用模型、額度及費用由供應商決定。

### 設定第一個模型

1. 在設定中開啟模型服務，從供應商清單新增供應商。如已設定同一供應商，可以新增其他服務入口，或在現有入口新增帳號。
2. 依提示登入或輸入 API 金鑰，啟用所需模型。回到對話，從輸入框旁的模型選單選取模型及帳號。

在外掛清單的 OpenVulcan 設定中保持主控元件開啟。模型管理、專案分組、用量統計、封存管理、通知、VulcanSkills、環境變數與 Vulcan 佈景主題皆可個別啟用。

在「設定 → 通知」中，可分別開啟背景回覆完成與失敗的提醒。點選通知即可回到對應的對話。各裝置預設關閉通知，啟用後預設隱藏對話標題。

## 專案分組與佈景主題

在設定的 **Project groups** 中選擇 **Group by project**。可勾選多個工作區建立群組，也可在側邊欄將專案拖曳到群組，或將常用的專案與群組釘選在頂端。切回原生版面仍會保留分組與順序，磁碟上的檔案不會移動。

Vulcan 版面在新增對話按鈕下方保留專案和對話搜尋欄，右側的按鈕可調整檢視方式或新增工作區。在一般設定中選擇佈景主題，從頂端工具列調整字級、閱讀寬度與語言。也可以保留 DSH 原生介面，繼續使用其他元件。

按一下左下角設定上方的圖示即可開啟模型服務。對話底欄顯示帳號用量、回合數及上下文使用量。右側的 GitHub 圖示會開啟此儲存庫。有相容的 npm 新版本時，按一下右下角的更新提示即可進入外掛詳細資料頁確認更新。

## 供應商與帳號

模型管理器保留完整目錄，**只有啟用的對話模型才會顯示在 DSH 與使用其模型清單的原生外掛中**。可先設定整個服務入口允許的模型，再為各帳號個別選擇。

分別管理 ChatGPT 方案、OpenAI API 和 Codex 訂閱。在對話中切換支援目前模型的帳號，查看供應商提供的剩餘額度。隱藏服務入口會保留每個帳號的模型選項。

OpenAI API 帳號也能用於產生圖片和語音轉錄。展開 Codex 或 ChatGPT 模型，即可依帳號權限選擇高速或超高速。預設使用標準速度，提速可能消耗更多額度。

模型目錄僅供查閱。OpenVulcan 維護的服務會自動加入並啟用相容的新對話模型。可在服務入口的模型設定中關閉模型或依 ID 新增模型，並保留原生設定。更新後已關閉的模型會維持關閉。OpenDesign 帳號只在登入成功後顯示。

![OpenAI API 與 Codex 訂閱分開管理，帳號卡顯示示範額度與重設時間](docs/screenshots/accounts.png)

## 用量統計

從設定開啟用量統計，點選年度熱力圖上的日期查看當天的請求。可以依模型、供應商或帳號彙總，也能合併同一服務的帳號。參考價格每天更新，依每次請求的上下文長度、尖離峰時段和快取用量估算費用。可為模型別名指定參考價格或自訂單價，未定價的請求不計入總費用。

在「設定 → 封存管理」依專案篩選、批次還原或永久刪除對話。刪除前會列出受影響的相關對話。用量另存於本機，可在「用量統計 → 資料管理」手動清除指定日期之前的紀錄，保留當天。

![Token 用量趨勢、年度熱力圖和最近的請求](docs/screenshots/usage-zh.png)

## VulcanSkills

主套件內含技能管理器。開啟 **Settings → VulcanSkills → Official skills**，安裝 [CodeKit](https://github.com/OpenVulcan/vulcanskills-codekit) 即可在本機搜尋程式碼。在對話中輸入 `/codekit` 載入指南，再請 AI 整理儲存庫結構或查看檔案的語法樹。

要處理本機文件，請在 DSH 桌面版的「官方技能」安裝 [Vulcan Work](https://github.com/OpenVulcan/vulcanskills-work)。輸入 `/vulcan-work`，就能請 AI 填寫 PDF 表單、核對 Excel 公式或編輯 Word 和 PowerPoint 檔案。Work 和 CodeKit 皆可依需要安裝並分別更新。

展開技能即可調整各工具的呼叫方式。例如， `repo_map` 可直接呼叫，`ast_tree` 則透過 `vulcan_skills_call` 按需查詢與呼叫。過長的結果會先顯示預覽，全文可分頁讀取。

![CodeKit 的六個顯式工具與一個隱式動作](docs/screenshots/vulcanskills.png)

**Add skill** 也接受 DSH 主機上的技能目錄、`.tgz` 封裝檔或指定版本的 `npm:套件名稱@版本號`。請僅安裝來源可信的技能。

## 多模態工具與搜尋

圖片生成、語音轉文字和網頁搜尋可分別選用不同的供應商，對話仍沿用原本的模型。

在「多模態設定 → 可使用」中，勾選模型或將其設為預設後，AI 才能呼叫。新增模型預設關閉，每種用途可複選，同一模型可切換帳號。搜尋和擷取沿用 DSH 的服務設定。AI 載入 `openvulcan-video-gen` 等專用技能時，會自動取得該類已選模型與預設項目。用 `openvulcan-media-list` 可查看全部選擇。

![在多模態設定中指定 Tavily 為 DSH 網頁搜尋服務](docs/screenshots/multimodal.png)

### 百煉 Token Plan

影片生成可選 HappyWan 或萬相 3.0，圖片生成可選 Qwen Image 3.0 Pro 或萬相 2.7，語音轉文字與合成則可用 Qwen Audio。

![百煉 Token Plan 複選多個影片模型，預設為 HappyWan](docs/screenshots/token-plan.png)

### 基元律動

在「供應商與模型」新增基元律動 API Key，即可用同一個帳號使用對話、圖片與影片模型。在多模態設定中，圖片可選 Qwen Image 或萬相，影片可選 HappyWan 或 Wan 3.0。標示 Testing 的模型取決於帳號權限。

![基元律動帳號下的對話模型與圖片和影片工具](docs/screenshots/tokenrhythm.png)

## 個別對話的壓縮門檻

若模型的上下文視窗為 **1M**，點選用量環為目前對話選擇 **500K**。用量達到 500K 後，DSH 會在下一個安全時機壓縮歷史訊息，上限維持 1M。每個模型可設定預設值，快速選單僅顯示未超過上限的預設和自訂門檻。

![上下文視窗為 1M，對話壓縮門檻為 500K](docs/screenshots/compaction.png)

## 環境變數的作用範圍

同名變數依序採用對話、工作區、全域的值。請在專用視窗填寫金鑰。以原名注入只影響 DSH 啟動的本機指令和新開啟的工具終端機，不會變更系統或使用者的環境變數。獲授權的處理程序可讀取原值，請只授權給信任的工作。

![全域、工作區與對話變數，已隱藏密鑰值，支援 MCP 參照](docs/screenshots/environment.png)

## 命令列安裝與更新

桌面版及網頁版的外掛設定各自獨立。請依使用的版本選擇指令，更新時再次執行即可。

### Desktop

完全結束桌面應用程式，使用隨附的 DSH 命令列工具安裝，然後重新開啟應用程式。

~~~sh
dsh plugin --profile desktop add "dsh-openvulcan@latest"
~~~

### Web

先停止執行中的 DSH 網頁伺服器，再安裝外掛並重新啟動伺服器。

~~~sh
dsh plugin --profile web add dsh-openvulcan
dsh web
~~~

## 文件與參與方式

[使用指南（簡中）](docs/guide.zh-CN.md) · [VulcanSkills 與 CodeKit（簡體中文）](docs/codekit-and-skills.md) · [壓縮門檻（簡中）](docs/context-threshold.md) · [相容性測試（簡中）](docs/compatibility.md) · [數位簽章模型目錄](https://github.com/OpenVulcan/openvulcan-models)

歡迎貢獻程式碼或翻譯。透過 [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues) 回報問題時，請附上 DSH 和外掛版本、使用的用戶端及重現步驟，並先移除金鑰與個人資料。

## 授權條款

[MIT](LICENSE) · [第三方聲明](THIRD_PARTY_NOTICES.md)

本專案授權 [DSH Plugin](https://dsh-plugin.org/) 收錄此儲存庫，並在該網站展示外掛資訊。
