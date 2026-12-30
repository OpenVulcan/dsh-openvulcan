<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="84" />

# OpenVulcan for DeepSeek Harness

**デスクトップ版と Web 版の DSH でプロジェクトを整理し、モデルやアカウントを切り替え、必要な開発ツールを追加できます。**

[![npm](https://img.shields.io/npm/v/dsh-openvulcan)](https://www.npmjs.com/package/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | **日本語** | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

[インストールと更新](#インストールと更新) · [プロジェクトグループとテーマ](#プロジェクトグループとテーマ) · [プロバイダーとアカウント](#プロバイダーとアカウント) · [使用統計](#使用統計) · [VulcanSkills](#vulcanskills) · [コマンドラインでのインストールと更新](#コマンドラインでのインストールと更新)

</div>

![グループ表示と検索欄を備えた Vulcan ダークテーマのワークスペース](docs/screenshots/workspace.png)

*画面は開発版の OpenVulcan を DSH で実行し、サンプルデータを使って撮影したものです。npm 公開版とは機能が異なる場合があります。*

## インストールと更新

**DSH 0.4.0-rc.1 以降**が必要です。

DSH `0.4.0-rc.2` と `0.4.1-alpha.1` の変更点を確認しました。OpenVulcan 0.1.48 では、DeepSeek の追加アカウントの認証と生成したメディアの保存に新しい API を使用しています。DSH の変更が影響する機能を選んでテストしています。詳しくは[互換性の検証記録（中国語）](docs/compatibility.md)をご覧ください。

DSH のプラグイン画面で「プラグインを追加」を選び、下記のパッケージ名を貼り付けます。発行元とバージョンを確認してインストールします。

~~~text
dsh-openvulcan
~~~

どちらか一方だけをインストールしてください。`@openvulcan/dsh-openvulcan` をお使いの場合は、設定を引き継いでそのまま更新できます。

OpenVulcan はオープンソースのプラグインです。プロバイダーのアカウントをそのまま使えます。OpenVulcan への登録は不要です。モデルの利用条件、利用枠、料金はプロバイダーが決めます。

### 最初のモデルを設定する

1. 設定から「モデルライブラリ」を開き、「プロバイダーを追加」を選びます。登録済みのプロバイダーで別のサービスを使う場合は「接続先を追加」、同じサービスに別のアカウントでログインする場合は「アカウントを追加」を使います。
2. ログインするか API キーを入力して、モデルを有効にします。チャットの入力欄にあるモデルメニューでモデルとアカウントを選びます。

プラグイン一覧で OpenVulcan の設定を開き、メインのコンポーネントは有効にしておきます。モデル管理、プロジェクトグループ、使用統計、アーカイブ管理、通知、VulcanSkills、環境変数、Vulcan テーマは個別に切り替えられます。

「設定 → 通知」で、バックグラウンドの応答が完了したときと失敗したときの通知を個別に設定できます。通知をクリックすると会話に戻ります。各端末で通知は初期状態ではオフで、有効にしても会話のタイトルは既定で非表示です。

## プロジェクトグループとテーマ

設定の「プロジェクトグループ」で「グループ表示」を選びます。複数のワークスペースを選んでグループを作成したり、サイドバーからドラッグで移動したりできます。よく使うプロジェクトやグループは上部に固定できます。元のレイアウトに戻してもグループと並び順は残り、ファイルの場所は変わりません。

Vulcan では新規セッションボタンの下にプロジェクトとセッションの検索欄が常に表示されます。右のボタンで表示の変更やワークスペースの追加ができます。一般設定でテーマを選び、上部のバーから文字サイズ、表示幅、言語を調整できます。DSH 標準の画面のまま、ほかのコンポーネントだけを使うこともできます。

設定アイコンの上からモデル管理を開けます。チャットの下部にはアカウントの使用量、ターン数、コンテキストの使用率が表示されます。右端の GitHub アイコンでこのリポジトリを開けます。互換性のある新しいバージョンが npm に公開されると、右下の通知からプラグインの詳細画面を開いて更新を確認できます。

## プロバイダーとアカウント

モデルライブラリにはすべての候補が残ります。**DSH とそのモデル一覧を利用する標準プラグインには、有効なチャットモデルだけが表示されます。** まず接続先ごとにモデルを許可し、アカウント別に絞り込めます。

ChatGPT プラン、OpenAI API、Codex サブスクリプションを個別に管理できます。チャットで現在のモデルに対応するアカウントを切り替え、プロバイダーが提供する残りの利用枠を確認できます。接続先を非表示にしても各アカウントのモデル設定は残ります。

OpenAI API アカウントは画像生成と音声の文字起こしにも使えます。Codex または ChatGPT のモデルを展開すると、アカウントに応じて高速または超高速を選べます。既定は標準速度です。高速化するとクレジット消費量が増える場合があります。

モデルカタログは閲覧専用です。OpenVulcan が管理する接続先では、新たに対応したチャットモデルが自動で有効になります。接続先のモデル設定で無効化や ID による追加ができます。更新後も既存の設定と無効化した状態は維持されます。OpenDesign アカウントはログインに成功すると表示されます。

![OpenAI API と Codex サブスクリプションの接続先と利用枠の例](docs/screenshots/accounts.png)

## 使用統計

設定の使用統計で年間ヒートマップの日付を選ぶと、その日のリクエストを確認できます。モデル、プロバイダー、アカウント別に集計でき、同じサービスのアカウントをまとめることもできます。料金表は毎日更新されます。コンテキスト長、時間帯、キャッシュ使用量に応じた概算で、別名のモデルには参照先や独自の単価を設定できます。単価が不明なリクエストは合計金額に含まれません。

アーカイブ管理では、プロジェクトで絞り込み、会話を一括で復元できます。完全に削除する前に、対象となる関連セッションを確認できます。使用統計は別に保存されます。データ管理で指定日より前の記録を削除しても、当日分は残ります。

![トークン使用量の推移、年間ヒートマップ、最近のリクエスト](docs/screenshots/usage.png)

## VulcanSkills

スキル管理機能はプラグインに含まれています。「設定 → VulcanSkills → 公式スキル」で [CodeKit](https://github.com/OpenVulcan/vulcanskills-codekit) をインストールすると、ローカルのコードを検索できます。チャットで `/codekit` を入力してガイドを読み込み、リポジトリの構成やファイルの構文木を確認してみてください。

ローカルの文書を扱うには、DSH デスクトップ版の「公式スキル」から [Vulcan Work](https://github.com/OpenVulcan/vulcanskills-work) をインストールします。`/vulcan-work` を入力すると、PDF フォームへの記入、Excel の数式の確認、Word や PowerPoint ファイルの編集を依頼できます。Work と CodeKit は必要に応じて個別にインストール、更新できます。

スキルを展開すると、ツールごとに呼び出し方法を選べます。たとえば、 `repo_map` は直接呼び出せます。`ast_tree` は必要に応じて `vulcan_skills_call` で検索し、呼び出します。長い結果はプレビューが表示され、全文をページ単位で読めます。

![CodeKit の明示ツール 6 個と暗黙アクション 1 個](docs/screenshots/vulcanskills.png)

「スキルを追加」では DSH ホスト上のディレクトリ、`.tgz`、バージョンを指定した `npm:パッケージ名@バージョン` を利用できます。信頼できる配布元を選んでください。

## マルチモーダルツールと検索

チャットモデルを維持したまま、画像生成、文字起こし、ウェブ検索のプロバイダーを個別に選べます。

マルチモーダル設定でモデルを選択するか既定にすると、AI が利用できるようになります。新しいモデルは未選択です。用途ごとに複数のモデルを選択でき、モデルごとにアカウントを切り替えられます。検索とページ取得は DSH のサービス設定に従います。`openvulcan-video-gen` などの専用スキルは、用途に応じて選択済みのモデルと既定のモデルを自動取得します。すべての選択内容は `openvulcan-media-list` で確認できます。

![DSH のウェブ検索に Tavily を指定](docs/screenshots/multimodal.png)

### Qwen Token Plan

動画生成には HappyWan と Wan 3.0、画像生成には Qwen Image 3.0 Pro と Wan 2.7、文字起こしと音声合成には Qwen Audio が使えます。

![Qwen Token Plan の複数の動画モデルから HappyWan を既定に指定](docs/screenshots/token-plan.png)

### Token Rhythm

モデルライブラリに Token Rhythm の API キーを追加すると、同じアカウントでチャットと画像・動画生成を利用できます。マルチモーダル設定で画像には Qwen Image または Wan、動画には HappyWan または Wan 3.0 を選択します。Testing 表記のモデルはアカウントによって利用できない場合があります。

![Token Rhythm のチャットモデルと画像・動画生成ツール](docs/screenshots/tokenrhythm.png)

## コンテキストの圧縮

コンテキスト上限が **1M** のモデルで、使用量のリングをクリックして **500K** を選ぶと、そのチャットは 500K に達した後の安全なタイミングで履歴を圧縮します。上限は 1M のままです。既定値はモデルごとに設定できます。メニューには上限内のプリセットとカスタム値だけが表示されます。

![上限 1M のチャットで圧縮しきい値を 500K に設定](docs/screenshots/compaction.png)

## 環境変数の適用範囲

同じ名前の変数はセッション、ワークスペース、グローバルの順に優先されます。秘密情報は専用ダイアログで入力します。元の名前での受け渡しは DSH が起動するローカルコマンドと新しいツール端末だけが対象で、OS やユーザーの環境変数は変更しません。許可したプロセスは値を読み取れるため、信頼できる処理に限って許可してください。

![環境変数の適用範囲、非表示の値、MCP 参照](docs/screenshots/environment.png)

## コマンドラインでのインストールと更新

デスクトップ版と Web 版はプラグインのプロファイルが異なります。お使いの環境に合うコマンドを選び、更新時も同じコマンドを実行してください。

### Desktop

アプリを終了し、デスクトップ版に付属の DSH CLI で次のコマンドを実行してから、アプリを開き直します。

~~~sh
dsh plugin --profile desktop add "dsh-openvulcan@latest"
~~~

### Web

起動中の DSH Web サーバーを停止し、プラグインをインストールしてサーバーを再起動します。

~~~sh
dsh plugin --profile web add dsh-openvulcan
dsh web
~~~

## ドキュメントと参加方法

[利用ガイド（中国語）](docs/guide.zh-CN.md) · [VulcanSkills と CodeKit（中国語）](docs/codekit-and-skills.md) · [圧縮設定（中国語）](docs/context-threshold.md) · [互換性テスト（中国語）](docs/compatibility.md) · [署名付きモデルカタログ](https://github.com/OpenVulcan/openvulcan-models)

コードや翻訳への貢献を歓迎します。[GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues) に報告する際は、DSH とプラグインのバージョン、クライアント、再現手順を記載し、認証情報と個人情報を削除してください。

## ライセンス

[MIT](LICENSE) · [サードパーティに関する表記](THIRD_PARTY_NOTICES.md)

本プロジェクトは、[DSH Plugin](https://dsh-plugin.org/) がこのリポジトリを登録し、同サイトにプラグイン情報を掲載することを許可します。
