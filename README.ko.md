<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="104" />

# OpenVulcan for DeepSeek Harness

**DeepSeek Harness에서 모델과 계정을 전환하고 작업에 맞는 도구를 선택하세요**

다중 계정 · 멀티모달 도구 · 컨텍스트 압축 · 환경 변수 · Vulcan 테마

[![npm](https://img.shields.io/npm/v/%40openvulcan%2Fdsh-openvulcan)](https://www.npmjs.com/package/@openvulcan/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | **한국어** | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

</div>

---

## 프로젝트 소개

OpenVulcan은 DeepSeek Harness(DSH) 데스크톱과 웹에서 사용하는 오픈 소스 플러그인입니다. 한 계정으로 코드를 작성하고 다른 계정으로 회의 녹음을 텍스트로 변환할 수 있습니다. 별도의 OpenVulcan 가입 없이 공급자 계정이나 API 키로 이용합니다. 사용 가능한 모델과 한도, 요금은 공급자에 따라 다릅니다.

## 설치 및 업데이트

**DSH 0.4.0-rc.1 이상**이 필요합니다.

DSH 플러그인 화면에서 **Add plugin**을 선택하고 아래 패키지 이름을 붙여 넣으세요. 게시자와 버전을 확인한 후 설치하세요.

~~~text
@openvulcan/dsh-openvulcan
~~~

### 명령줄 설치 및 업데이트

데스크톱과 웹은 각각 별도의 플러그인 프로필을 사용합니다. 사용 중인 클라이언트에 맞는 명령을 선택하세요. 업데이트할 때도 같은 명령을 실행하면 됩니다.

#### Desktop

앱을 완전히 종료하고 데스크톱 앱에 포함된 DSH CLI에서 다음 명령을 실행한 뒤 앱을 다시 여세요.

~~~sh
dsh plugin --profile desktop add "@openvulcan/dsh-openvulcan@latest"
~~~

#### Web

실행 중인 DSH 웹 서버를 중지한 뒤 플러그인을 설치하고 서버를 다시 시작하세요.

~~~sh
dsh plugin --profile web add "@openvulcan/dsh-openvulcan@latest"
dsh web
~~~

## 첫 모델 연결

1. 설정에서 모델 라이브러리를 열고 공급자를 추가하세요. 이미 등록한 공급자라면 다른 서비스는 **Add entry**로, 같은 서비스의 다른 계정은 **Add account**로 추가하세요.
2. 로그인하거나 API 키를 입력하고 모델을 활성화하세요. 채팅 입력창의 모델 메뉴에서 모델과 계정을 선택하세요.
3. 플러그인 목록에서 OpenVulcan의 구성 요소를 열고 기본 구성 요소는 켜 두세요. 모델 관리, 환경 변수, Vulcan 테마는 각각 켜거나 끌 수 있습니다.

## 주요 기능

### ⚙️ 공급자 및 계정

ChatGPT 요금제, OpenAI API, Codex 구독을 별도로 관리합니다. 채팅에서 현재 모델을 지원하는 계정으로 전환하고 공급자가 제공하는 잔여 사용량을 확인할 수 있습니다. 서비스를 숨겨도 계정별 모델 설정은 유지됩니다.

### 🎙️ 멀티모달 도구 및 검색

멀티모달 설정에서 지원 목록을 확인하세요. 음성 전사는 서비스에서 해당 모델을 허용한 뒤 구성된 모델 목록에서 활성화하세요. DSH 내장 웹 검색 및 페이지 가져오기 설정에서 Tavily를 선택할 수도 있습니다.

### 🧠 컨텍스트 압축

모델별 기본값을 지정하거나 사용량 표시 링을 눌러 현재 채팅의 압축 기준을 바꿀 수 있습니다. 새로 설치하면 200K, 256K, 272K, 373K, 500K, 1M 중 모델의 컨텍스트 한도 이내인 값만 표시됩니다. 기준에 도달하면 안전한 시점에 대화 기록을 압축하며 모델의 한도는 그대로 유지됩니다.

### 🔑 환경 변수 적용 범위

이름이 같으면 세션, 작업 공간, 전역 순으로 우선합니다. 비밀 값은 전용 대화 상자에 입력하세요. 원래 이름으로 주입하는 기능은 DSH가 실행하는 로컬 명령과 새 도구 터미널에만 적용되며 시스템이나 사용자의 환경 변수를 변경하지 않습니다. 허용된 프로세스가 실제 값을 읽을 수 있으므로 신뢰할 수 있는 작업에만 승인하세요.

### 🎨 Vulcan 작업 공간

일반 설정에서 테마를 선택하고 상단 바에서 글자 크기, 읽기 너비, 언어를 바꿀 수 있습니다. DSH 기본 화면을 유지하면서 다른 구성 요소를 사용해도 됩니다.

## 문서 및 참여 방법

[사용 안내서(중국어)](docs/guide.zh-CN.md) · [압축 설정(중국어)](docs/context-threshold.md) · [호환성 테스트(중국어)](docs/compatibility.md) · [서명된 모델 카탈로그](https://github.com/OpenVulcan/openvulcan-models)

코드와 번역 기여를 환영합니다. [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues)에 문제를 신고할 때는 DSH 및 플러그인 버전, 클라이언트, 재현 절차를 적고 인증 정보와 개인 정보는 삭제하세요.

## 라이선스

[MIT](LICENSE) · [타사 고지 사항](THIRD_PARTY_NOTICES.md)
