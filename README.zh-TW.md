<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="104" />

# OpenVulcan for DeepSeek Harness

**在 DeepSeek Harness 切換模型與帳號，依任務選用工具**

多帳號管理 · 多模態工具 · 上下文壓縮 · 環境變數 · Vulcan 佈景主題

[![npm](https://img.shields.io/npm/v/%40openvulcan%2Fdsh-openvulcan)](https://www.npmjs.com/package/@openvulcan/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | **繁體中文** | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

</div>

---

## 關於專案

OpenVulcan 是 DeepSeek Harness（DSH）桌面版及網頁版的開源外掛。你可以用一個帳號撰寫程式，再用另一個帳號將會議錄音轉成文字。使用供應商帳號登入或輸入 API 金鑰即可，無須註冊 OpenVulcan。可用模型、額度及費用由供應商決定。

## 安裝與更新

需要 **DSH 0.4.0-rc.1 或更新版本**。

在 DSH 的外掛頁面選擇新增外掛，貼上下方的套件名稱。核對發行者和版本後確認安裝。

~~~text
@openvulcan/dsh-openvulcan
~~~

### 命令列安裝與更新

桌面版及網頁版的外掛設定各自獨立。請依使用的版本選擇指令，更新時再次執行即可。

#### Desktop

完全結束桌面應用程式，使用隨附的 DSH 命令列工具安裝，然後重新開啟應用程式。

~~~sh
dsh plugin --profile desktop add "@openvulcan/dsh-openvulcan@latest"
~~~

#### Web

先停止執行中的 DSH 網頁伺服器，再安裝外掛並重新啟動伺服器。

~~~sh
dsh plugin --profile web add "@openvulcan/dsh-openvulcan@latest"
dsh web
~~~

## 設定第一個模型

1. 在設定中開啟模型服務，從供應商清單新增供應商。如已設定同一供應商，可以新增其他服務入口，或在現有入口新增帳號。
2. 依提示登入或輸入 API 金鑰，啟用所需模型。回到對話，從輸入框旁的模型選單選取模型及帳號。
3. 前往外掛清單中的 OpenVulcan 元件頁，保持主控元件開啟。模型管理、環境變數及 Vulcan 佈景主題可分別啟用。

## 特色功能

### ⚙️ 供應商與帳號

分別管理 ChatGPT 方案、OpenAI API 和 Codex 訂閱。在對話中切換支援目前模型的帳號，查看供應商提供的剩餘額度。隱藏服務入口會保留每個帳號的模型選項。

### 🎙️ 多模態工具與搜尋

在多模態設定中瀏覽支援清單。使用語音轉文字時，先在服務入口允許該模型，再到已設定的模型中啟用轉錄。也可以在 DSH 內建的網頁搜尋及擷取設定中選用 Tavily。

### 🧠 個別對話的壓縮門檻

為各個模型設定預設值，或點選對話下方的用量環調整當前對話。新安裝提供 200K、256K、272K、373K、500K 和 1M，僅顯示未超過上下文上限的選項。達到門檻後會在適當時機壓縮歷史訊息，上下文上限維持不變。

### 🔑 環境變數的作用範圍

同名變數依序採用對話、工作區、全域的值。請在專用視窗填寫金鑰。以原名注入只影響 DSH 啟動的本機指令和新開啟的工具終端機，不會變更系統或使用者的環境變數。獲授權的處理程序可讀取原值，請只授權給信任的工作。

### 🎨 Vulcan 工作區

在一般設定中選擇佈景主題，從頂端工具列調整字級、閱讀寬度與語言。也可以保留 DSH 原生介面，繼續使用其他元件。

## 文件與參與方式

[使用指南（簡中）](docs/guide.zh-CN.md) · [壓縮門檻（簡中）](docs/context-threshold.md) · [相容性測試（簡中）](docs/compatibility.md) · [數位簽章模型目錄](https://github.com/OpenVulcan/openvulcan-models)

歡迎貢獻程式碼或翻譯。透過 [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues) 回報問題時，請附上 DSH 和外掛版本、使用的用戶端及重現步驟，並先移除金鑰與個人資料。

## 授權條款

[MIT](LICENSE) · [第三方聲明](THIRD_PARTY_NOTICES.md)
