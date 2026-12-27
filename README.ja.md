<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="104" />

# OpenVulcan for DeepSeek Harness

**DeepSeek Harness でモデルとアカウントを切り替え、作業に合ったツールを選択**

複数アカウント · マルチモーダルツール · コンテキスト圧縮 · 環境変数 · Vulcan テーマ

[![npm](https://img.shields.io/npm/v/%40openvulcan%2Fdsh-openvulcan)](https://www.npmjs.com/package/@openvulcan/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | **日本語** | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

</div>

---

## プロジェクトについて

OpenVulcan はデスクトップ版と Web 版の DeepSeek Harness（DSH）で使えるオープンソースのプラグインです。コードの作成と会議の文字起こしで、別々のアカウントを使えます。プロバイダーのアカウントまたは API キーで利用でき、OpenVulcan への登録は不要です。利用できるモデル、利用枠、料金はプロバイダーによって異なります。

## インストールと更新

**DSH 0.4.0-rc.1 以降**が必要です。

DSH のプラグイン画面で「プラグインを追加」を選び、下記のパッケージ名を貼り付けます。発行元とバージョンを確認してインストールします。

~~~text
@openvulcan/dsh-openvulcan
~~~

### コマンドラインでのインストールと更新

デスクトップ版と Web 版はプラグインのプロファイルが異なります。お使いの環境に合うコマンドを選び、更新時も同じコマンドを実行してください。

#### Desktop

アプリを終了し、デスクトップ版に付属の DSH CLI で次のコマンドを実行してから、アプリを開き直します。

~~~sh
dsh plugin --profile desktop add "@openvulcan/dsh-openvulcan@latest"
~~~

#### Web

起動中の DSH Web サーバーを停止し、プラグインをインストールしてサーバーを再起動します。

~~~sh
dsh plugin --profile web add "@openvulcan/dsh-openvulcan@latest"
dsh web
~~~

## 最初のモデルを設定する

1. 設定から「モデルライブラリ」を開き、「プロバイダーを追加」を選びます。登録済みのプロバイダーで別のサービスを使う場合は「接続先を追加」、同じサービスに別のアカウントでログインする場合は「アカウントを追加」を使います。
2. ログインするか API キーを入力して、モデルを有効にします。チャットの入力欄にあるモデルメニューでモデルとアカウントを選びます。
3. プラグイン一覧で OpenVulcan のコンポーネントを開き、メインのコンポーネントは有効にしておきます。モデル管理、環境変数、Vulcan テーマは個別に切り替えられます。

## 主な機能

### ⚙️ プロバイダーとアカウント

ChatGPT プラン、OpenAI API、Codex サブスクリプションを個別に管理できます。チャットで現在のモデルに対応するアカウントを切り替え、プロバイダーが提供する残りの利用枠を確認できます。接続先を非表示にしても各アカウントのモデル設定は残ります。

### 🎙️ マルチモーダルツールと検索

「マルチモーダル設定 → 対応一覧」で対応サービスを確認できます。文字起こしには、接続先でモデルを許可してから、設定済みの一覧で文字起こしを有効にします。Tavily の検索とページ取得は DSH 標準のウェブ検索・取得設定から選べます。

### 🧠 コンテキストの圧縮

モデルごとに既定値を設定し、使用量のリングをクリックしてチャットごとに変更できます。初期値は 200K、256K、272K、373K、500K、1M のうち、モデルの上限に収まるものだけが表示されます。しきい値に達すると、安全なタイミングで履歴を圧縮します。モデルの上限は変わりません。

### 🔑 環境変数の適用範囲

同じ名前の変数はセッション、ワークスペース、グローバルの順に優先されます。秘密情報は専用ダイアログで入力します。元の名前での受け渡しは DSH が起動するローカルコマンドと新しいツール端末だけが対象で、OS やユーザーの環境変数は変更しません。許可したプロセスは値を読み取れるため、信頼できる処理に限って許可してください。

### 🎨 Vulcan ワークスペース

一般設定でテーマを選び、上部のバーから文字サイズ、表示幅、言語を調整できます。DSH 標準の画面のまま、ほかのコンポーネントだけを使うこともできます。

## ドキュメントと参加方法

[利用ガイド（中国語）](docs/guide.zh-CN.md) · [圧縮設定（中国語）](docs/context-threshold.md) · [互換性テスト（中国語）](docs/compatibility.md) · [署名付きモデルカタログ](https://github.com/OpenVulcan/openvulcan-models)

コードや翻訳への貢献を歓迎します。[GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues) に報告する際は、DSH とプラグインのバージョン、クライアント、再現手順を記載し、認証情報と個人情報を削除してください。

## ライセンス

[MIT](LICENSE) · [サードパーティに関する表記](THIRD_PARTY_NOTICES.md)
