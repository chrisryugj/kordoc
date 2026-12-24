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

- 📊 **PDF 공개 벤치 종합 0.965**: opendataloader-bench 200문서, 공개 리더보드(2026-09-29 기록) 12개 파서보다 높은 점수(4.24.50 측정). [측정 조건](docs/benchmarks/opendataloader-bench.md#pdf--markdown--opendataloader-bench)
- 🇰🇷 **한국 공문서 표 구조 100%**: 원본 HWPX 2,424문서의 보이는 표 **10,344개 전부 구조 일치**. [검증 결과](#검증-결과)
- 🧩 **Claude 플러그인 디렉터리 게시**: 설치 **1,700건 이상**(2026. 11. 14. 집계). 공식 MCP 레지스트리에도 등록돼 있습니다.

쓸모 있었다면 GitHub ⭐ 하나 눌러주세요. 다른 사람이 이 도구를 찾는 데 도움이 됩니다.

영상: [설치부터 사용법까지](https://youtu.be/KS_MBmh-cF4)(2026-12-14 판) · [양식 일괄 채우기 시연](https://youtu.be/Q13GmgDcIw0) · [공개 벤치 측정 과정](https://youtu.be/9kRbwiTRQLs)(2026-09-27 판, 1분 31초) · [다른 분들이 만든 영상](#영상)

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
| Claude 앱 | 플러그인 디렉터리에서 kordoc을 찾아 설치합니다 |
| 그 밖의 MCP 클라이언트 | 공식 MCP 레지스트리 [`io.github.chrisryugj/kordoc`](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.chrisryugj/kordoc) 또는 [수동 등록](docs/usage.md) |

[![VS Code에 설치](https://img.shields.io/badge/VS_Code-kordoc_설치-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect/mcp/install?name=kordoc&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22kordoc%22%2C%22mcp%22%5D%7D) [![Cursor에 설치](https://img.shields.io/badge/Cursor-kordoc_설치-000000?style=flat-square&logo=cursor&logoColor=white)](https://cursor.com/en/install-mcp?name=kordoc&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImtvcmRvYyIsIm1jcCJdfQ%3D%3D)

클라이언트를 다시 시작하면 파싱·비교·생성·검수·렌더 등 **23개 도구**를 씁니다. 등록이 안 되면 [수동 MCP 등록과 설치 문제 해결](docs/usage.md)을 보세요.

### Agent skills

Codex 목록은 [`.agents/plugins/marketplace.json`](.agents/plugins/marketplace.json)에서 확인할 수 있습니다.

Codex는 스킬과 로컬 MCP 서버를 함께 설치합니다. [Claude 공식 디렉터리](https://claude.ai/customize/plugins/id/23a6b941-e118-4efc-8a7a-1e226272277a)와 Claude Code에서는 스킬을 설치합니다. [Claude용 사용 안내](plugins/kordoc/README.md)에서 실행 환경과 예시를 확인하세요.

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

고정 코퍼스와 참조 기준으로 측정한 결과입니다. 측정판: 기본 4.22.14(2026-10-19) · 렌더 배치·별표 4.24.24(2026-10-30) · HWP → HWPX 변환 4.24.29(2026-10-31) · OCR 4.24.32(2026-11-01) · PDF 표 4.24.35(2026-11-01) · PDF 글·opendataloader-bench 기본값과 OCR 켬 4.24.50(2026-11-07) · KoOCR-Bench 4.24.68.

| 대상 | 규모 | 결과 |
| --- | --- | --- |
| HWPX | 2,424문서 · 10,344표 | 표 구조 일치 **10,344/10,344 · 100%** |
| HWP 5.x ↔ HWPX | 1,130쌍 · 4,314표 | 짝 문서의 표 구조 일치 **100%** |
| HWP 5.x → HWPX<br>변환 | 한글 저장 짝 264쌍 (속성 대조 232쌍) | 속성 일치 **99.21%** · 완전 일치 **69/232** · 글 **264/264** · 한글 화면 대조 80문서 |
| PDF 글 | 744쌍 | 글자 재현율 **99.887%** · 정확도 **99.685%** · 읽기 순서 **99.398%** · 어절 F1 **99.131%** |
| PDF 표 | 708쌍 · 2,331표 | 표 탐지 **99.83%** · 구조 일치 **98.24%** · 칸 F1 **0.9919** |
| HWPX 재조판 | 다중줄 25,187문단 (12개 폴더) | 모든 줄 시작 일치 **24,941/25,187 · 99.02%** |
| PDF 중첩표 (텍스트층) | 29문서 · 101표 | 구조·칸 내용 **101/101 · 100%** |
| 법령 별표 | 272건 · 346표 | HWP **346/346**, PDF **343/346 · 99.13%** |
| PDF 전체 | 1,911문서 중 1,729건 채점 | 글 커버리지 **99.80%** |
| OCR | 53문서 · 102쪽 · 65표 | CER **0.0237** · 글자 재현율 **99.33%** · 표 구조 일치 **33/65** |
| KoOCR-Bench v2.0c (외부) | 공개 877쪽 (표·글·손글씨·순서) | 종합 기본값 **0.906** · 표 **0.916** · 손글씨 **0.921** · 순서 **0.914** · 제목 재현율 0.930 |
| opendataloader-bench | PDF 200문서 | 종합 기본값 **0.965** · `ocr: true` **0.967** · OCR 끔 0.939 (4.22.14) |
| HWPX 렌더 배치 | 한컴 PDF 짝 1,565문서(쪽 수 일치 1,508) · 글 조각 111,480 · 그림 4,300 | 글 위치(±1.5pt) **106,904 · 95.9%** · 그림 위치(±2pt) **4,213 · 98.0%** |

표 구조 점수와 셀 내용·화면 재현은 별도 지표입니다. 중첩표 100%는 위 101표에 한정하며 전체 PDF·조판의 완전 일치를 뜻하지 않습니다. 채점 범위·제외 기준·옵션별 수치·재현 방법은 [벤치마크 상세](docs/benchmarks.md)에 있습니다.

## 최근 업데이트

최신 배포: **[4.26.10](https://github.com/chrisryugj/kordoc/releases/tag/v4.26.10)** · 2026-12-24

| 버전 | 바뀐 점 | 실측 변화 |
| --- | --- | --- |
| 4.26.10 | **큰 표가 든 HWPX 를 읽을 때 쓰는 메모리를 줄였습니다.** `patch` 가 겹친 글자(원 번호)·덧말·선택 상자가 든 HWPX 문단도 고치고, 건너뛴 편집마다 사유 코드를 냅니다. 개인정보 가리기는 참고항목 괄호 뒤의 동·호, 외자 이름, 줄 끝에서 갈린 번호까지 가립니다. Claude 스킬 전용 안내서를 추가하고 Codex의 서버 설치 절차를 구분했습니다 | 6열 × 2만 행 표(HWPX)의 최대 메모리 1,491 → **968MB**, 한컴 PDF 와 1pt 안에 놓인 낱말 88.74 → **88.83%**, 쪽 수가 같은 문서 4,566 → **4,580** |
| 4.26.9 | **`patch` 가 수식이 든 문단과 칸의 글을 고칩니다.** 종전에는 수식이 하나라도 든 문단은 수식 밖 글도 고칠 수 없었습니다. HWP 5.x 는 겹친 글자(원 번호)와 형광펜이 든 문단도 고칩니다. 변경 추적으로 구역을 합친 HWP 의 글이 여러 번 나오지 않고, 그린 쪽에서 떠 있는 표가 앞 표나 본문과 겹치지 않습니다. 큰 그림이 쪽마다 나오는 문서를 그릴 때 메모리가 쪽 수만큼 늘지 않습니다 | 수식이 든 줄의 편집 적용 HWPX(24문서) 7 → **184건**, HWP(29문서) 19 → **336건**, 한컴 PDF 와 1pt 안에 놓인 낱말 88.10 → **88.74%**, 쪽 수가 같은 문서 4,562 → **4,566** |
| 4.26.8 | **HWP·HWPX 를 그린 쪽이 한컴에서 저장한 PDF 와 더 가까워졌습니다.** 수식을 분수·첨자·행렬까지 조판하고, EMF 그림과 표 칸 안의 각주, 선택 상자와 단추를 그립니다. 쪽을 넘는 표를 한컴과 같은 줄에서 나누고, 글자는 글꼴마다 실제 폭으로 놓습니다. 본문에서 빠지던 명령 단추·콤보 상자의 글이 나오고, 안 채운 누름틀의 안내문은 값으로 나오지 않습니다. `patch` 로 새로 적은 링크는 HWPX 하이퍼링크가 되고, 변경 추적으로 지운 DOCX 칸 뒤의 칸이 밀리지 않습니다 | 한컴 PDF 와 1pt 안에 놓인 낱말 75.94 → **88.10%**(4,656문서), 쪽 수가 같은 문서 4,509 → **4,562**, 수식 글자가 0.1em 안에 놓인 비율(문서별 중앙값) 36 → **100%** |
| 4.26.7 | **글자로 찍힌 PDF 워터마크를 본문과 표에서 떼어 그 쪽의 첫 문단으로 냅니다.** 종전에는 "대외비" 같은 사선 문구가 표의 행을 나누거나 문장 가운데 들어갔습니다. 스캔에 합성된 워터마크는 선택 옵션 `ocrWatermark` 와 `pageImages: "watermark-reduced"` 로 옅게 할 수 있습니다. 문단이 쪽마다 이어지는 수천 쪽 PDF 에서 메모리가 부족해 죽던 것도 고쳤습니다 | 사선 문구를 넣은 공문서 PDF 150건 가운데 문구 말고는 결과가 그대로인 문서 67 → **149건**, 1,500쪽 PDF 의 최대 메모리 2,474MB → **303MB** |
| 4.26.6 | **`patch` 가 새로 쓴 글을 마크다운 서식대로 넣습니다.** 줄바꿈이 든 칸, 머리말, 빈칸에 쓴 굵은 글이 평문으로 들어가던 것과, 새로 쓴 평문이 앞 글의 굵기나 위첨자를 물려받던 것을 고쳤습니다. 그림이 든 표 칸의 글을 고치고, `9~10월`·`x<y` 같은 글이 든 행을 더할 수 있습니다. `generate` 와 `patch` 는 `010-****-1234`·`홍**` 처럼 가린 번호와 이름의 별표를 지우지 않습니다. Windows 에서 `KORDOC_ROOT` 를 정하면 MCP 저장이 모두 거부되던 것도 고쳤습니다 | 알림 없이 평문으로 들어간 굵은 말 44 → **0건**(편집 2,214건 가운데), 그런 글이 든 행을 받는 표 0 → **2,072곳**(2,410곳 가운데), Windows 시험 실패 37 → **0건** |
| 4.25.87 | **가리기를 쓰면 올리기를 권합니다.** 제목 줄·병합이 있는 명단, 칸 안에서 줄이 바뀐 번호, JPEG 미리보기, 문서 이력에 남던 주민등록번호·계좌·이름을 가리고, 읽지 못한 쪽은 미검사로 알립니다. PDF 는 이웃 칸의 두 금액이 한 수로 붙거나 붙임·접수번호·숫자 줄이 빠지던 것을, 만들기는 월·일·연도와 "(주)" 가 지워지던 것을 고쳤습니다. 깨진 HWP 에서 본문이 빠지면 경고합니다 | 코퍼스 PDF 의 숫자 줄 883개가 돌아옴, 큰 그림이 든 HWPX 의 PNG 렌더 실패 133건 중 21 → **0건**, 같은 PDF 25번 읽기 엔진 메모리 1,038 → **71MB** |

이전 버전과 상세 내용은 [변경 이력](CHANGELOG.md)에 있습니다.

## 자주 묻는 질문

**Q. HWP·HWPX 파일을 Markdown으로 바꾸려면?**
`npx kordoc 문서.hwp -o 문서.md`를 실행합니다. 한컴오피스 없이 파일을 직접 읽으며, 여러 파일은 `npx kordoc *.hwpx -d ./output`으로 함께 바꿉니다.

**Q. Claude·Cursor 같은 AI가 한글 문서를 읽게 하려면?**
Claude에서는 [KorDoc 스킬](plugins/kordoc/README.md)을 사용하세요. Cursor에서는 위의 설치 단추로 등록하세요.

**Q. 인터넷이 막힌 폐쇄망에서도 되나요?**
됩니다. `KORDOC_OFFLINE=1`이 외부 통신을 모두 막고, OCR도 API 키 없이 로컬 CPU에서 돕니다. [폐쇄망 설치](docs/offline-deployment.md)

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

만든 사람 채널 [딴짓하는 류주임](https://www.youtube.com/@chris_gomdori)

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
