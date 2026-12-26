# kordoc

**모두 파싱해버리겠다.**

[![npm version](https://img.shields.io/npm/v/kordoc.svg)](https://www.npmjs.com/package/kordoc)
[![npm downloads](https://img.shields.io/npm/dm/kordoc.svg)](https://www.npmjs.com/package/kordoc)
[![GitHub stars](https://img.shields.io/github/stars/chrisryugj/kordoc?style=flat)](https://github.com/chrisryugj/kordoc/stargazers)
[![license](https://img.shields.io/npm/l/kordoc.svg)](LICENSE)
[![MCP Registry](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fregistry.modelcontextprotocol.io%2Fv0%2Fservers%3Fsearch%3Dio.github.chrisryugj%2Fkordoc%26version%3Dlatest&query=%24.servers%5B0%5D.server.version&label=MCP%20Registry&color=blue)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.chrisryugj/kordoc)

> *대한민국에서 둘째가라면 서러울 문서지옥. 거기서 7년 버틴 공무원이 만들었습니다.*

한국 공문서를 AI가 읽고 쓸 수 있게 합니다. HWP 3.x·5.x, HWPX, HWPML, PDF, XLS·XLSX, DOCX, PPT·PPTX, ODT, 이미지(PNG·JPG·WebP·TIFF·GIF·BMP·AVIF·HEIC·PCX)를 Markdown과 구조화 데이터로 바꾸고, Markdown에서 HWPX·HWP 공문서를 만듭니다. 라이브러리·CLI·HTTP API·MCP 서버로 씁니다.

[English](README-EN.md) · [Türkçe](README-TR.md) · [상세 사용법](docs/usage.md) · [벤치마크](docs/benchmarks.md) · [변경 이력](CHANGELOG.md)

![같은 법령 별표를 HWP·HWPX·PDF·스캔 이미지로 넣은 kordoc 실제 출력](docs/readme-hero.gif)

<sub>같은 법령 별표 한 건을 HWP·HWPX·PDF·스캔 이미지로 넣은 실제 출력입니다. 네 경우 모두 병합 칸(`rowspan`·`colspan`)을 같은 짜임의 표로 읽습니다. 스캔 이미지는 OCR이 자동으로 켜집니다.</sub>

- 📊 **PDF 공개 벤치 종합 0.966**: opendataloader-bench 200문서, 공개 리더보드(2026-09-29 기록) 12개 파서보다 높은 점수(4.26.11 측정). [측정 조건](docs/benchmarks/opendataloader-bench.md#pdf--markdown--opendataloader-bench)
- 🇰🇷 **한국 공문서 표 구조 100%**: 원본 HWPX 2,424문서의 보이는 표 **10,344개 전부 구조 일치**. [검증 결과](#검증-결과)
- 🧩 **ChatGPT·Claude 공식 플러그인 디렉터리 등재**: ChatGPT에서는 플러그인 메뉴에서 kordoc을 설치해 씁니다([사용법](#chatgpt-공식-플러그인)). Claude 디렉터리의 설치는 **1,700건 이상**입니다(2026. 11. 14. 집계). 공식 MCP 레지스트리에도 등록돼 있습니다.

쓸모 있었다면 GitHub ⭐ 하나 눌러주세요. 다른 사람이 이 도구를 찾는 데 도움이 됩니다.

영상: [설치부터 사용법까지](https://www.youtube.com/watch?v=KS_MBmh-cF4&list=PLRyhBXMKL7q0)(2026-12-14 판) · [양식 일괄 채우기 시연](https://www.youtube.com/watch?v=Q13GmgDcIw0&list=PLRyhBXMKL7q0) · [공개 벤치 측정 과정](https://www.youtube.com/watch?v=9kRbwiTRQLs&list=PLRyhBXMKL7q0)(2026-09-27 판, 1분 31초) · [다른 분들이 만든 영상](#영상)

**목차**: [설치](#설치) · [빠른 시작](#빠른-시작) · [주요 기능](#주요-기능) · [검증 결과](#검증-결과) · [최근 업데이트](#최근-업데이트) · [자주 묻는 질문](#자주-묻는-질문) · [문서·보안](#문서보안)

## 설치

Node.js **20 이상** · macOS / Linux / Windows

```bash
npm install kordoc
```

CLI는 설치 없이 `npx kordoc`으로 실행합니다. PDF 글은 패키지에 든 wasm 엔진으로 읽습니다. OCR·그림 형식 변환·QR 읽기 의존성은 기본으로 설치되며, `--omit=optional`로 빼면 해당 기능이 제한됩니다.

### AI 에이전트에 연결

| 쓰는 곳 | 방법 |
| --- | --- |
| 별도 MCP 설치 | [클라이언트별 설정 안내](docs/usage.md) |
| VS Code·Cursor | 아래 단추로 등록합니다 |
| Agent skills 마켓플레이스 | [아래](#agent-skills) · `.agents/plugins` 지원 에이전트, Codex, Claude Code |
| ChatGPT 앱 | [플러그인 디렉터리](https://chatgpt.com/plugins)에서 kordoc을 찾아 설치합니다 ([사용법](#chatgpt-공식-플러그인)) |
| Claude 앱 | 플러그인 디렉터리에서 kordoc을 찾아 설치합니다 |
| 그 밖의 MCP 클라이언트 | 공식 MCP 레지스트리 [`io.github.chrisryugj/kordoc`](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.chrisryugj/kordoc) 또는 [수동 등록](docs/usage.md) |

[![VS Code에 설치](https://img.shields.io/badge/VS_Code-kordoc_설치-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect/mcp/install?name=kordoc&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22kordoc%22%2C%22mcp%22%5D%7D) [![Cursor에 설치](https://img.shields.io/badge/Cursor-kordoc_설치-000000?style=flat-square&logo=cursor&logoColor=white)](https://cursor.com/en/install-mcp?name=kordoc&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImtvcmRvYyIsIm1jcCJdfQ%3D%3D)

클라이언트를 다시 시작하면 파싱·비교·생성·검수·렌더 등 **23개 도구**를 씁니다. 등록이 안 되면 [수동 MCP 등록과 설치 문제 해결](docs/usage.md)을 보세요.

### ChatGPT 공식 플러그인

ChatGPT 플러그인 디렉터리에 **kordoc**으로 등재돼 있습니다. 명령어를 몰라도 파일을 첨부하고 말로 요청하면 됩니다.

1. ChatGPT 왼쪽 메뉴에서 **플러그인**을 엽니다(웹·데스크톱·모바일). 주소는 [chatgpt.com/plugins](https://chatgpt.com/plugins)입니다.
2. **kordoc**을 검색해 선택하고 **플러그인 설치**를 누릅니다.
3. 대화에 파일을 첨부하고 `@kordoc`을 입력해 고른 뒤 할 일을 적습니다. 입력창의 **+**나 **플러그인**에서 골라도 됩니다.

| 하고 싶은 일 | 요청 예시 |
| --- | --- |
| 한글 파일 읽기 | `@kordoc 이 HWP 파일을 Markdown으로 바꿔줘` |
| 공문서 만들기 | `@kordoc 이 초안으로 보고서 양식 HWPX 만들어줘` |
| 서식 채우기 | `@kordoc 이 신청서 서식의 빈칸을 채워줘. 신청인은 홍길동, 신청일은 2026. 12. 25.` |
| 문구 고치기 | `@kordoc 이 문서의 "접수 마감"을 "신청 마감"으로 바꿔줘. 서식은 그대로 두고` |

플러그인은 ChatGPT의 코드 실행 환경에서 kordoc CLI를 실행합니다(Node.js 20 이상, 처음에 npm 내려받기 필요). 문서는 그 환경에서 처리하며 개발자에게 전송하지 않습니다. 설치 단추는 요금제·지역·회사 계정 설정에 따라 보이지 않을 수 있습니다([OpenAI 도움말](https://help.openai.com/ko-kr/articles/20001256-plugins-in-chatgpt)).

### Agent skills

Codex 목록은 [`.agents/plugins/marketplace.json`](.agents/plugins/marketplace.json)에서 확인할 수 있습니다.

Codex는 스킬과 로컬 MCP 서버를 함께 설치합니다. [Claude 공식 디렉터리](https://claude.ai/customize/plugins/id/23a6b941-e118-4efc-8a7a-1e226272277a%40anthropic-plugin-directory)와 Claude Code에서는 스킬을 설치합니다. [Claude용 사용 안내](plugins/kordoc/README.md)에서 실행 환경과 예시를 확인하세요.

```sh
codex plugin marketplace add chrisryugj/kordoc
codex plugin add kordoc@kordoc

claude plugin marketplace add chrisryugj/kordoc
claude plugin install kordoc@kordoc
```

## 빠른 시작

### CLI

```bash
npx kordoc 문서.hwpx -o 문서.md
npx kordoc *.pdf --jobs 4 -d ./결과
npx kordoc 문서.pdf --format json --pages 1-3
npx kordoc 스캔본.pdf --ocr-mode on -o 스캔본.md
npx kordoc generate 보고서.md --preset 보고서 -o 보고서.hwpx
npx kordoc to-hwpx 문서.hwp -o 문서.hwpx
npx kordoc to-hwpx ./옛문서   # 폴더째(하위 폴더까지): 각 파일 옆에 .hwpx, 이미 있으면 건너뜀
npx kordoc 문서.pdf -o 문서.hwpx   # PDF·DOCX 등도 읽은 내용으로 HWPX (그림 포함)
npx kordoc pack build 보고서1.hwpx 보고서2.hwpx 보고서3.hwpx --name 광양시 -o 광양시.kpack   # 기관팩 (docs/agency-pack.md)
npx kordoc generate 새보고서.md --pack 광양시.kpack -o 새보고서.hwpx
npx kordoc fill --template gian -j 값.json -o 기안문.hwpx
npx kordoc fill 통지서.hwpx --rows 명단.xlsx --out-dir 결과 --name "{성명}"   # 명단 한 줄마다 한 장씩 (첫 줄은 서식 칸 이름)
npx kordoc lint 보고서.hwpx --gate --preset 보고서
```

`--jobs`는 파일 단위 병렬 변환이며 메모리 사용도 늘어납니다. [병렬 변환 안내](docs/parallel-batch.md)

### JavaScript / TypeScript

```typescript
import { parse, markdownToHwpx } from "kordoc"
import { writeFile } from "node:fs/promises"

const result = await parse("문서.hwpx")
if (result.success) {
  console.log(result.markdown)
  // result.blocks: 구조화 데이터, result.metadata: 문서 정보
}

const hwpx = await markdownToHwpx("# 추진계획\n\n본문", {
  gongmun: { preset: "보고서" },
})
await writeFile("보고서.hwpx", Buffer.from(hwpx))
```

[파싱 옵션·API·양식·렌더 예제](docs/usage.md#-빠른-시작) · Python·Java에서는 [Python SDK](sdk/python/README.md)·[Java SDK](sdk/java/README.md)

## 주요 기능

- **읽기**: 문서 → Markdown·IR·쪽별 본문·RAG 청크, 로컬 OCR(손글씨 인식 포함), 그림 속 QR 값(`--qr-codes`), 그림 형식 통일(`--image-format png|webp`), 차트 값은 표로·SmartArt는 목록으로(`--charts`, HWP·HWPX·DOCX·PPTX·XLSX·ODT), 차트 그림을 PNG·WebP 로(`--chart-images`, HWP·HWPX, `@rhwp/core`·`sharp` 필요)
- **비교·편집**: 블록·셀 단위 비교, HWPX·HWP 서식 보존 패치, 견본 서식 그대로 새 내용 쓰기
- **작성**: Markdown → HWPX·HWP(HWP는 `npm install @rhwp/core` 뒤 `-o 문서.hwp`), 공문서 프리셋·부서 서식 견본(`--template`)·보고서 PDF 모양 따르기(`--layout`), 목차 쪽 번호, 표·수식·차트
- **변환**: HWP 5.x → HWPX 서식 그대로(글꼴·문단 모양·표·그림·도형·수식·머리말·각주·차트, 배포용·변경 추적 문서 포함). PDF·DOCX 등은 `-o 문서.hwpx`로 읽은 내용을 HWPX로
- **[기관팩](docs/agency-pack.md)**: 우리 기관 문서 몇 건으로 서식 묶음(`.kpack`)을 만들어 그 서식대로 새 문서 작성
- **양식**: 필드·누름틀 채우기, 표준 기안문 2종, 도장 날인
- **검수**: 표기법·공공언어, 구성·AI 문체 게이트, 예산 산출근거 검산, 열린 문서 블록 단위 검수(`lint-blocks`)
- **보기·보안**: HWPX·HWP 미리보기·영역 추출, 개인정보 마스킹(인명·주소는 학습 모델 opt-in `--model`)

서식 보존 패치용 Markdown은 `--keep-layout-tables`로 추출합니다. 적용하지 못한 편집은 건너뛴 사유로 보고합니다. [서식 보존 편집](docs/usage.md#서식-보존-편집) · [CLI 전체](docs/usage.md#-cli)

## 검증 결과

고정 코퍼스와 참조 기준으로 측정한 결과입니다. 4.26.17(2026-12-26) 코드로 쟀습니다. HWPX 렌더 배치는 4.26.11(2026-12-24), 한글 화면 대조 80문서는 4.24.29(2026-10-31) 때 확인한 값입니다.

| 대상 | 규모 | 결과 |
| --- | --- | --- |
| HWPX | 2,424문서 · 10,344표 | 표 구조 일치 **10,344/10,344 · 100%** |
| HWP 5.x ↔ HWPX | 1,130쌍 · 4,314표 | 짝 문서의 표 구조 일치 **100%** |
| HWP 5.x → HWPX<br>변환 | 한글 저장 짝 264쌍 (속성 대조 232쌍) | 속성 일치 **99.21%** · 완전 일치 **70/232** · 글 **264/264** · 한글 화면 대조 80문서 |
| PDF 글 | 745쌍 | 글자 재현율 **99.902%** · 정확도 **99.690%** · 읽기 순서 **99.535%** · 어절 F1 **99.372%** |
| PDF 표 | 709쌍 · 2,334표 | 표 탐지 **99.79%** · 구조 일치 **98.59%** · 칸 F1 **0.9929** |
| HWPX 재조판 | 다중줄 25,187문단 (12개 폴더) | 모든 줄 시작 일치 **24,971/25,187 · 99.14%** |
| PDF 중첩표 (텍스트층) | 29문서 · 101표 | 구조·칸 내용 **101/101 · 100%** |
| 법령 별표 | 272건 · 346표 | HWP **346/346**, PDF **343/346 · 99.13%** |
| PDF 전체 | 1,911문서 중 1,729건 채점 | 글 커버리지 **99.81%** |
| OCR | 53문서 · 102쪽 · 65표 | CER **0.0184** · 글자 재현율 **99.49%** · 표 구조 일치 **34/65** |
| KoOCR-Bench v2.0c (외부) | 공개 877쪽 (표·글·손글씨·순서) | 종합 기본값 **0.911** · 표 **0.922** · 글 **0.868** · 손글씨 **0.922** · 순서 **0.922** · 제목 재현율 0.930 |
| opendataloader-bench | PDF 200문서 | 종합 기본값 **0.966** · `ocr: true` **0.967** · OCR 끔 0.940 |
| HWPX 렌더 배치 | 한컴 PDF 짝 1,565문서(쪽 수 일치 1,519) · 글 조각 128,486 · 그림 5,227 | 글 위치(±1.5pt) **123,814 · 96.4%** · 그림 위치(±2pt) **5,108 · 97.7%** |

표 구조 점수와 셀 내용·화면 재현은 별도 지표입니다. 중첩표 100%는 위 101표에 한정하며 전체 PDF·조판의 완전 일치를 뜻하지 않습니다. 채점 범위·제외 기준·옵션별 수치·재현 방법은 [벤치마크 상세](docs/benchmarks.md)에 있습니다.

## 최근 업데이트

최신 배포: **[4.26.18](https://github.com/chrisryugj/kordoc/releases/tag/v4.26.18)** · 2026-12-27

| 버전 | 바뀐 점 | 실측 변화 |
| --- | --- | --- |
| 4.26.18 | **쪽마다 열 수가 다르게 나뉜 PDF 표를 한 표로 합치고, 선도 머리 줄도 없는 명부를 표로 읽습니다.** 신고서와 신청서에서 옆 칸 글과 합쳐지던 칸, 하위 항목 줄이 제목으로 나오던 것, 조문 PDF 의 쪽별 결과와 항의 단계를 고쳤습니다. 압축 해제 상한 밖에서 DOCX 파트를 풀 수 있던 것을 막았고, 쪽을 띄엄띄엄 고르면 `pages` 에서 고르지 않은 번호가 빠집니다. 외부 기여 4건이 들어 있습니다 | PDF 표 709쌍의 칸 F1(원본과 비교) 0.9929 → **0.9941**, 구조 일치 98.59 → **98.71%**; 제목으로 나온 줄 28,544 → **24,378개**(PDF 2,111건); 계열 45개인 분산형 차트의 빈칸 59,400 → **0칸** |
| 4.26.17 | **시험지처럼 두 단 사이에 선을 그은 PDF 를 단마다 읽습니다.** 선으로 그린 표의 몇 칸에만 클립이 깔린 PDF 에서 표가 조각으로 나뉘고 빈칸이 남던 것, 번호 목록 줄과 차례 줄이 제목으로 나오던 것을 고쳤습니다. 양식 채우기의 날짜 서식에 요일과 시각(`yyyy. m. d.(ddd) hh:mm`)을 쓸 수 있고, ODT 의 양식 컨트롤 값과 UTF-16 으로 적은 오피스 문서를 읽습니다. 외부 기여 9건이 들어 있습니다 | 시험지 네 건의 읽는 차례(원본과 비교) 0.865~0.963 → **0.973~0.986**; 계획서 한 건의 표 빈칸 742 → **78칸**; 제목으로 나온 줄 29,658 → **28,544개**(PDF 2,111건); 문서 그림 877쪽의 읽는 차례 0.910 → **0.922** |
| 4.26.16 | **PDF 의 목록과 상자가 든 쪽을 원본의 차례대로 읽습니다.** 업무계획서의 `○ 용역 착수 … : ’26. 1.` 같은 목록에서 날짜가 할 일과 떨어져 나오거나 목록이 표가 되던 것을 고쳤고, 쪽 가운데의 상자가 본문 뒤로 밀리지 않습니다. `1,172` 뒤에 작게 올려 적은 `50%` 를 `1,17250%` 로 합치지 않고 `<sup>` 로 남깁니다. 4.26.15 에는 워커 스레드에서 돌리던 OCR 을 취소하면 프로세스가 죽을 수 있는 결함이 있으니, 그렇게 쓰는 서버나 앱은 올리기를 권합니다 | 할 일과 떨어져 나온 값 2,276 → **209곳**, 아래쪽 글보다 늦게 나온 위쪽 글 516 → **55곳**(PDF 2,111건); 취소한 뒤 죽은 프로세스(GPU 없이 16번) 13 → **0번**; OCR 글자 오류율 1.94 → **1.84%** |
| 4.26.15 | **스캔 문서의 OCR 이 빨라지고, PDF 의 문단이 원본에 더 가까워졌습니다.** 스캔 PDF 와 이미지의 글줄을 여러 CPU 워커와 맥의 GPU 로 나눠 읽습니다. 메모리는 약 300MB 더 쓰고, `KORDOC_ORT_PROVIDERS=cpu` 와 `KORDOC_ORT_THREADS=2` 를 함께 주면 종전만큼만 씁니다. PDF 에서 줄이 바뀐 문장이 새 문단으로 끊기거나 다음 항목과 합쳐지던 곳이 줄었고, HWP·HWPX 의 쪽 번호가 한컴 PDF 와 더 많이 맞습니다. 엑셀에 숨긴 시트·행·열의 글을 알리고, 양식을 채울 때 `02-450-7114~5` 같은 값을 다른 번호로 바꾸지 않습니다 | 스캔 10쪽 OCR(맥미니 M4) 25.5 → **17.7초**, 13.4 → **7.8초**; 원본에 없는 자리에서 끊긴 PDF 문단 724 → **435곳**(765문서); 쪽 수가 한컴 PDF 와 같은 문서 4,515 → **4,553**(4,665문서); OCR 글자 오류율 2.05 → **1.94%** |
| 4.26.14 | **PDF 에 흰 글자로 숨긴 글을 알립니다.** 사람 눈에는 보이지 않는데 AI 에게는 전달되는 글을 블록 표시와 경고로 알리고, 글은 빼지 않습니다. 워드와 파워포인트에 끼운 엑셀 개체는 `charts` 옵션으로 시트 표가 되고, 파워포인트에 끼운 개체의 미리보기 그림이 나옵니다. 워드에서 그림에 단 각주가 빠지지 않고, 옛 엑셀(XLS)의 제목·지은이·날짜를 읽습니다. 값을 채운 서식 표에서 목록에 없던 칸도 나옵니다 | 흰 종이의 흰 글자를 찾은 PDF 0 → **126건**(2,111건 가운데), 문서 정보를 읽은 XLS 0 → **14건**(20건 가운데) |
| 4.26.13 | **HWP·HWPX 의 쪽 번호가 한컴 PDF 와 더 많이 맞습니다.** 표의 바깥 여백이 음수로 저장된 332쪽 보고서가 942쪽으로 나오던 것, 해설이 미주에 든 시험지의 쪽 수가 절반만 나오던 것, 단 수가 중간에 바뀌는 문서에서 쪽이 늘던 것을 고쳤습니다. 쪽 미리보기에서는 다음 쪽으로 넘어간 칸의 글이 겹치지 않고, 캡션이 있는 표 뒤의 표가 다음 쪽으로 밀리지 않습니다 | 쪽 수가 한컴 PDF 와 같은 문서 4,428 → **4,472**(4,666문서), 쪽 미리보기에서 1pt 안에 놓인 낱말 91.88 → **93.17%**(4,640문서) |

이전 버전과 상세 내용은 [변경 이력](CHANGELOG.md)에 있습니다.

## 자주 묻는 질문

**Q. HWP·HWPX 파일을 Markdown으로 바꾸려면?**
`npx kordoc 문서.hwp -o 문서.md`를 실행합니다. 한컴오피스 없이 파일을 직접 읽으며, 여러 파일은 `npx kordoc *.hwpx -d ./output`으로 함께 바꿉니다.

**Q. ChatGPT·Claude·Cursor 같은 AI가 한글 문서를 읽게 하려면?**
ChatGPT에서는 플러그인 디렉터리에서 [kordoc을 설치](#chatgpt-공식-플러그인)하세요. Claude에서는 [KorDoc 스킬](plugins/kordoc/README.md)을 사용하세요. Cursor에서는 위의 설치 단추로 등록하세요.

**Q. 인터넷이 막힌 폐쇄망에서도 되나요?**
됩니다. `KORDOC_OFFLINE=1`이 외부 통신을 모두 막고, OCR도 API 키 없이 그 컴퓨터 안에서 돕니다. [폐쇄망 설치](docs/offline-deployment.md)

**Q. RAG 색인용으로 쓸 수 있나요?**
`--format chunks`가 제목 경로를 붙인 구조 청크와 독립 표 청크를 냅니다. 표를 HTML 없이 받으려면 `--table-format gfm`(API는 `tableFormat: "gfm"`)을 씁니다. Python·Java에서는 [Python SDK](sdk/python/README.md)·[Java SDK](sdk/java/README.md)로 부릅니다.

**Q. OCR 줄 좌표나 다른 모델이 필요하면?**
`--ocr-mode on --ocr-lines --format json`이 줄별 상자·신뢰도를 내고(`--ocr-line-candidates 3`이면 줄마다 상위 읽기 후보와 확률도, `--ocr-chars 3`이면 글자마다 신뢰도·상자·대안도), `--ocr-det`·`--ocr-det-long-side`로 검출 모델과 해상도를, `--ocr-rec handwriting|auto`로 손글씨 인식 모델을 고릅니다. `--page-images png`는 OCR 경로가 읽은 페이지를 이미지로 함께 냅니다. [OCR 줄·모델 선택](docs/usage.md#ocr-줄모델-선택)

## 문서·보안

- Node.js 24.15 이상에서 `kordoc serve`로 단건 파싱과 비동기 작업을 실행합니다. [HTTP API 사용법](docs/http-api.md)
- [상세 사용법](docs/usage.md): 전체 CLI·MCP 도구·API·지원 포맷
- [Java SDK](sdk/java/README.md) · [Python SDK](sdk/python/README.md): 상주 엔진 워커로 Java·Python 시스템에서 파싱 ([워커 프로토콜](docs/parse-worker-protocol.md))
- [공문서 생성 가이드](docs/gongmunseo-engine-spec.md) · [아키텍처](docs/architecture.md)
- [폐쇄망 설치](docs/offline-deployment.md): `KORDOC_OFFLINE=1`, MCP 접근 범위 `KORDOC_ROOT`
- [gVisor 샌드박스](docs/sandbox.md): 파서를 gVisor 안에서 실행해 호스트 보호(Linux, `KORDOC_SANDBOX=gvisor`·`docker --runtime=runsc`)
- [보안 정책](SECURITY.md) · [라이선스 MIT](LICENSE) · [오픈소스 고지](NOTICE)

## 영상

만든 사람 채널 [딴짓하는 류주임](https://www.youtube.com/@chris_gomdori) · [한글 파일 · 보고서 영상 모아 보기](https://www.youtube.com/playlist?list=PLRyhBXMKL7q0)

- [설치부터 사용법까지: 클로드로 한글 파일 읽고 만들기](https://youtu.be/KS_MBmh-cF4)
- [한글 문서를 AI가 읽게: 양식 일괄 채우기 시연(7월판)](https://youtu.be/Q13GmgDcIw0)
- [한글(HWP) 표를 모양 그대로 AI에: kordoc 4.24](https://youtu.be/pWPcBzrveXU)
- [Codex에 법령·통계·한글 문서 MCP 연결하기](https://youtu.be/12V5HomyZf8)
- [kordoc 공개 벤치마크 결과](https://youtu.be/9kRbwiTRQLs)
- [한글 별표 하나에서 정부 우수사례까지: 만든 과정](https://youtu.be/zFDznn2rkGo)

다른 분들이 만든 영상(2026. 12. 18. 유튜브 검색 기준, 설명란에 이 저장소 주소가 있는 영상)

- 진형랩: [한글 파일 클로드로 읽고 쓰기 | 기안문·보고서까지 써 주는 무료 오픈소스 kordoc](https://youtu.be/LW8FMoOFfMo)
- Solostack: [HWP 쓰는 공무원, 해방? | AI 공문 채우기 5가지 30번 돌려 봤어요](https://youtu.be/4_It40OYhz4)
- 넥스트플랫폼: [클로드 코드 비법 따라하기 P2: 한글-마크다운 AI 문서 변환기](https://youtu.be/EN6USVtCxfQ)
- Decoded AI: [kordoc으로 한국 문서 지옥 탈출](https://youtu.be/Bz3cfKgH4Do)

빠진 영상이 있으면 이슈로 알려 주세요.

## Star History

<a href="https://star-history.dera.page/#chrisryugj/kordoc&type=timeline&legend=bottom-right">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://star-history.dera.page/svg?repos=chrisryugj/kordoc&type=timeline&theme=dark&legend=top-left" />
    <source media="(prefers-color-scheme: light)" srcset="https://star-history.dera.page/svg?repos=chrisryugj/kordoc&type=timeline&legend=top-left" />
    <img alt="Star History Chart" src="https://star-history.dera.page/svg?repos=chrisryugj/kordoc&type=timeline&legend=top-left" />
  </picture>
</a>

## 만든 사람

대한민국 지방공무원. 광진구청에서 7년간 HWP 파일과 싸우다가 이걸 만들었습니다. 5개 공공 프로젝트에서 수천 건의 실제 관공서 문서를 파싱하며 검증했습니다.

라이선스: [MIT](LICENSE)
