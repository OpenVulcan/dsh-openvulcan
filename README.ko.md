<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="84" />

# OpenVulcan for DeepSeek Harness

**DSH 데스크톱과 웹에서 프로젝트를 정리하고 모델과 계정을 전환하며 필요한 개발 도구를 추가하세요.**

[![npm](https://img.shields.io/npm/v/dsh-openvulcan)](https://www.npmjs.com/package/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | **한국어** | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

[설치 및 업데이트](#설치-및-업데이트) · [프로젝트 그룹과 테마](#프로젝트-그룹과-테마) · [공급자 및 계정](#공급자-및-계정) · [사용량 통계](#사용량-통계) · [VulcanSkills](#vulcanskills) · [명령줄 설치 및 업데이트](#명령줄-설치-및-업데이트)

</div>

![그룹별 프로젝트와 상시 검색창이 있는 Vulcan 다크 테마](docs/screenshots/workspace.png)

*DSH에서 OpenVulcan 개발 버전을 실행하고 예시 데이터로 촬영한 화면입니다. npm에 배포된 버전과 기능이 다를 수 있습니다.*

## 설치 및 업데이트

**DSH 0.4.0-rc.1 이상**이 필요합니다.

DSH `0.4.0-rc.2`와 `0.4.1-alpha.1`의 변경 사항을 검토했습니다. OpenVulcan 0.1.48에서는 추가 DeepSeek 계정 인증과 생성된 미디어 파일 저장에 새 API를 사용합니다. DSH 변경 사항에 따라 테스트할 기능을 선정하는 방법은 [호환성 검증 기록(중국어)](docs/compatibility.md)에서 확인할 수 있습니다.

DSH 플러그인 화면에서 **Add plugin**을 선택하고 아래 패키지 이름을 붙여 넣으세요. 게시자와 버전을 확인한 후 설치하세요.

~~~text
dsh-openvulcan
~~~

한 패키지만 설치하세요. 기존 `@openvulcan/dsh-openvulcan` 사용자는 설정을 유지하면서 그대로 업데이트할 수 있습니다.

OpenVulcan은 오픈 소스 플러그인입니다. 별도의 OpenVulcan 가입 없이 기존 공급자 계정을 사용하세요. 모델 이용 범위와 한도, 요금은 공급자가 정합니다.

### 첫 모델 연결

1. 설정에서 모델 라이브러리를 열고 공급자를 추가하세요. 이미 등록한 공급자라면 다른 서비스는 **Add entry**로, 같은 서비스의 다른 계정은 **Add account**로 추가하세요.
2. 로그인하거나 API 키를 입력하고 모델을 활성화하세요. 채팅 입력창의 모델 메뉴에서 모델과 계정을 선택하세요.

플러그인 목록에서 OpenVulcan 설정을 열고 기본 구성 요소를 켜 두세요. 모델 관리, 프로젝트 그룹, 사용량 통계, 보관함 관리, 알림, VulcanSkills, 환경 변수, Vulcan 테마는 따로 켜거나 끌 수 있습니다.

**Settings → Notifications**에서 백그라운드 응답 완료 알림과 실패 알림을 따로 설정하세요. 알림을 클릭하면 해당 대화로 돌아갑니다. 기기별로 알림은 기본적으로 꺼져 있으며, 켜도 대화 제목은 기본적으로 표시되지 않습니다.

## 프로젝트 그룹과 테마

설정에서 **Project groups → Group by project**를 선택하세요. 여러 작업 공간을 선택해 그룹을 만들거나 사이드바에서 프로젝트를 원하는 그룹으로 끌어 놓으세요. 프로젝트나 그룹을 상단에 고정할 수도 있습니다. DSH 기본 레이아웃으로 돌아가도 그룹과 순서는 유지되며 파일 위치는 바뀌지 않습니다.

Vulcan 레이아웃에서는 새 세션 버튼 아래에 프로젝트 및 세션 검색창이 항상 표시됩니다. 오른쪽 버튼으로 보기를 변경하거나 작업 공간을 추가하세요. 일반 설정에서 테마를 선택하고 상단 바에서 글자 크기, 읽기 너비, 언어를 바꿀 수 있습니다. DSH 기본 화면을 유지하면서 다른 구성 요소를 사용해도 됩니다.

설정 바로 위의 아이콘으로 모델 관리를 엽니다. 채팅 하단에는 계정 사용량, 대화 턴 수와 컨텍스트 사용량이 표시됩니다. 오른쪽 GitHub 아이콘을 누르면 이 저장소가 열립니다. npm에 호환되는 새 버전이 있으면 오른쪽 아래 알림을 클릭해 플러그인 상세 화면에서 업데이트를 확인할 수 있습니다.

## 공급자 및 계정

모델 라이브러리에는 전체 목록이 남습니다. **DSH와 DSH 모델 목록을 사용하는 기본 플러그인에는 활성화한 채팅 모델만 표시됩니다.** 서비스에서 허용할 모델을 정한 후 계정별로 범위를 좁힐 수 있습니다.

ChatGPT 요금제, OpenAI API, Codex 구독을 별도로 관리합니다. 채팅에서 현재 모델을 지원하는 계정으로 전환하고 공급자가 제공하는 잔여 사용량을 확인할 수 있습니다. 서비스를 숨겨도 계정별 모델 설정은 유지됩니다.

OpenAI API 계정으로 이미지 생성과 음성 전사도 이용할 수 있습니다. Codex 또는 ChatGPT 모델을 펼치면 계정에 따라 고속 또는 초고속을 선택할 수 있습니다. 기본 속도는 표준이며 속도를 높이면 크레딧이 더 많이 소모될 수 있습니다.

모델 카탈로그는 읽기 전용입니다. OpenVulcan이 관리하는 서비스에서는 새로 지원하는 채팅 모델이 자동으로 활성화됩니다. 서비스별 모델 설정에서 모델을 끄거나 ID로 직접 추가할 수 있습니다. 업데이트 후에도 기존 설정과 비활성화 상태가 유지됩니다. OpenDesign 계정은 로그인이 완료되면 표시됩니다.

![OpenAI API와 Codex 구독 항목 및 사용 한도 예시](docs/screenshots/accounts.png)

## 사용량 통계

설정에서 사용량 통계를 열고 연간 히트맵에서 날짜를 선택하면 해당 날짜의 요청을 확인할 수 있습니다. 모델, 제공업체, 계정별로 집계하거나 같은 서비스의 계정을 합쳐 볼 수 있습니다. 매일 갱신하는 단가표와 요청별 컨텍스트 길이, 시간대, 캐시 사용량으로 비용을 추산합니다. 모델 별칭에 참조 모델이나 직접 입력한 단가를 연결할 수 있습니다. 가격을 알 수 없는 요청은 합계에서 제외합니다.

보관함 관리에서 프로젝트별로 대화를 찾고 여러 대화를 한 번에 복원할 수 있습니다. 영구 삭제 전에 함께 삭제되는 세션을 확인하세요. 사용량 통계는 별도로 저장됩니다. 데이터 관리에서 지정한 날짜 이전의 기록을 지워도 해당 날짜의 기록은 남습니다.

![토큰 사용 추이, 연간 히트맵 및 최근 요청](docs/screenshots/usage.png)

## VulcanSkills

스킬 관리자는 플러그인에 포함되어 있습니다. **Settings → VulcanSkills → Official skills**에서 [CodeKit](https://github.com/OpenVulcan/vulcanskills-codekit)을 설치하면 로컬 코드를 검색할 수 있습니다. 채팅에서 `/codekit`으로 안내서를 불러온 다음 저장소 구조나 파일의 구문 트리를 요청하세요.

로컬 문서를 다루려면 DSH 데스크톱의 공식 스킬 목록에서 [Vulcan Work](https://github.com/OpenVulcan/vulcanskills-work)를 설치하세요. `/vulcan-work`를 입력하면 PDF 양식 작성, Excel 수식 검토, Word 및 PowerPoint 파일 편집을 요청할 수 있습니다. Work와 CodeKit은 필요에 따라 따로 설치하고 업데이트할 수 있습니다.

스킬을 펼치면 도구별 호출 방식을 설정할 수 있습니다. 예를 들어 `repo_map`은 직접 호출하고, `ast_tree`는 필요할 때 `vulcan_skills_call`을 통해 찾아서 호출합니다. 긴 결과는 미리 보기와 함께 제공되며 전체 내용을 페이지 단위로 읽을 수 있습니다.

![CodeKit의 명시적 도구 6개와 암시적 동작 1개](docs/screenshots/vulcanskills.png)

**Add skill**에서 DSH 호스트의 로컬 디렉터리, `.tgz` 파일 또는 버전을 지정한 `npm:패키지명@버전`으로 스킬을 설치할 수 있습니다. 신뢰할 수 있는 출처만 사용하세요.

## 멀티모달 도구 및 검색

채팅 모델을 그대로 사용하면서 이미지 생성과 음성 전사, 웹 검색에 서로 다른 공급자를 지정할 수 있습니다.

멀티모달 설정에서 모델을 선택하거나 기본값으로 지정해야 AI가 사용할 수 있습니다. 새 모델은 기본적으로 꺼져 있습니다. 용도별로 여러 모델을 선택하고 각 모델의 계정을 전환할 수 있습니다. 검색과 웹페이지 가져오기는 DSH 서비스 설정을 따릅니다. `openvulcan-video-gen` 등의 전용 스킬은 해당 용도에 선택한 모델과 기본 모델을 자동으로 불러옵니다. 전체 선택 목록은 `openvulcan-media-list`로 확인하세요.

![DSH 웹 검색 서비스로 선택한 Tavily](docs/screenshots/multimodal.png)

### Qwen Token Plan

동영상은 HappyWan과 Wan 3.0, 이미지는 Qwen Image 3.0 Pro와 Wan 2.7, 음성 인식과 합성은 Qwen Audio를 사용할 수 있습니다.

![Qwen Token Plan 동영상 모델 중 HappyWan을 기본값으로 지정](docs/screenshots/token-plan.png)

### Token Rhythm

모델 라이브러리에 Token Rhythm API 키를 추가하면 한 계정으로 채팅과 이미지 및 동영상 생성을 이용할 수 있습니다. 멀티모달 설정에서 이미지에는 Qwen Image 또는 Wan을, 동영상에는 HappyWan 또는 Wan 3.0을 선택하세요. Testing 표시가 있는 모델은 계정 권한에 따라 이용이 제한될 수 있습니다.

![Token Rhythm 계정에서 사용할 수 있는 채팅 모델과 이미지 및 동영상 도구](docs/screenshots/tokenrhythm.png)

## 컨텍스트 압축

컨텍스트 한도가 **1M**인 모델에서 사용량 표시 링을 눌러 **500K**를 선택하세요. 현재 채팅의 사용량이 500K에 도달하면 다음 안전한 시점에 대화 기록을 압축합니다. 한도는 1M으로 유지됩니다. 모델별 기본값을 지정할 수 있고, 메뉴에는 한도 이내의 프리셋과 사용자 지정 값만 표시됩니다.

![컨텍스트 한도 1M에서 현재 채팅의 압축 기준을 500K로 설정](docs/screenshots/compaction.png)

## 환경 변수 적용 범위

이름이 같으면 세션, 작업 공간, 전역 순으로 우선합니다. 비밀 값은 전용 대화 상자에 입력하세요. 원래 이름으로 주입하는 기능은 DSH가 실행하는 로컬 명령과 새 도구 터미널에만 적용되며 시스템이나 사용자의 환경 변수를 변경하지 않습니다. 허용된 프로세스가 실제 값을 읽을 수 있으므로 신뢰할 수 있는 작업에만 승인하세요.

![범위별 환경 변수와 숨긴 값 및 MCP 참조](docs/screenshots/environment.png)

## 명령줄 설치 및 업데이트

데스크톱과 웹은 각각 별도의 플러그인 프로필을 사용합니다. 사용 중인 클라이언트에 맞는 명령을 선택하세요. 업데이트할 때도 같은 명령을 실행하면 됩니다.

### Desktop

앱을 완전히 종료하고 데스크톱 앱에 포함된 DSH CLI에서 다음 명령을 실행한 뒤 앱을 다시 여세요.

~~~sh
dsh plugin --profile desktop add "dsh-openvulcan@latest"
~~~

### Web

실행 중인 DSH 웹 서버를 중지한 뒤 플러그인을 설치하고 서버를 다시 시작하세요.

~~~sh
dsh plugin --profile web add dsh-openvulcan
dsh web
~~~

## 문서 및 참여 방법

[사용 안내서(중국어)](docs/guide.zh-CN.md) · [VulcanSkills 및 CodeKit 안내서 (중국어)](docs/codekit-and-skills.md) · [압축 설정(중국어)](docs/context-threshold.md) · [호환성 테스트(중국어)](docs/compatibility.md) · [서명된 모델 카탈로그](https://github.com/OpenVulcan/openvulcan-models)

코드와 번역 기여를 환영합니다. [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues)에 문제를 신고할 때는 DSH 및 플러그인 버전, 클라이언트, 재현 절차를 적고 인증 정보와 개인 정보는 삭제하세요.

## 라이선스

[MIT](LICENSE) · [타사 고지 사항](THIRD_PARTY_NOTICES.md)

이 프로젝트는 [DSH Plugin](https://dsh-plugin.org/)이 이 저장소를 등록하고 해당 사이트에 플러그인 정보를 표시하는 것을 허용합니다.
