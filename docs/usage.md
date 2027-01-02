# 상세 사용법

[README](../README.md) · [English](usage-en.md) · [벤치마크](benchmarks.md)

파싱 옵션, CLI, MCP 도구와 API 전체 참고입니다. 기본 시작 방법과 최신 변경은 README에서 확인하세요.

## ⚡ 설치

Node.js 20+ 만 있으면 됩니다 (macOS / Linux / Windows).

### AI 에이전트 연동 (MCP) — 30초

```bash
npx -y kordoc setup
```

설치된 AI 클라이언트(Claude Desktop · Cursor · Claude Code · Windsurf · VS Code · Gemini CLI · Zed · Antigravity · Codex · Rovo CLI)를 골라 설정을 자동으로 넣습니다. 재시작하면 [20개 문서 도구](#-mcp-서버)가 켜집니다.

Rovo CLI를 선택하면 `~/.rovo/mcp.json`에 kordoc을 stdio 방식으로 등록합니다.

### Agent skills · Claude Code 플러그인

에이전트 공통 목록은 [`.agents/plugins/marketplace.json`](../.agents/plugins/marketplace.json). Claude Code:

```
/plugin marketplace add chrisryugj/kordoc
/plugin install kordoc@kordoc
```

Codex: `codex plugin marketplace add chrisryugj/kordoc` 후 `codex plugin add kordoc@kordoc`.
Claude 플러그인은 [KorDoc 스킬](../plugins/kordoc/README.md)만 제공합니다. Codex 플러그인은 스킬과 로컬 MCP 서버를 함께 등록합니다.
`.hwp`/`.hwpx` 파일이나 공문서 작성 요청에 스킬이 자동으로 켜집니다.

### 라이브러리 · CLI

```bash
npm install kordoc        # CLI 만 쓸 거면 설치 없이 npx kordoc <파일>
```

PDF·OCR 의존성은 기본으로 설치됩니다(줄이려면 `--omit=optional` — 대신 PDF·OCR 이 빠짐). PDF 인쇄 렌더(`markdownToPdf`)만 `puppeteer-core` 를 따로 설치하세요.

앱(Electron 등)에 라이브러리로만 넣을 때: `import "kordoc"` 가 실제로 불러오는 필수 패키지는 `jszip`·`markdown-it` 뿐입니다(`cfb` 와 XML 파서 wasm 은 번들에 들어 있음). `@modelcontextprotocol/sdk`(와 그것이 끌고 오는 express·hono 등 92개, 약 11MB)·`commander`·`zod` 는 `kordoc mcp`·CLI 전용이라 앱 설치본에서 빼도 됩니다. 선택 의존(`sharp`·`onnxruntime-node`·`@huggingface/tokenizers`·`@hyzyla/pdfium`)은 쓰지 않는 기능(PNG 렌더·OCR)만큼 뺄 수 있습니다. PDF 엔진(hayro wasm)은 패키지 안에 들어 있습니다. MCP SDK 를 선택 의존으로 돌리지 않는 이유는 아래 #99 처럼 다른 선택 의존 설치가 실패하면 npm 이 함께 빼 MCP 서버가 통째로 사라지기 때문입니다.

<details>
<summary>설치 문제 해결</summary>

- **`MODULE_NOT_FOUND` / `Cannot find module ...\dist\cli.js`** — 깨진 글로벌 설치가 남은 상태입니다.
  ```powershell
  npm uninstall -g kordoc
  npx -y kordoc@latest setup
  ```
- **PowerShell `npx.ps1 … PSSecurityException`** — PowerShell 기본 정책 문제입니다. 명령 프롬프트(cmd)에서 `npx -y kordoc setup` 을 실행하거나, `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` 후 PowerShell 을 다시 여세요.
- **백신이 `dist\chunk-*.js` 를 격리해 `EPERM`·`ERR_MODULE_NOT_FOUND` 로 MCP 서버가 안 뜸** (#223): Kaspersky 가 수식 변환표가 든 청크를 `HEUR:Exploit.MSOffice.CVE-2017-11882` 로 잘못 잡은 보고가 있습니다. 그 파일에는 한글 수식 명령어를 LaTeX 로 바꾸는 표와 함수만 있습니다. 백신 예외 목록에 kordoc 설치 폴더를 넣고 다시 설치하세요. Claude 데스크톱 앱(MSIX)에서 설치했다면 `%APPDATA%\npm\node_modules` 가 실제로는 `%LOCALAPPDATA%\Packages\Claude_<id>\LocalCache\Roaming\npm\node_modules` 에 있어 이 경로로 넣어야 적용됩니다.
- **제한 네트워크 linux/x64 에서 PNG 렌더·이미지 OCR 만 `MISSING_DEPENDENCY`(sharp)** (#99) — onnxruntime 의 CUDA 다운로드가 실패하면서 sharp 까지 빠진 경우입니다.
  ```bash
  ONNXRUNTIME_NODE_INSTALL=skip npx -y kordoc@^4 <command> ...
  ```
- **폐쇄망** — [보안](#-보안) 참고.

</details>

---

## 🚀 빠른 시작

### 문서 파싱

```typescript
import { parse } from "kordoc"
import { readFileSync } from "fs"

const result = await parse(readFileSync("사업계획서.hwpx"))   // 파일 경로 문자열도 받음

if (result.success) {
  result.markdown   // 마크다운
  result.blocks     // IRBlock[] 구조화 데이터
  result.metadata   // { title, author, createdAt, pageMode, ... }
  result.pages      // [{ pageNumber, markdown }] 쪽 단위 본문
}
```

- `pages` 는 블록에 쪽 번호가 붙는 포맷(HWP·HWPX·PDF, XLS(X)는 시트 = 한 쪽, PPT·PPTX 는 슬라이드 = 한 쪽, DOCX 는 Word 가 저장한 조판 쪽)에서만 나옵니다. DOCX 는 조판 쪽 나눔 표지(`w:lastRenderedPageBreak`)로 센 쪽 수가 `docProps/app.xml` 의 `Pages` 와 같을 때만 쪽을 매기고, 표지가 없거나(Word 밖에서 만든 문서) 쪽 수가 다르면 필드를 생략합니다.
- 쪽 경계 신뢰도는 `metadata.pageMode`: `"layout"`(조판 캐시 기반 실제 쪽) / `"section"`(섹션 근사) / `"reflow"`(조판 캐시 없는 구역의 줄을 다시 짜서 센 쪽, `reflowPages` 기본 켬, 아래 표).

**파싱 옵션** (`parse(buffer, options)` · CLI 플래그)

| 옵션 | CLI | 설명 |
| --- | --- | --- |
| `pages` | `-p, --pages` | `"1-3"`·`"1,3,5-7"`·`[1, 5, 10]`·`5`(쪽 하나). 범위는 붙임표(-) 말고 물결표(`"1~3"`)·반각 대시(U+2013)도 되고, 숫자 뒤 "쪽"·"페이지"(`"1-3쪽"`)는 붙여도 됩니다. 그 밖의 글자가 남는 조각(`"1-3abc"`·`"첫쪽"`)은 거절합니다(`success: false`, MCP·CLI·`renderDocument` 도 같은 규칙). PDF·한컴 저장본은 실제 쪽, 조판 캐시 없으면 섹션 근사. DOCX 는 Word 조판 쪽(쪽을 매기지 않은 문서는 거르지 않음) |
| `ocr` | `--ocr-mode <mode>` | 기본: 스캔 쪽 + 큰 그림 속 글(모델 캐시 있을 때) · `true`: + 작은 그림·로고까지(모델 ~18MB 자동 다운로드) · `"force"`: 전 쪽 · `false`: 끔 · 함수: 외부 OCR · HWP·HWPX 삽입 그림은 `true`·`"force"`·함수일 때만 읽음(기본은 원문 글만, DOCX 등 다른 형식 그림은 대상 아님) |
| `ocrLines` | `--ocr-lines` · `--ocr-lines-all` | 내장 OCR 이 읽은 줄(상자·신뢰도)을 결과 `ocrLines` 로(PDF·이미지). `"all"` 은 저신뢰로 버린 줄도 `dropped: true` 로 — 아래 [OCR 줄·모델 선택](#ocr-줄모델-선택) |
| `ocrLineCandidates` | `--ocr-line-candidates <n>` | `ocrLines` 의 연장 — 줄마다 인식 모델의 상위 읽기 후보 n 개(1~5)를 `candidates: [{ text, probability }]` 로. `ocrLines` 와 함께 — 아래 [OCR 줄·모델 선택](#ocr-줄모델-선택) |
| `ocrChars` | `--ocr-chars [n]` | `ocrLines` 의 연장 — 줄마다 글자별 신뢰도·상자를 `chars: [{ text, box, confidence }]` 로. `n`(1~5)을 주면 글자마다 대안 n 개를 `alternatives` 로 함께. `ocrLines` 와 함께 — 아래 [OCR 줄·모델 선택](#ocr-줄모델-선택) |
| `pageImages` | `--page-images png\|webp\|watermark-reduced` | PDF·이미지의 쪽 그림을 내보낸다. `true`·`"png"`는 PNG, `"webp"`는 무손실 WebP, `"watermark-reduced"`는 워터마크를 완화한 PNG다. `ocr: false`에서도 쓸 수 있다. [OCR 줄·모델 선택](#ocr-줄모델-선택) |
| `ocrWatermark` | `--ocr-watermark` | 실험적, 기본 끔. 스캔 PDF·이미지의 전체 쪽 OCR 입력에서 워터마크를 완화한다. OCR 켜기는 별도(`ocr: true` 또는 `--ocr-mode on`). 원본 이미지와 `pageImages`는 유지하며 외부 OCR 함수에는 보정 시 PNG를 준다. 반복 근거가 없는 작은 세로 문구 보정은 내장 OCR에서만 적용한다. 연한 글씨·도안도 바뀔 수 있으므로 중요 숫자는 원본과 대조한다. |
| `ocrDet` · `ocrDetLongSide` | `--ocr-det` · `--ocr-det-long-side` | 글줄 검출 모델 `"mobile"`(기본)·`"server"`(~88MB, 첫 사용 시 다운로드)·`"medium"`(PP-OCRv6, ~62MB, 첫 사용 시 다운로드 — 기울임·흐림·스캔 입력용)·로컬 파일 `{path, sha256}`, 검출 입력 긴 변(32~4096, 기본 960) |
| `ocrRec` · `ocrRecDict` | `--ocr-rec` · `--ocr-rec-dict` (+ `--ocr-*-sha256`) | 글자 인식 모델 — 기본은 기본 rec 로 읽고 뚜렷한 손글씨 쪽만 손글씨 rec 로 다시 읽음. `"printed"`(기본 rec 만)·`"handwriting"`(수기 서류용 한국어 손글씨 rec, ~15MB, 첫 사용 시 다운로드)·`"auto"`(기본보다 너그러운 문턱으로 손글씨 쪽을 다시 읽음)·로컬 파일 `{path, sha256}`(미세조정 rec 등), 사전은 로컬 파일. SHA-256 이 다르면 로드하지 않음 |
| `formulaOcr` | `--formula-ocr` | PDF·이미지 수식 OCR(MFD+MFR, 모델 ~155MB) — 감지한 수식을 `$…$`·`$$…$$` 로(이미지는 그 자리 OCR 글을 수식으로 바꾼다) |
| `scriptTags` | `--script-tags` · `--no-script-tags` | 위·아래첨자를 `<sup>`·`<sub>` 로("10⁴ m²" 가 "104 m2" 로 펴지지 않게). 기본: HWPX·HWP·DOCX·PPTX·PPT·ODT·XLSX(서식 있는 칸 글 run 의 vertAlign)·XLS(공유 문자열 서식 run 글꼴의 위·아래첨자) 켬, PDF 는 떼면 옆의 수가 다른 값이 되는 첨자만("국비 1,172<sup>50%</sup>" → "1,17250%", "10<sup>-3</sup>" → "10-3"). 논문·수식 PDF 는 `true` 권장, `false` 면 모두 뗌 |
| `images` | `--no-images` | `false` 면 이미지 바이트를 싣지 않음(그림 자리 표시는 남김, PDF 는 큰 그림을 디코딩하지 않아 깨진 그림에도 자리 표시가 남음) |
| `plain` | `--plain` | 그림 자리 표시·링크 URL·밑줄·굵게 없이 글 위주 Markdown(제목·목록·표 구조 유지, `blocks` 는 그대로). 첨자 `<sup>`·`<sub>` 는 `10^4`·`H_2O` 로 |
| `joinSpacedLabels` | — | 폭을 맞추려고 한 글자씩 띄어 친 이름표를 Markdown 에서 붙임(`성 명` → `성명`, `○ 사 업 비 : 3억원` → `○ 사업비 : 3억원`). 붙이는 자리는 둘: 표 칸(칸 안 줄) 전부가 한 글자씩 띄운 한글 2~6자, 줄 머리(글머리표·번호 뒤)의 그런 무리 바로 뒤가 쌍점. 문장 속 한 글자 낱말(`할 수`·`일 때`)과 기입 빈칸(`년 월 일`·`제 호`)은 그대로. 기본 꺼짐(원문 빈칸 그대로), 모든 형식 같은 규칙, `blocks` IR 은 그대로 |
| `htmlTables` | `--html-tables` | 모든 표를 HTML 로, 태그마다 한 줄씩 들여써서(첫 행 `<th>`) |
| `htmlCellLinks` | `--html-cell-links` | HTML 표 셀의 `[텍스트](URL)`·URL 을 `<a href>` 로(뷰어에서 클릭). 기본 꺼짐 — LLM·RAG 에는 주소를 두 번 싣는 표기 |
| `tableFormat` | `--table-format gfm` | `"gfm"`: 모든 표를 HTML 없이 GFM 파이프 표로(세로 병합 칸은 덮인 행마다 같은 값, 가로 병합 칸은 시작 칸에만 값). 셀 안 표는 부모 표 뒤 독립 표로 꺼내고 관계를 `<!-- <table id="t2" parent_id="t1" /> -->` 표지로 남김(RAG 색인용, `htmlTables: true` 와 함께 못 씀). 모든 칸이 머리 칸인 행이 맨 위부터 두 줄 이상이면 표 윗줄 표지에 `header_rows="2"` 처럼 그 수를 적음(모든 행이 머리 칸인 표는 제외). 다른 값은 `success: false` 로 거절 |
| `password` | `--password` | 열기 암호 문서(HWPX·HWP3·HWP5, 한컴 DRM 은 해당 없음) |
| `tables` | `--no-tables` | `false` 면 PDF 표 감지 끔(테두리 상자가 표로 잡혀 순서가 뒤집히는 2단 시험지 등) |
| `removeHeaderFooter` | `--no-header-footer` | PDF 머리글/바닥글 제거(기본 켬, 3쪽 이상). 끄면 지우지 않고 그 블록에 `running: "header"` 또는 `"footer"` 를 적음 |
| `layoutTables` | `--keep-layout-tables` | 테두리 안 보이는 틀 표 처리. 기본 `"visual"`: 보이는 대로(틀은 글, 선이 보이는 부분만 표, 칸으로 조립한 분수는 수식). `"keep"`: 원본 표 구조 그대로(`patch` 로 되돌릴 편집본은 이것으로). 이미 표로 읽은 것을 어떻게 낼지만 정하고, 무엇을 표로 읽을지는 바꾸지 않는다. PDF 에서 선 없이 글 자리만 맞춘 두 열 배치(왼쪽 "1)" "2)" 번호·이름표, 오른쪽 글)는 두 값이 같은 판정이다. 오른쪽 글이 20자 안이면 표이고, 48자를 넘거나 21~48자인데 줄 간격이 24pt 와 글자 크기 2.8배 중 큰 값을 넘으면 표가 아닌 줄 글이다. 왼쪽이 "1)" 부터 차례로 느는 번호면 그 줄 글은 목록 항목이 되고, 번호와 글 사이가 글자 크기 3배 안인 번호 목록은 글이 짧아도 목록이다. 목록 항목은 번호와 설명을 한 줄에 두고 사이에 탭을 남긴다(`blocks` 글과 Markdown 모두, #387). 이 배치를 표 블록으로 내는 옵션은 없다 |
| `keepTrailingEmptyCols` | `--keep-empty-cols` | 표 오른쪽 끝 빈 열(서식 입력란) 보존. HWPX·HWP 5.x 는 통째로 빈 한 칸 입력 상자(1열 표)도 HTML 표로 낸다 — `patch` 는 편집본이 이 추출에서 나왔는지 표 모양으로 알아서 맞춘다 |
| `keepEmptyParagraphs` | `--keep-empty-paragraphs` | 빈 문단 보존 — 원문 문단 수 = 줄 수(HWPX) |
| `includeFieldPlaceholders` | `--include-field-placeholders` | 미기입 누름틀 안내문도 출력(HWPX·HWP5). DOCX 는 아직 채우지 않은 콘텐츠 컨트롤(`w:showingPlcHdr`)의 안내문("텍스트를 입력하려면 여기를 클릭하세요." 등), ODT 는 채울 자리 표지 `text:placeholder` 의 글 |
| `memos` | `--memos` | 메모(한글 메모 넣기)를 문서 끝 "메모" 절로. 메모 목록은 옵션 없이도 결과 `memos`(메모 글·붙은 글·문단·작성자·시각·블록 순번, HWPX·HWP5·DOCX 메모·XLSX 칸 메모와 스레드 댓글(답글마다 하나)·ODT 메모·PPTX·PPT 슬라이드 메모) |
| `dedupeRunningHeaders` | `--dedupe-headers` | HWP5 레이아웃 표의 쪽마다 반복된 러닝 헤더 제거(붙임별 재번호도 지울 수 있어 opt-in) |
| `inlineImages` | `--inline-images` | 이미지를 base64 data URI 로 인라인(BMP→PNG, HWP5. 쪽별 마크다운 `pages` 와 CLI `--format chunks` 청크 글에도) |
| `imageFormat` | `--image-format webp` | 그림 형식. 지정하지 않으면 LLM 이 읽는 형식으로 정규화: 주요 LLM API(Claude·OpenAI·Gemini)가 모두 받는 PNG·JPEG·WebP 는 원본 그대로, 그 밖(BMP·GIF·TIFF·AVIF·HEIC·SVG)은 PNG, PDF 는 PNG. 지정하면 모든 그림이 그 형식(파일명·MIME·바이트가 같은 형식, 형식은 바이트로 판정): `"png"` 는 PNG, `"webp"` 는 무손실 WebP(`exact`, PDF 그림 200개 실측 25.5 → 14.8MB·인코딩 CPU 3.25 → 8.6초). EXIF 회전·ICC·CMYK·움직이는 GIF·SVG 는 보이는 그림으로 맞춘다. 바꿀 수 없는 그림(WMF·EMF, 못 읽는 BMP·손상, WebP 16,383px 초과)은 원본 형식으로 내고 경고. 문서 2,782개 실측: png 4,099 → 775MB, webp 4,099 → 504MB. optional dependency `sharp` 필요 |
| `imagePlacement` | `--image-placement flow` | PDF 그림 블록 자리. 기본 `"page-end"`(쪽 끝, `bbox` 없음). `"flow"`: 쪽 위 자리로 글 블록 사이에: 같은 단(가로로 겹치는 블록)에서 그림 위쪽 변 이상 높이에서 시작하는 마지막 블록 뒤, 없으면 그 단의 첫 블록 앞. 표 칸 상자 안에 놓인 그림은 그 칸에 든다(칸 글 `![image](이름)`, HWPX 와 같은 꼴). 그림 블록에 `bbox` 를 붙인다. 같은 그림의 반복은 처음 자리에만 |
| `dropBlankImages` | `--drop-blank-images` | 거의 한 색인 그림(흰 바탕 합성 뒤 채널마다 최댓값−최솟값 24 이하: 빈 판·단색 띠·옅은 그러데이션)을 그림 블록·`images`·글 속 참조에서 뺀다(기본 false, 그림 바이트를 낼 때만). 모든 형식 — PDF 는 디코딩한 화소, 다른 형식은 원본을 풀어 본다(BMP 내장 디코더, 그 밖 optional dependency `sharp`, WMF·EMF 는 남김) |
| `maxImages`·`maxImageBytes` | `--max-images`·`--max-image-bytes` | PDF 문서당 그림 추출 상한(기본 200개·128MB). 넘는 그림은 그림 블록·`images` 모두 빠지고, `SKIPPED_IMAGE` 경고에 생략한 쪽 범위가 적힌다. 그림 하나가 띠 조각 여럿으로 저장된 긴 문서에서 올린다(#294). PDF 전용 |
| `qrCodes` | `--qr-codes` | 그림 속 QR 코드 값을 그림 블록 `qr` 과 Markdown 그림 자리 다음 줄에(http(s) URL 은 자동 링크 `<URL>`, 모든 형식, `images: false` 여도 읽음). optional dependency `zxing-wasm` 필요 |
| `imageAlt` | `--image-alt` | 그림 설명(대체 텍스트)을 그림 블록 `alt` 와 Markdown 그림 자리 다음 줄 `*그림: 설명*` 으로(표 칸은 `<br>` 뒤). `![image](…)` 꼴은 그대로. 켜도 PowerPoint·Word 자동 생성 설명·경로(`C:\`·`\\`·`/` 로 시작)·그림 파일 이름·숫자만·문장 부호만인 설명은 뺌(만든 사람의 사용자 이름·폴더가 새지 않게). 확장자 없는 파일 이름은 가르지 못함(옛 PowerPoint 는 그림을 넣을 때 설명 칸에 파일 이름을 채우기도 함). 지금은 PPTX·DOCX·PPT·ODT(그림 프레임의 svg:desc, 없으면 svg:title)·HWPX·HWP(그림 개체 설명문, 한컴 자동 설명 "그림입니다."·"사각형입니다."·영문판 "This is Picture."·원본 그림 이름과 "…pixel" 크기가 든 설명은 뺌)·XLSX(시트 그림의 xdr:cNvPr descr, 칸 안 그림의 리치 값 Text)·XLS(그림 도형 속성표의 wzDescription, XLSX·XLS 는 `xlsxImages` 를 켰을 때), `images: false` 여도 냄. 기본 끔(끄면 출력 불변) |
| `xlsxPercent` | `--xlsx-percent` | XLSX·XLS 백분율 서식(내장 9·10, % 든 사용자 서식) 칸을 엑셀 화면처럼 `25%`·`12.34%` 로. 기본 끔(칸의 원래 값 `0.25` 그대로) |
| `xlsxImages` | `--xlsx-images` | XLSX·XLS 시트 그림(XLSX 그리기 파트의 xdr:pic, XLS 시트 MsoDrawing 의 그림 도형)을 시트 표 뒤 그림 블록과 `images` 로. XLSX 칸 안에 넣은 그림(엑셀의 "셀에 배치"·`IMAGE` 함수)은 저장된 글 `#VALUE!` 대신 그 칸에 `![image](이름)` 으로. 패키지 밖 링크 그림은 읽지 않고 `SKIPPED_IMAGE`. 기본 끔(끄면 출력 불변, 그림 파트를 읽지 않음) |
| `pptxOrder` | `--pptx-order position` | PPTX·PPT 슬라이드 안 도형을 읽는 순서. 기본 `"xml"`: 슬라이드 XML 에 저장된 순서(만든 순서). `"position"`: 화면 위 자리로 위→아래·왼→오른쪽, 제목 개체 틀 먼저(그룹·mc:AlternateContent 는 한 덩어리, 위치 없는 개체 틀은 레이아웃·마스터 자리를 물려받음). 겹쳐서 자를 수 없거나 위치를 모르는 도형이 있는 슬라이드·그룹 안은 저장 순서, `layoutTables: "keep"` 에서는 저장 순서 (#316). PPT 는 도형의 OfficeArtClientAnchor(슬라이드)·OfficeArtChildAnchor(그룹 안) 자리로 같은 규칙(제목 글 먼저, 그룹은 한 덩어리, 표 그룹 안은 그리는 순서) |
| `charts` | `--charts` | 차트 값을 표로(캡션 "차트: 제목 (종류)", 첫 열 항목·분산형은 x 값, 그 뒤 계열 열. 계열들의 x 가 달라 한 표에 맞추면 빈칸이 대부분인 분산형·거품형은 x 가 같은 계열끼리 표를 나눔. DOCX·PPTX·XLSX 의 폭포·트리맵·선버스트·깔때기·히스토그램·파레토·상자 수염·지도 차트도 읽고, 트리맵·선버스트의 여러 단 항목은 `가지 / 줄기 / 잎` 으로 이음. XLSX 차트에 값이 저장돼 있지 않으면(엑셀이 저장한 확장 차트, 수식만 적은 차트) 수식이 가리키는 시트 칸에서 읽고, 다른 통합 문서처럼 읽지 못한 범위는 `PARTIAL_PARSE` 로 알림. 계열마다 앞 10,000점까지, 넘으면 `TRUNCATED_TABLE` 경고), SmartArt 를 중첩 목록으로. HWP·HWPX·DOCX·PPTX·XLSX·ODT(차트 개체 `Object N/content.xml` 의 자체 표를 계열·항목 칸 범위대로, 끄면 미리보기 그림). HWP·HWPX·PPT·PPTX·DOCX 안 엑셀 개체(OLE)도 시트 표로(캡션 "엑셀 개체: 시트 이름", PPT 는 바깥 개체 저장소 ExOleObjStg 의 Workbook, PPTX·DOCX 는 `embeddings` 폴더의 .xlsx·.xls 통합 문서, 엑셀 개체가 아니거나 못 읽으면 미리보기 그림). 기본 끔(끄면 출력 불변), `layoutTables: "keep"` 에서는 내지 않음 |
| `chartImages` | `--chart-images` | HWP 5.x·HWPX 차트를 그림(`image_chart_쪽_순번.png`)으로 그려 `images` 와 그 쪽 끝 그림 블록·Markdown 그림 자리로. 쪽은 저장된 문단·표 행의 쪽을 따르고, 조판 쪽 수가 달라 자리를 확인할 수 없는 OLE 차트는 전체 변환이면 문서 끝에 모으고 `pages` 를 주면 뺀다(`SKIPPED_IMAGE` 경고). 값으로 다시 그린 차트는 글꼴·배치가 원본과 다를 수 있음. 문서당 200개·128MB·앞 1,000쪽까지. 문서 조판은 차트를 담은 개체가 있을 때만 worker 스레드에서 실행하고, 시간 상한(30초 + 입력 1MB 마다 10초, 많아야 5분)·메모리 상한(wasm 1.5GB, JS 힙 512MB)·`signal` 취소에 스레드를 끝내 남은 차트 그림만 뺀다(`SKIPPED_IMAGE` 경고, 본문은 그대로). worker 스레드를 만들 수 없는 환경에서는 같은 스레드에서 상한 없이 실행한다. optional peer `@rhwp/core` 와 optional dependency `sharp` 필요(없으면 `SKIPPED_IMAGE` 경고만), `imageFormat` 으로 PNG·WebP, `charts` 와 함께 켜면 값 표도 낸다. `images: false` 면 끈다. 기본 끔(끄면 출력 불변) |
| `classifyTables` | — | 표를 의미표/레이아웃/불확실로 분류해 `IRTable.classification` 에 |
| `rowPages` | `--row-pages` | 문서 `blocks` 의 표마다 행별 원본 쪽 범위를 `IRTable.rowPages`(길이 = 행 수, 행마다 `{ start, end, source }`, 쪽은 1부터 양 끝 포함)에 단다(#373). 여러 쪽에 걸친 표의 행 하나를 쪽과 함께 인용할 때 쓴다. 행 글이 쪽 경계에서 갈려 다음 쪽으로 넘어갔으면 `start < end`. `source` 는 근거: `"measured"`(PDF, 쪽 넘김 잇기가 행 조각이 그려진 쪽을 확인), `"layout"`(조판 쪽 HWP·HWPX, 저장 칸 높이·줄 자리로 행을 쪽에 흘려 셈), `"inferred"`(직접 근거가 없어 표 시작 쪽이나 윗행 쪽으로 미룸. 잇기가 행 자리를 맞추지 못한 표, 칸이 모두 윗행 세로 병합에 덮인 행, `PAGE_BOUNDARY_APPROXIMATE` 경고 쪽부터의 HWP·HWPX 표). 블록 `pageNumber` 는 표 시작 쪽 그대로이고, 쪽 넘김 잇기가 뺀 되풀이 머리 행은 행이 아니다(머리 행은 처음 나온 쪽). PDF 와 `pageMode: "layout"` 인 HWP·HWPX 만, 칸 안 중첩 표에는 달지 않는다. `--format chunks`·MCP `parse_chunks`(`row_pages`)는 표 청크 `table.rowPages` 로 낸다. 기본 끔(끄면 출력 불변, 켜도 마크다운·`pages` 는 그대로) |
| `reflowPages` | `--reflow-pages` | 조판 캐시(줄 배치 정보)가 없어 쪽을 세지 못한 HWP·HWPX 구역(프로그램이 만든 문서, 줄 정보가 빠지거나 모두 같은 자리인 문단)을 kordoc 렌더러로 줄을 다시 짜서 쪽을 센다. 다시 짠 구역이 있으면 `metadata.pageMode` 는 `"reflow"` 이고 블록 `pageNumber`·`pageCount`·`pages` 필터·쪽별 `pages` 결과가 다시 센 쪽을 따른다. `reflowPages: true` 를 주면 다시 짠 첫 구역의 첫 쪽부터 `PAGE_BOUNDARY_APPROXIMATE` 경고를 낸다(쪽 번호가 한글에서 연 쪽과 다를 수 있다. 안 주면 이 안내 경고 없이 `pageMode` 로만 알린다. `rowPages` 는 그 쪽부터 `"inferred"`). 안 준 기본 경로에서 문서 전체의 글이 40만 자를 넘거나 문단(빈 문단·칸 안 문단 포함)과 표 칸을 더해 50,000개를 넘거나(다시 짜면 렌더러가 문서 전체를 조판해 메모리를 쓴다: 문단·칸 39,000개 문서 +217MB, 431쪽 문서 +623MB. `true` 를 주면 다시 짠다), 다시 짠 쪽이 500쪽이나 15초를 넘거나 그린 쪽을 문단에 맞추지 못하거나 표 칸 예산을 넘은 문서(`TRUNCATED_TABLE`)면 `"section"` 으로 두고 그 사유를 `PAGE_BOUNDARY_APPROXIMATE` 경고로 낸다. 조판 캐시로 모든 구역을 센 문서는 어느 값이든 출력이 같고, 글(마크다운·블록 글)은 어느 값이든 같다(쪽 정보만 다르다). MCP `parse_pages`·`parse_chunks` 는 `reflow_pages`. 기본 켬(안 주거나 `true`). `false`(CLI `--no-reflow-pages`)면 다시 짜지 않고 섹션 근사(4.26.3 까지의 기본) |
| `onProgress` | — | 진행률 콜백 `(current, total)` |
| `signal` | 없음 | 취소 신호(`AbortSignal`). 읽기 전, 쪽(PDF·OCR)·구역(HWP·HWPX)·시트(XLS·XLSX) 사이, 파서가 끝난 뒤에 보고 취소되면 결과 대신 `signal.reason` 으로 거부합니다. 수식 OCR 한 쪽처럼 쪽 사이가 아닌 일은 끝난 뒤 멈춥니다. 글 OCR 은 함께 읽던 쪽(최대 세 쪽)이 끝나면 거부합니다. 워커 스레드에서 OCR 할 때는 스레드를 바로 끝내지 말고, 이 신호로 멈춰 `parse()` 가 거부한 뒤에 끝내세요. 계산하는 도중에 스레드를 끝내면 프로세스가 죽을 때가 있습니다. `parse()` 전용(형식별 함수는 보지 않음) |

### 문서 비교 (신구대조표)

```typescript
import { compare } from "kordoc"

const diff = await compare(구버전Buffer, 신버전Buffer)   // HWP ↔ HWPX 교차 비교 가능
// 차트·SmartArt·끼운 엑셀 개체의 값과 그림의 바이트도 견준다(형식이 같을 때만. PDF 그림은 뺀다).
// 빼려면 { charts: false, xlsxImages: false, images: false }
// 메모와 숨은 설명(HWP·HWPX)의 글도 견준다(형식이 같거나 HWP ↔ HWPX 일 때). 작성자·시각만 다르면 같은 메모다. 빼려면 { memos: false }. pages 를 주면 그 쪽 메모만 견주고 숨은 설명은 뺀다
// 이 변경은 본문 뒤에 source: "memo" | "hiddenComment" 를 단 문단("[메모] 메모 글 「붙은 글」")으로 나온다
// diff.stats → { added: 3, removed: 1, modified: 5, unchanged: 42 }
// diff.diffs → BlockDiff[] (표는 셀 단위 diff 포함)
```

### 양식 필드 추출 · 채우기

```typescript
import { parse, extractFormFields, fillForm } from "kordoc"
import { readFileSync, writeFileSync } from "fs"

const r = await parse(buffer)
if (r.success) {
  const form = extractFormFields(r.blocks)
  // form.fields → [{ label: "성명", value: "홍길동", row: 0, col: 0 }, ...], form.confidence → 0.85
}

// 원본 서식 보존 모드 — 글꼴·크기·정렬 유지 (HWP 5.x 는 서식 그대로 HWPX 로 바꿔 채워 HWPX 로 낸다)
const filled = await fillForm(readFileSync("신청서.hwpx"), {
  성명: "홍길동", 주민등록번호: "900101-1234567", 주소: "서울특별시 광진구 능동로 120",
}, "hwpx-preserve")
writeFileSync("신청서_작성완료.hwpx", Buffer.from(filled.output as ArrayBuffer))
// filled.fill.filled → 채운 필드, filled.fill.unmatched → 매칭 실패한 키
// filled.fill.warnings → 값이 덮인 키("성 명"과 "성명"은 같은 키), 덮지 않아 넣지 못한 칸과 그 이유. 있을 때만
```

- 값이 배열이면 같은 라벨의 등장 순서대로 하나씩 씁니다. 행 머리(`신청인`·위임장 `대표자`) 옆의 하위 라벨 칸(`상호 또는 법인명칭`·`성 명`)은
  값 자리로 보지 않아서, 다른 키를 함께 주는지와 상관없이 순서가 같습니다. 쓸 칸이 없는 키는 `unmatched` 로 알립니다.
- 열 머리 아래의 날짜 자리표시(`년 월 - 년 월`)는 값으로 덮어씁니다.
- 고르기 칸(`□ 예 □ 아니오`·`[ ] 예 [ ] 아니오`)은 덮지 않습니다. 고를 항목 이름을 키로 `"☑"` 를 주면 `☑ 예`·`[√] 예` 로 표시합니다.
  `[ ]` 항목은 이름 전체(`변경 신고`)가 같아야 고릅니다. 네모가 이름 뒤에 있으면(`동의함 □ 동의하지 않음 □`) 그 앞 이름의 네모에 표시하고, 표 밖 줄도 고릅니다.
  같은 줄이 여럿이면 `["", "☑"]` 처럼 줄마다 하나씩 줍니다(빈 글은 고르지 않음).
- 빈 이름표나 서명란이 따로 있는 여러 줄 칸(`성 명 : (인)`·`주 소 :`)도 옆 이름표의 값으로 덮지 않습니다. 칸 안 이름표(`성명`·`주소`)를 키로 주면
  쌍점 뒤에 적고 `(인)` 은 남깁니다.
- 한 칸짜리 상자(서약서) 안의 `업 체 명 :` 같은 줄도 표 밖 본문처럼 채우고, 줄 끝의 날인 표시 `(인)`·`(서명 또는 인)` 은 남깁니다.
- 2단 머리 표(`기 간`·`근 무 처` 세로 병합 + `담당업무` 아래 `분야`·`내용`)는 네 열 모두 아래 데이터 행에 채웁니다.
- `filled[].target` 은 값을 쓴 칸입니다 — `{ table, row, col }`: `--keep-layout-tables --keep-empty-cols` 추출의 표 번호(문서 순서, 중첩표 포함 0부터)와
  그 표의 격자 행·열. 표 밖 본문·누름틀 채움에는 없습니다.
- `filled[].replaced` 는 값으로 바꾸기 전에 그 자리에 있던 글입니다. 빈 자리나 `○○○` 같은 본보기 글자에 적었을 때, 누름틀이나 `{{변수}}` 를 채웠을 때는 없습니다. 이름으로 알아보지 못한 옆 칸 이름을
  덮었는지 이것으로 봅니다. CLI 와 MCP `fill_form` 은 이런 자리를 한 줄로 알립니다.

```bash
# 채우기 전에 키·배열 번호별로 값이 들어갈 칸을 확인 (파일을 쓰지 않음)
npx kordoc fill 서식.hwpx -j fields.json --dry-run
# → { "targets": [{ "key": "대표자", "index": 1, "value": "…", "target": { "table": 2, "row": 0, "col": 3 } }, …], "unmatched": [] }
#   같은 칸을 나중 키가 다시 쓰면 그 항목에 "overwrittenBy": "<키>", 이미 글이 있던 칸이면 "replaced": "<있던 글>"
```

### 내장 표준 기안문 서식 + 누름틀 채우기

표준 기안문 서식(「행정 효율과 협업 촉진에 관한 규정 시행규칙」 별지)이 패키지에 들어 있어 이름만으로 공문서를 만듭니다. 서식 출처: [rhwp](https://github.com/edwardkim/rhwp) (MIT).

| 이름 | 서식 | 용도 | 누름틀 |
|------|------|------|--------|
| `gian` (일반기안문) | 별지 제1호서식 | 대외 시행문·협조문 | 23곳 — 행정기관명·수신자·경유·제목·본문·붙임·발신명의·기안자·검토자·결재권자·시행번호 등 |
| `gian-simple` (간이기안문) | 별지 제2호서식 | 내부결재 보고서·계획서(결재란 표) | 13곳 — 생산등록번호·결재직위1~4·제목·요약설명·작성일 등 |

```bash
npx kordoc fill --list-templates                                # 내장 서식 목록 + 필드
npx kordoc fill --template gian -j 값.json -o 기안문.hwpx
npx kordoc fill templates:간이기안문 -f '제목=…' -o 보고.hwpx     # 위치 인자 표기도 같음
```

- 누름틀 이름으로 먼저 채우고 남은 키는 라벨로 찾습니다 — 누름틀이 있는 어떤 HWPX·HWP 5.x 서식에도, 어느 출력 형식(`--format`)에도 동작.
- 여러 줄 값은 문단 안 줄바꿈으로 들어가고, 원본 서식은 그대로입니다.
- API: `extractClickHereFields` → `fillHwpx(buf, 값)`. MCP `fill_form` 은 `template` 파라미터로 같은 서식을 씁니다.

### `{{변수}}` 를 적은 서식 채우기

한글에서 글자로 적은 `{{성명}}` 을 값으로 바꾸고, `{{#명단}}` 과 `{{/명단}}` 사이를 항목 수만큼 늘립니다. 표기는 [Mustache](https://mustache.github.io/mustache.5.html) 의 변수·구획입니다.

| 표기 | 하는 일 |
|------|---------|
| `{{성명}}`, `{{신청인.성명}}` | 값을 넣습니다. `{{성 명}}` 도 `성명` 과 같은 이름입니다 |
| `{{#명단}}` … `{{/명단}}` | 목록이면 항목마다 반복하고, 값이 있으면 한 번 남기고, 비었거나 `false` 면 지웁니다 |
| `{{^명단}}` … `{{/명단}}` | 비었을 때만 남깁니다 |
| `{{@번호}}`, `{{.}}` | 반복한 차례(1부터), 항목이 글일 때 그 글 |

```bash
# 표의 한 줄에 {{#명단}}{{@번호}} | {{성명}} | {{소속}}{{/명단}} 을 적은 서식
npx kordoc fill 명단서식.hwpx --dry-run                      # variables 에 변수 이름과 종류(value·section)
npx kordoc fill 명단서식.hwpx -j 값.json -o 명단.hwpx
# 값.json: { "제목": "교육 대상자", "명단": [{ "성명": "김가온", "소속": "총무과" }, { "성명": "박하늘", "소속": "기획과" }] }
```

- 늘리는 단위는 여닫는 표시를 둔 자리로 정합니다: 한 표의 칸이면 그 줄, 문단이면 그 문단들(사이의 표 포함), 한 문단 글 가운데면 그 글. 여러 줄을 한 묶음으로 늘릴 수도 있습니다.
- 표는 줄 번호·합친 칸·높이·테두리를 함께 맞춥니다. 반복할 줄이 묶음 밖의 줄과 합쳐져 있어 늘릴 수 없으면 그대로 두고 알립니다.
- 변수를 먼저 채우고, 변수에 쓰지 않은 값은 누름틀·이름표 칸에 넣습니다. 값이 없는 변수는 글자를 그대로 두고 경고에 적습니다.
- HWPX·HWP 5.x 서식에서, 어느 출력 형식(`--format`)에도, 명단(`--rows`)으로 여러 장 만들 때도 됩니다.
- API: `extractVars(buf)` → `fillHwpx(buf, 값)`. MCP 는 `parse_form` 의 `variables` 로 이름을 보고 `fill_form` 에 값을 줍니다.

### HWPX 생성 (Markdown → HWPX)

```typescript
import { markdownToHwpx } from "kordoc"

const hwpx = await markdownToHwpx("# 제목\n\n본문\n\n| 이름 | 직급 |\n| --- | --- |\n| 홍길동 | 과장 |")

// display math → HWPX 네이티브 수식(<hp:equation>) — \frac·\sqrt·첨자·Greek·적분/극한·화살표·관계 연산자·matrix 의 LaTeX-like subset
await markdownToHwpx("피타고라스\n\n$$a^2 + b^2 = c^2$$")

// 인라인 수식 $…$ (본문·표 셀) → 글 흐름 안 수식 개체(treatAsChar). 기본은 글자 유지(가격 표기 $ 오인 방지)라 opt-in — CLI --inline-math, MCP inline_math.
// 짝이 맞는 $…$ 만 수식: 여는 $ 뒤·닫는 $ 앞 공백 아님, 닫는 $ 뒤 숫자 아님, \$·$$·인라인 코드 제외 (Pandoc 규칙)
await markdownToHwpx("본문 $x^2+1$ 끝", { inlineMath: true })

// 공문서 모드 — 항목부호 8단계 + 내어쓰기 + 공식 여백/명조 자동
// preset: official | report | plan | notice | minutes | gaejosik | press | ministry(업무보고) | bangchim(서울방침) | gwangjin(광진구)
await markdownToHwpx("1. 추진배경\n  - 세부 항목\n2. 추진계획", { gongmun: { preset: "보고서" } })

// 정부 표준 개조식 보고서 — 표지·목차(장식 배너)·로마숫자 장헤더·본문 제목박스·쪽번호("- 1 -", 표지·목차 제외)
await markdownToHwpx(md, {
  gongmun: {
    preset: "개조식",
    cover: { org: "기관명", date: "2026. 7. 11." },
    toc: true,                          // h2 목록 → Ⅰ Ⅱ Ⅲ 목차 (개조식은 표지와 함께 기본 켬)
    approval: ["담당", "팀장", "과장"],   // 결재란 (선택)
    pageNumbers: true,                  // 쪽번호 (개조식·보고서·계획서 기본 켬)
    endMark: false,                     // 본문 끝 "끝." (기안문 기본 켬)
  },
})
```

- 표 구분 줄의 `:-:`·`--:` 는 칸의 가운데·오른쪽 정렬이 됩니다(공문서 모드는 열 내용으로 정렬을 정합니다). 줄 앞뒤의 `|` 를 쓰지 않은 표도 표로 만들고, 할 일 항목 `- [ ]`·`- [x]` 는 `☐`·`☑` 로 넣습니다.
- 취소선 `~~글~~` 과 밑줄 `<u>글</u>` 은 그 글자 모양으로 넣습니다(HTML 표 칸은 밑줄만). 제목 표·목차처럼 글자만 담는 자리에는 글만 남습니다.
- 개조식 장 안 절은 `### 1. 절 제목`(번호칸 띠), □ 대항목은 번호 없는 `### 제목` 입니다. 표 바로 앞 「< 표 제목 >」 문단은 가운데 캡션, 「(단위: 억원)」은 오른쪽 작은 글씨, 표 바로 뒤 「자료 : …」는 출처행이 됩니다(보고서·계획서·서울방침도 캡션·단위 줄 같은 처리, 자료 줄은 ※ 참고).
- 광진구(`gwangjin`, 별칭 `광진구`): 광진구 보고서 사람 글 23건 실측 서식. `#` 제목 뒤 날짜 줄(`2026\. 10. 28.(수)`)과 ☎ 담당 줄은 머리 표 둘째 줄(날짜 칸·담당 칸), 그 뒤 `>` 는 바탕 없는 요지 상자(0.12mm), `##` 은 Ⅰ 네모 칸 + 밑줄 장 제목, `⇒ …` 줄은 결론 점선 상자(#FFFAEB), 본문의 `>` 인용은 ※ 참고 점선 상자(#F2F2F2), 표 첫 칸에 "우리 구"·"광진"이 든 줄은 강조 바탕(#FFFAEB), 표 머리 #F0F0F0. □ HY견고딕 16·○ 신명 태명조 15·- 신명 태명조 14·※ 맑은 고딕 13, 여백 좌우 18·위아래 15mm, 두 글자 □ 제목은 "현    황"처럼 띄웁니다. 글은 `writing_guide`(`agency: "광진구"`) 규칙대로 쓰고 `lint --writing 광진구`로 견줍니다.
- 요약 상자 바탕은 `summaryFill`(`--summary-fill`, MCP `summary_fill`)로 `#RRGGBB` 또는 `none` 을 고릅니다.
- 보고서·계획서·서울방침 목차(`toc: true`)는 쪽 칸에 장이 시작하는 쪽(본문 첫 쪽 = 1)을 넣고, 붙임 줄을 장 아래에 싣습니다. 쪽은 kordoc 조판 기준입니다.
- 표는 정부 문서 관행(머리행 음영·이중 하변·내용 비례 열폭)을 자동 적용합니다. 테마·참조 문서 표 서식(`hwpxToProfile`)도 받습니다.
- 보고서·계획서·개조식·서울방침은 `#` 제목 바로 뒤 인용문(`> …하고자 함`)이 요약 상자가 됩니다. 개조식은 본문 첫 쪽 제목 상자 아래에 둡니다. `cover:false` 개조식은 맨 앞 `#` 하나가 첫 쪽 제목 상자가 되고 목차는 기본으로 꺼집니다(`#` 이 여럿이면 종전대로 장 머리). 보고 목적 한 문장(쉼표 허용) 3줄 이내로 쓰고, 넘거나 두 문장 이상이면 경고합니다. 업무보고는 `> ▪ …` 인용문이 자리와 관계없이 성과 요약 상자가 됩니다.
- CLI: `kordoc generate 보고서.md -o 보고서.hwpx --preset 개조식 --org 기관명 --approval 담당,팀장,과장`
- HWP(5.0) 저장: `-o 보고서.hwp`(MCP `generate_document` 는 `output_path` 를 `.hwp` 로). kordoc 이 만든 HWPX 를 optional peer dep `@rhwp/core`(MIT, 풀면 약 32MB)로 옮겨 쓰므로 `npm install @rhwp/core` 가 필요합니다. 라이브러리는 `await hwpxToHwp(await markdownToHwpx(md))`. 옮기며 빠진 내용이 있으면 경고(`warnings`)로 알립니다. 변환은 동기 wasm 이라 큰 문서에서 오래 걸리고 그동안 이벤트 루프를 막습니다. 서버에서는 `{ worker: true, timeoutMs, signal }` 으로 worker 스레드에서 돌리고 시간 상한·취소 신호에 멈추게 하세요(MCP·CLI 가 이렇게 씁니다).

### 레이아웃 보존 렌더

한컴이 HWPX 에 저장한 조판 캐시로 원본 모양을 그대로 그립니다(서버에 한컴 불필요). 캐시가 없는 생성본은 내장 reflow 엔진이 조판합니다. 수식 개체는 저장된 상자 자리에 분수·첨자·근호·행렬 모양으로 그립니다. 차트와 엑셀 같은 OLE 개체는 한글이 문서에 함께 저장한 그림으로 그리고, 그 그림이 없는 차트는 차트 자료로 그립니다.

```typescript
import { renderHwpxToSvg, renderDocument, extractRenderedRegions } from "kordoc"

const r = await renderHwpxToSvg(readFileSync("결재문서.hwpx"), { highlights: ["예산"] })
// r.svg, r.width/r.height (pt), r.pageCount, r.stats { texts, images, tables }, r.warnings
const g = await renderHwpxToSvg(generatedHwpx, { reflow: true })   // 조판 캐시 없는 생성본

// 통합 렌더 — HWPX·HWP(5.x), 페이지별 PNG + 표 영역 crop
const { scene, assets } = await renderDocument("결재문서.hwp", { format: "png", pages: "1-2" })
const crops = await extractRenderedRegions("결재문서.hwp", { types: ["table"] })
```

CLI: `kordoc render 결재문서.hwpx -o 결재문서.svg` (`--highlight 예산`, `--no-reflow`). 미리보기 앱 연동용 상주 렌더는 `kordoc render-worker`.

### 대량 변환 — 상주 파싱 워커

```typescript
await parse(buffer, { images: false })                   // 이미지 바이트 없이
await parse(buffer, { plain: true, htmlTables: true })   // 글 위주 + 모든 표를 HTML 로
```

`kordoc parse-worker` 는 프로세스를 띄워 둔 채 stdin JSON 한 줄마다 한 줄로 답합니다(파일마다 node 를 새로 띄우지 않음).

```text
시작  {"ready":true,"version":"4.18.8","protocol":1}
요청  {"id":1,"file":"문서.hwpx","images":false,"ocr":"off"}
응답  {"id":1,"rss":183500800,"result":{ …--format json 과 같은 결과, 실패도 success:false 로… }}
종료  {"cmd":"quit"}  (또는 stdin 닫기)
```

요청은 `ocr`(`"off"`·`"auto"`·`"force"`)·`formulaOcr`·`password` 를 받고, 응답의 `rss`(메모리)로 워커 교체 시점을 정하면 됩니다.
`--protocol 2` 는 `ParseOptions`(예: `tableFormat`)와 이미지 파일 전송을 받습니다. Java·Python SDK 가 이 경로를 씁니다 — [parse-worker 프로토콜](parse-worker-protocol.md).

### OCR (스캔·이미지 PDF)

```typescript
await parse(buffer, { ocr: true })      // OCR 필요 쪽 + 그림 속 글 (PP-OCRv5 korean, 첫 사용 시 모델 ~18MB 다운로드)
await parse(buffer, { ocr: "force" })   // 전 쪽 강제
await parse(buffer, {                   // 외부 OCR (Claude Vision, Tesseract 등)
  ocr: async (pageImage, pageNumber, mimeType, area) => myOcrService.recognize(pageImage),  // area: "page" | "image" | "line"
})
```

- 외부 OCR 함수는 OCR 할 쪽이면 쪽 전체를 받고, 텍스트층이 멀쩡한 쪽의 글 없는 그림(차트 등)이면 그 그림 영역만 잘라 받습니다. 결과는 그 그림 자리에 들어가고, 표 칸 안 그림이면 그 칸 안에 들어갑니다(#225).
- 외부 OCR 완전 예제: [`examples/minicpm-ocr`](../examples/minicpm-ocr) — 자체 호스팅 MiniCPM-OCR(vLLM·SGLang·llama.cpp·Ollama)을 `OcrProvider` 로 연결합니다. 네트워크 호출은 예제 코드가 맡고 kordoc 본체는 통신하지 않습니다. 처리 시간·쪽 단위 CER 실측 스크립트도 들어 있습니다.
- API 키 없이 로컬에서 읽습니다(PP-OCRv5 korean ONNX — 완성형 한글 11,172자 전량).
  글 OCR은 줄을 여러 워커 스레드로 나눠 읽습니다. Apple Silicon 맥에서 Node로 돌리면 설정하지 않아도 검출과 줄 인식을 GPU(WebGPU)에 맡깁니다. GPU는 따로 띄운 프로세스에서 돌고, 값이 갈릴 수 있는 줄은 CPU로 다시 읽어 글과 상자를 CPU 결과와 맞춥니다(신뢰도는 소수점 아래 넷째 자리쯤에서 다를 수 있습니다). GPU를 못 쓰면 까닭을 stderr로 알리고 CPU로 읽습니다. GPU를 쓰지 않으려면 `KORDOC_ORT_PROVIDERS=cpu`를 설정합니다.
  같은 GPU를 애플의 [MLX](https://github.com/ml-explore/mlx)로 쓰면 줄 인식 계산이 더 빠릅니다. 파이썬 가상 환경에 `pip install mlx`로 설치하고 `KORDOC_MLX_PYTHON`에 그 파이썬의 절대 경로를 줍니다(예: `KORDOC_MLX_PYTHON=/opt/kordoc-mlx/bin/python`). 값을 맞추는 방식은 WebGPU와 같습니다. MLX를 못 쓰면 까닭을 stderr로 알리고 WebGPU로 읽습니다.
  다른 GPU를 쓰려면 `KORDOC_ORT_PROVIDERS=auto`를 설정합니다(OCR·수식·PII 모델 공통). 이때는 워커로 나누지 않고 지정한 EP 하나로 읽습니다. 플랫폼별 GPU EP를 순서대로 시도하고, 모두 실패하면 CPU로 실행합니다 — Windows `dml`→`webgpu`, macOS `webgpu`, Linux x64 `cuda`→`webgpu`, Linux arm64 `cuda`. 직접 고르려면 `cuda,cpu`처럼 EP를 쉼표로 나열합니다. Linux x64 CUDA는 `npm install onnxruntime-node --onnxruntime-node-install=cuda12`로 CUDA EP를 받아야 하고, Linux arm64 공식 바이너리에는 GPU EP가 없습니다. EP에 따라 연산 오차로 인식 결과가 조금 달라질 수 있습니다.
  CPU를 덜 쓰게 하려면 `KORDOC_ORT_THREADS=2`처럼 모델 계산에 쓸 스레드 수를 정합니다(글 OCR 기본은 코어의 80%이고, 더 크게 줘도 8개까지만 씁니다. 스레드마다 모델을 따로 올려 메모리를 씁니다. 수식·PII는 물리 코어 수). 메모리를 줄이려면 맥에서는 `KORDOC_ORT_PROVIDERS=cpu`도 함께 줍니다(GPU를 쓰는 동안은 스레드 수를 줄여도 메모리가 줄지 않습니다). 문서를 여러 프로세스로 나눠 읽거나 다른 작업과 함께 돌릴 때 씁니다. 우선순위를 낮춰 천천히 돌릴 때는 `KORDOC_OCR_PAGE_TIMEOUT_SEC=300`처럼 쪽 하나의 제한 시간을 늘립니다(기본은 글 120초, 수식 60초이고, 넘긴 쪽은 건너뛰고 경고합니다).
- 텍스트층이 없거나 깨진 쪽, 스캔에 다른 프로그램의 OCR 글을 숨은 글자층으로 얹은 쪽만 OCR 하고, 스캔본의 표 구조도 복원합니다.
  `ocr: true` 가 아니면 숨은 글자층의 글을 그대로 내고 `SCAN_TEXT_LAYER` 로 경고합니다.
- 깨졌다고 판정한 쪽도 OCR 글과 텍스트층 글의 낱말이 80% 이상 같으면(양쪽으로 재서 작은 값) 텍스트층을 그대로 둡니다. 공백을 제어 문자로 적은 PDF 가 여기에 듭니다.
  그 쪽의 `pageQuality` 는 `needsOcr: true` 인 채 `ocrApplied` 가 없고, 텍스트층이 표의 행을 나누지 못한 쪽은 OCR 결과를 씁니다(#531).
- 텍스트층이 대부분 멀쩡한 쪽에 유니코드 매핑이 없는 글자(`���ml`)가 섞여 있으면 그 글자가 든 줄만 잘라 OCR 로 채웁니다(`ocr: true`·함수. 깨진 글자가 20% 이상이거나 돌린 쪽은 제외).
  앞뒤 글자와 맞지 않으면 채우지 않습니다. 줄 전체가 깨졌으면 맞춰 볼 글자가 없어 읽은 대로 채우므로 틀릴 수 있습니다. 채운 글자 수는 쪽마다 `OCR_APPLIED` 로, 읽지 못한 이유는 `OCR_FALLBACK` 으로 알립니다.
  외부 OCR 함수는 이런 줄마다 한 번씩 더 불립니다(문서마다 1,000번까지. 이런 줄이 200개를 넘는 쪽은 읽지 않습니다).
- 스캔에 찍힌 붉은 도장은 붉은 잉크를 빼고 읽어 아래 글을 살립니다. 도장에 새긴 글은 결과에 없습니다(`OCR_STAMP` 경고).
- 쪽 위아래 가장자리의 철 구멍 자국과 점으로 찍은 로고가 "C C C" 로 읽히면 결과에서 뺍니다(`OCR_MARGIN_GLYPH` 경고). 뺀 줄은 `ocrLines: "all"` 에 `dropped: true` 로 있습니다.
  도장 자리는 `ocrLines` 의 쪽마다 `stamps` 상자로 받습니다. 그 자리와 겹친 줄은 도장에 가려 잘못 읽었을 수 있습니다.
- 모델 관리: `kordoc models --status` (폐쇄망은 `--export`/`--import`).
- HWP·HWPX 본문에 넣은 그림 속 글은 `ocr: true`·`"force"`·함수일 때만 읽어, 그 그림 블록(`![image](image_001.png)`) 바로 뒤에 문단·표로 넣습니다
  (표 칸 안 그림은 그 칸 안에). 기본(`ocr` 미지정)은 원문 글만 내 산출이 바뀌지 않습니다. 가로·세로 24px 미만 장식 그림과 WMF·EMF 는 건너뜁니다.
  DOCX·XLSX·PPTX 의 그림은 대상이 아닙니다 — 필요하면 `result.images[]` 를 `parseImage` 로 따로 읽으세요.

#### OCR 줄·모델 선택

```typescript
const r = await parse("스캔본.pdf", { ocr: true, ocrLines: true, ocrDet: "server", ocrDetLongSide: 1920 })
for (const page of r.success ? r.ocrLines ?? [] : []) {
  for (const line of page.lines) console.log(page.pageNumber, line.text, line.confidence, line.box)  // box: {x, y, w, h}
}
await parse(buffer, { ocrRec: { path: "/models/my-rec.onnx", sha256: "…" } })   // 미세조정한 rec (같은 사전)
await parse("수기 신청서.pdf", { ocr: true, ocrRec: "handwriting" })              // 손글씨 인식 모델
await parse("스캔 묶음.pdf", { ocr: true, ocrRec: "auto" })                       // 손글씨 쪽을 너그러운 문턱으로
await parse("인쇄 스캔.pdf", { ocr: true, ocrRec: "printed" })                    // 손글씨 모델을 받지도 쓰지도 않음
```

- `ocrLines` 의 상자는 OCR 래스터 픽셀(왼쪽 위 원점)입니다. 페이지마다 `width`·`height`·`scale`(px/pt, PDF 기본 3 = 216dpi)·`deskewAngle` 이 붙고(행마다 편 페이지는 `dewarp` 도),
  블록 `bbox`(PDF pt, 아래 원점)로는 `x / scale`, `쪽 높이 − (y + h) / scale` 로 옮깁니다. 이미지 입력은 EXIF 방향대로 세운 이미지 픽셀입니다(24MP 를 넘어 줄였으면 줄인 크기).
  기울기를 보정한 쪽(`deskewAngle` ≠ 0)은 돌린 래스터 기준입니다 — 입력 좌표로는 θ = `deskewAngle`(도), (cx, cy) = ((`width`−1)/2, (`height`−1)/2) 로
  `x₀ = cx + (x−cx)·cosθ − (y−cy)·sinθ`, `y₀ = cy + (x−cx)·sinθ + (y−cy)·cosθ` 입니다(상자 네 꼭짓점에 적용).
  글줄 기울기가 위아래로 달라(휴대폰 사진의 원근 등) 회전 대신 행마다 세로로 밀어 편 페이지는 `dewarp: { cx, knots }` 가 붙습니다. 원근에 회전이 겹친 쪽은 먼저 `deskewAngle` 만큼 돌린 뒤 펴므로 둘 다 붙을 수 있습니다. `knots` 는 [행 y(px), 그 행의 기울기 θ(도, `deskewAngle` 과 같은 뜻)] 쌍이고
  θ(y) 는 기준점 사이를 직선으로 잇습니다(바깥은 끝 기준점 각). 입력 좌표로는 `x₀ = x`, `y₀ = y + (x − cx)·tan θ(y)` 입니다(상자 네 꼭짓점에 적용). 둘 다 붙은 쪽은 이 펴기를 먼저 되돌리고 위 회전식을 나중에 적용합니다. 가로 표를 눕혀 찍어 래스터를 90° 더 돌린 페이지에는 `dewarp` 가 없습니다.
- 괘선이나 칸 클립으로 찾은 표 칸(스캔·텍스트층 PDF 모두)은 `cells[r][c].bbox` 에 칸 좌표가 있습니다. 표 블록 `bbox` 와 같은 단위라
  래스터 픽셀로는 `x · scale`, `(페이지 높이 − y − height) · scale` 입니다. 옵션 없이 늘 붙고 마크다운은 그대로입니다.
- 줄은 블록을 만드는 데 쓴 것입니다. 텍스트층이 있는 페이지의 그림 영역만 읽은 페이지는 `regionsOnly: true` 이고 영역 안 줄만 담깁니다(그림 글 병합 판정 전). 이 경로는 원본 PDF 영역과 좌표를 맞추기 위해 페이지 전체를 회전하거나 펴지 않으며 `deskewAngle`은 0이고 `dewarp` 도 없습니다.
  사용자 OcrProvider·HWP 삽입 그림 OCR 은 줄 좌표가 없어 해당하지 않습니다. 옵션을 끄면 결과는 이전과 같습니다.
- `ocrLineCandidates: N`(1~5)은 줄마다 `candidates` 를 `probability` 높은 순으로 붙입니다. `probability` 는 그 읽기의 확률(같은 글이 되는 CTC 정렬을 모두 더한 값, 빔 32·시점마다 상위 8 클래스의 근사)이라
  같은 줄의 후보끼리 견줄 수 있고, 줄의 `confidence`(가장 유력한 정렬에서 글자별 최고 확률의 평균)와는 다른 척도입니다. 줄의 `text`·`confidence` 는 그대로입니다. 후보 글은 표기 후처리 전의 인식 결과라 기호·글머리에서 줄 `text` 와 다를 수 있으며,
  줄 상자 하나를 읽어 그대로 낸 줄에만 붙습니다(이어 붙였거나 다시 읽어 고친 줄에는 없음). 손글씨 모델로 다시 읽은 쪽은 그 모델의 후보입니다.
- `ocrChars: true` 는 줄마다 `chars` 를 붙입니다. 글자마다 `text`(코드 포인트 하나, 공백 포함)·`box`(래스터 px)·`confidence`(그 글자를 고른 CTC 시점의 확률 — 줄의 `confidence` 는 이 값의 평균)입니다.
  `ocrChars: N`(1~5)이면 같은 시점에서 다음으로 확률 높은 글자를 `alternatives: [{ text, confidence }]` 로 N 개까지 더합니다(0.001 이상, 확률 내림차순). 줄 후보(`candidates`)는 줄 전체를 다르게 읽은 것이고, 대안은 글자 자리마다 본 것이라
  틀린 글자가 어디인지(신뢰도 낮은 글자)와 그 자리에 올 글자를 함께 알 수 있습니다. 글자 상자의 세로는 줄 상자 그대로이고, 가로는 이웃 글자의 인식 시점 사이를 나눈 근사입니다(글자 모양을 잰 것이 아님).
  `chars` 를 이으면 줄 `text` 와 같습니다 — 표기 후처리로 글이 바뀐 줄, 이어 붙였거나 다시 읽어 고친 줄, 세로로 돌려 읽은 줄에는 없습니다.
- `pageImages` 는 `ocrLines` 좌표가 가리키는 래스터를 페이지마다 `{ pageNumber, filename, width, height, mimeType, data }` 로 냅니다. 이미지 입력은 실제 포맷과 무관하게
  EXIF 방향대로 세운 이미지(OCR 이 기울기를 보정했거나 행마다 폈으면 그렇게 한 것), PDF 는 OCR 배율로 렌더링한 페이지이고 OCR 하지 않은 페이지와 `ocr: false` 에서도 나옵니다.
  `"webp"` 는 무손실이며 `sharp` 가 없거나 한 변이 16,383px 를 넘는 페이지는 PNG 로 냅니다(`mimeType` 으로 구분). 누적 128MB·래스터 픽셀 합계 10억(1,000페이지)에
  닿은 뒤의 페이지는 빼고 `SKIPPED_IMAGE` 로 경고합니다 — PDF 는 OCR 한 페이지를 먼저 담습니다. 이미지 입력은 같은 페이지가 `images` 에도 실리므로 응답이 크면 `images: false` 를 함께 줍니다.
- OCR 없이 워터마크를 완화한 쪽 그림이 필요하면 `parse(buffer, { ocr: false, pageImages: "watermark-reduced" })`를 씁니다.
  CLI에서는 `kordoc scan.pdf --ocr-mode off --page-images watermark-reduced --format json`을 실행합니다.
  이미지에만 있는 글자는 읽지 않으므로 스캔에는 `NEEDS_OCR` 경고가 남을 수 있습니다.
  쪽 그림은 앞쪽에 같은 무늬가 있는지와 관계없이 한 쪽씩 처리합니다. 조건이 맞지 않으면 보정하지 않은 PNG를 냅니다. 연한 도안도 바뀔 수 있으니 원본 파일을 보관하세요.
- OCR로 본문을 읽을 때는 `parse(buffer, { ocr: true, ocrWatermark: true })` 또는 `kordoc scan.pdf --ocr-mode on --ocr-watermark`를 씁니다.
  `ocrWatermark`만 켜면 OCR이 시작되지는 않습니다. OCR 입력과 내보낸 그림을 모두 보정하려면 `pageImages: "watermark-reduced"`도 지정합니다.
  `pageImages: "png"`는 OCR의 워터마크 보정을 반영하지 않습니다.
- 보정은 짧은 변이 256픽셀 이상인 쪽에서 시도합니다. 1,200만 픽셀까지는 옅은 표시를 찾고, 외부 OCR 함수와 보정 PNG는 본문을 가로지르는 짙은 회색 사선도 검사합니다. 내장 OCR은 짙은 사선 보정 때 정상 글자도 틀린 사례가 있어 이 단계를 건너뜁니다.
  보정 PNG는 2,400만 픽셀까지 반복되는 옅은 유색 사선을 검사합니다. 보정할 근거가 부족하거나 크기 상한을 넘으면 원래 픽셀을 씁니다. [스캔 검증 결과와 한계](ocr-watermark-validation.md)를 참고하세요.
- 로컬 모델 파일은 절대 경로 + SHA-256 이 필수이며, 엔진이 바이트를 읽어 대조한 뒤 그 바이트로 엽니다. rec 출력 클래스 수가 사전 + 2 가 아니면 거부합니다.
  내장 모델(`"server"`·`"handwriting"` 포함)은 `~/.cache/kordoc/models/ppocr/` 에 받고, `KORDOC_OFFLINE` 이면 받지 않습니다. 자동 OCR(`ocr` 미지정)은 고른 모델 파일이 있을 때만 돕니다.
- `ocrRec: "handwriting"` 은 PP-OCRv5 korean rec 를 손글씨·공문서 데이터로 추가 학습한 공개 모델([korean-handwriting-rec](https://github.com/VerifiedIdiot/korean-handwriting-rec), Apache-2.0)입니다.
  수기 신청서·조사표처럼 손글씨가 많은 문서용입니다. v1.2 는 손으로 쓴 금액·날짜의 쉼표·점과 기호(₩ 〃 % + = # ² ~)를 읽고, 사전은 내장 한국어 사전 끝에 ₩·〃 를 더한 전용 사전을 씁니다(`ocrRecDict` 를 지정하면 그 사전을 씁니다).
  기본·`"auto"` 의 다시 읽기는 v1.0(내장 사전)을 그대로 씁니다. 다시 읽기 문턱이 v1.0 기준이고, v1.2 는 인쇄 서식도 학습해 인쇄 쪽에서도 확신도가 올라가므로 확신도만으로는 손글씨 쪽과 인쇄 쪽을 구분하기 어렵습니다.
  기본 설정(4.24.42~)은 쪽마다 기본 모델로 읽고, 글자 확신도 평균이 0.9 미만인 쪽만 손글씨 모델로 다시 읽어 평균이 0.10 넘게 오르거나, 0.08 넘게 오르면서 손글씨 모델 평균이 0.95 이상이고 두 결과 글이 8% 넘게 다르며 글자가 80자 이상일 때 그 쪽을 바꿉니다(4.24.55~, 종전 0.85·0.10). 손글씨 모델(v1.0)은 그런 쪽을 처음 만났을 때 받고(OCR 을 지정하지 않은 PDF 자동 OCR 은 캐시에 있을 때만 씀), 받지 못하면 기본 모델 결과를 그대로 둡니다. `ocrRec: "printed"` 는 기본 모델만 씁니다.
  `ocrRec: "auto"` 는 문턱이 너그럽습니다 — 확신도 평균 0.9 미만인 쪽을 다시 읽어 0.06 이상 오르면 바꾸고, 손글씨 모델을 미리 받습니다(손글씨 쪽은 인식을 두 번 하므로 그만큼 느립니다).
  고른 모델을 받지 못하거나 열지 못하면 기본 모델로 바꾸지 않고 실패(PDF 는 `OCR_FAILED` 경고)로 알립니다.
- MCP `parse_document` 는 프리셋 이름만 받습니다 — `ocr_rec: "handwriting" | "auto"`·`ocr_det: "mobile" | "server" | "medium"`·`ocr_det_long_side`(32~4096). 로컬 모델 파일은 CLI·라이브러리에서 지정합니다.
- 모델 선택마다 엔진 세션을 하나씩 캐시합니다(상주 워커에서 여러 조합을 쓰면 그만큼 메모리를 씁니다).

### PDF 텍스트 품질 신호

PDF 텍스트층에서 [워터마크로 판정한 문구](pdf-watermark-validation.md)는 쪽의 첫 문단으로 남깁니다. 본문 줄과 표를 나눌 때는 이 문구를 제외합니다. OCR을 꺼도 적용됩니다. 태그가 없는 본문 위의 사선 문구는 쪽 품질을 계산할 때 글자 수에 포함합니다.

`parsePdf` 는 쪽별 품질 신호를 줍니다 — 텍스트층이 깨진 쪽을 골라 OCR 로 보낼 수 있습니다.

```typescript
const r = await parsePdf(buffer)
if (r.success && r.qualitySummary?.needsOcr) await parse(buffer, { ocr: true })   // 또는 외부 OCR 큐로
for (const p of r.pageQuality ?? []) if (p.needsOcr) console.log(`p${p.page} 검토 필요: ${p.ocrReason}`)
```

신호: `textChars`·`hangulRatio`·`controlCharRatio`·`replacementCharRatio`·`puaRatio`, `needsOcr`, `ocrReason`(`low_text`·`high_pua`·`high_control`·`high_replacement`·`garbled_hangul`·`vector_text`).

---

### 서식 보존 편집

패치할 Markdown은 원본 표 구조를 유지해 추출합니다.

```bash
npx kordoc 원본.hwpx --keep-layout-tables -o 편집.md
# 편집.md를 수정한 뒤
npx kordoc patch 원본.hwpx 편집.md -o 반영.hwpx
```

`--keep-layout-tables` 없이 뽑은 기본 출력을 고쳐도 됩니다. 테두리가 안 보이는 틀 표에서 풀려 나온 글은 원래 칸을 찾아 넣고, 어느 칸인지 분명하지 않은 편집(틀 안 문단의 추가·삭제, 옆 칸이 빈 이름표 뒤에 붙인 글)이 있으면 고치지 않고 이 옵션으로 다시 뽑으라고 알립니다.

서식의 끝 빈 칸(`대표자 | (빈칸)`)을 채우려면 `--keep-empty-cols` 도 함께 줘서 추출하세요 — 기본 추출은 그 칸을 잘라 냅니다.
글을 써 넣을 빈 상자(한 칸 표)도 이 추출에만 `<table><tr><th></th></tr></table>` 꼴로 나옵니다. `<th>` 안에 쓰면(줄은 `<br>`) 그 상자에 들어가고, 편집본에서 지워도 원본 상자는 남습니다.
빈 칸에 지운 안내 글의 색(회색·파랑)이 남아 있어도 이름표가 검정이면 HWPX 는 새 글을 검정으로 씁니다.
표에 행을 더하면(`<tr>`·`|` 행 추가) 이웃 데이터 행의 서식·병합을 복제해 넣고, 바뀐 행은 같은 자리 원본 행의 칸만 고칩니다(서식 빈 행 1개에 실적 여러 건).
세로로 합친 묶음 안에 행을 넣거나 빼면 그 칸의 `rowspan` 도 같은 수만큼 고치세요(세 행짜리 "총무과"에 한 줄을 더하면 `rowspan="4"`). 맞지 않으면 원본을 두고 `TABLE_ROW_CHANGE` 로 알립니다.
그림이나 안쪽 표가 든 행도 뺄 수 있습니다. 문서의 다른 곳에서 쓰지 않는 그림은 파일에서도 빠집니다(HWP 는 빈 그림으로 바꿉니다). 새 행은 이웃 행에서 글만 본뜨므로 새 그림이나 표를 넣지는 못합니다. 머리말·쪽 번호 정의가 든 행은 빼지 않고 알립니다.
새 행 칸의 `<br>` 은 줄마다 문단이 됩니다. 이웃 행의 칸이 글머리표나 자동 번호를 찍으면 `- 새 글` 처럼 기호까지 쓰세요. 기호는 한 번만 찍히고, 기호 없이 쓴 줄은 `HEAD_MARKER` 로 알립니다.

새로 쓴 글은 마크다운 서식대로 들어갑니다: `**굵게**`, `*기울임*`, `~~취소선~~`, `<u>밑줄</u>`, `<sup>`·`<sub>` 첨자. 문단과 칸의 `<br>` 은 줄바꿈입니다. 이미 있던 글은 원본 서식을 그대로 두며, 글은 그대로 두고 서식만 바꾼 편집은 반영하지 않고 건너뜀으로 알립니다.
그림이나 안쪽 표가 든 칸도 글을 고치고 줄을 더하고 뺄 수 있습니다. 그림과 안쪽 표는 원래 자리에 두며, 자리를 옮긴 편집은 건너뜀으로 알립니다.
인용문과 보고서의 요약 상자는 줄머리 `> ` 를 둔 채 글만 고칩니다. 상자의 줄 수를 바꾸려면 `> ` 줄을 더하거나 빼세요. 줄머리에 `>` 글자를 쓰려면 `\>` 로 적습니다.

HWPX 는 문단을 더하고 지운 편집도 반영합니다(`--no-structure` 로 끔). HWP 5.x 는 본문의 글 문단만 제자리에서 더하고 지우며, 그 밖의 추가·삭제가 있으면 원본을 서식 그대로 HWPX 로 바꿔 반영한 대체본(`<출력>.rewrite.hwpx`)을 함께 냅니다. 새 문단은 같은 항목 부호(□·ㅇ·-·※·1.·가.)를 단 원본 문단 중 가장 가까운 것을 복제해
글만 바꾸므로 들여쓰기·글꼴·굵기가 이웃 줄과 같고, 부호를 바꾼 줄은 새 부호 문단의 서식으로 갈아입습니다. 지운 문단은 문단째 빠집니다(구역 정의·개체·쪽 나눔이 든 문단은 글만 비움).
제목 수준이나 인용 표지를 바꾼 줄도 HWPX 는 같은 모양의 원본 문단이 있으면 그 서식으로 갈아입습니다. 없거나 HWP 면 글만 고치고 `STYLE_NOT_APPLIED` 로 알립니다.
블록 순서 바꾸기는 지원하지 않습니다.

제목(`#`)·인용(`>`)·항목(`- `·`1. `·`□ `·`가. `) 줄은 빈 줄 없이 이어 써도 따로 된 문단으로 읽습니다. 표지 없이 줄만 바꾼 글은 앞줄과 한 문단입니다.
코드 블록과 구분선을 새로 쓴 편집은 건너뜀으로 알립니다. 편집본 전체를 감싼 코드 블록 표지(```` ```markdown ````)는 벗기고 읽습니다.

그림을 바꾸려면 편집본에서 그 그림 줄(표 칸 안 그림 포함)의 경로만 새 그림 파일로 바꿉니다(`![image](새그림.png)`). 개체 크기·위치·테두리는 그대로 두고 그림만 바뀝니다(HWPX·HWP 5.x, PNG·JPG·GIF·BMP).
새 그림은 편집 Markdown 파일이 있는 폴더 기준으로 읽고, 다른 폴더면 `--image-dir` 로 알려 줍니다(MCP `patch_document` 는 `image_dir`). 같은 그림을 문서 여러 곳에서 쓰면 한 곳만 바꿀 수 없어 건너뜁니다.

글이 바뀐 문단은 줄 나눔 정보를 지워 한컴이 새 글에 맞게 다시 짜게 합니다(HWPX·HWP 5.x 공통, 손대지 않은 문단은 그대로).
HWP 5.x 에서 원본 줄 위치를 남기려면 `--keep-lineseg` 를 주세요 — 대신 새 글이 원본 줄 자리에서 끊겨 줄 앞에 빈칸·마침표가 올 수 있습니다.

**서식 베끼기** — 견본 문서의 서식·분위기 그대로 새 문서를 쓸 때도 이 경로입니다. 견본을 `--keep-layout-tables` 로 읽고, 표지·결재란 표·제목·이미지 줄·항목 부호·`**` 강조·표 표기는 둔 채
내용만 새로 써서 `patch 견본.hwpx 새문서.md -o 새문서.hwpx` 합니다. `generate` 는 kordoc 기본 서식으로 다시 짜서 견본의 로고·결재란·글꼴이 남지 않습니다.

반영하지 못한 편집은 `skipped` 에 사유와 함께 나오고, 하나라도 있으면 CLI 종료 코드는 2입니다.
HWPX 원본에서 표 열 추가처럼 제자리에 반영하지 못한 편집이 있으면 원본을 견본으로 새로 쓴 대체본(`<출력>.rewrite.hwpx`)도 냅니다. 편집한 글은 다 들어가지만 본문과 표의 그림은 빠지며, 빠지거나 달라진 것은 ⚠️ 줄(`--json` 은 `warnings`)에 나옵니다.

#### 건너뜀 사유 코드

`skipped` 의 항목마다 `reasonCode` 가 있습니다. `reason` 문장은 사람이 읽는 글이라 판이 바뀌며 다듬고, 코드는 그대로 둡니다. 프로그램에서 사유를 가를 때는 코드를 씁니다.
목록은 `PATCH_SKIP_CODES`(타입 `PatchSkipCode`)로 내보냅니다. CLI `patch --json` 의 `skipped` 와 MCP `patch_document` 결과의 「사유 코드(위 차례): …」 줄(미적용 줄과 같은 차례)에도 같은 코드가 나오고, 세션 `capability()` 의 잠금 사유에도 같은 목록의 `reasonCode` 가 있습니다.
`partial: true` 인 항목(아래 표의 「부분 적용」)은 편집을 적용했지만 편집본과 다른 데가 있다는 알림입니다.

| 코드 | 뜻 |
|---|---|
| `BLOCK_OUT_OF_RANGE` | 블록 번호가 문서 범위 밖 |
| `CELL_OUT_OF_RANGE` | 칸 좌표가 표 범위 밖 |
| `DUPLICATE_EDIT` | 같은 블록·칸·문단을 두 번 고침. 먼저 것만 적용 |
| `EDIT_FORMAT` | 편집 값의 꼴이 틀림(글이 문자열이 아님, 표 블록에 칸 편집이 아님, 편집한 HTML 표를 못 읽음) |
| `SOURCE_MAP_MISS` | 문단·블록·구역의 원문 자리를 찾지 못함(머리말·글상자·캡션 영역, 글 불일치) |
| `TABLE_MAP_MISS` | 표를 원문 표와 맞대지 못함(표 수·좌표·칸 경계 불일치) |
| `CELL_MAP_MISS` | 칸을 원문 칸과 맞대지 못함(좌표·글 불일치) |
| `MERGED_CELL` | 병합에 가려진 칸 |
| `COARSE_ALIGN` | 편집이 많은 큰 문서라 짝이 미덥지 않은 블록 |
| `VERIFY_MISMATCH` | 고친 뒤 다시 읽은 글이 편집과 달라 되돌림 |
| `UNSUPPORTED_BLOCK` | 고칠 수 없는 종류의 블록(그림·구분선 등)이거나 그 블록에 맞지 않는 편집 |
| `CAPTION_EDIT` | 표 캡션 |
| `BLOCK_KIND_CHANGE` | 블록 종류 바꾸기(문단 ↔ 표 등) |
| `STYLE_ONLY` | 글은 그대로 두고 서식·제목 수준만 바꾼 편집 |
| `STYLE_NOT_APPLIED` | 글은 넣었으나 강조·첨자 서식이나 제목·인용 모양을 만들지 못함(부분 적용) |
| `MATH_EDIT` | 수식 고치기·넣기·지우기 |
| `INLINE_OBJECT` | 수식·겹친 글자·양식 개체·누름틀 자리에 걸친 편집 |
| `CONTROL_CHAR` | 제어 문자(탭·필드 등)가 든 새 글이나 문단 |
| `RANGE_TAG` | 범위 태그(형광펜·글자 스타일) 문단을 통째로 바꾸는 편집 |
| `WHITESPACE_UNSTABLE` | 다시 읽으면 다른 글이 되는 글(개체 대체 글 "사각형입니다." 등). 빈칸만 달라지는 글은 쓴 대로 넣음 |
| `FORCED_LINE_BREAK` | 강제 줄바꿈이 든 문단·칸의 줄 경계를 지킬 수 없음 |
| `PARA_SPLIT` | 한 문단이 여러 블록으로 나뉜 조각의 부분 수정 |
| `HEAD_MARKER` | 문단 머리 기호(글머리표·자동 번호·체크 상자)는 문단 모양이라 글만 적용(부분 적용). 체크 상자를 켜거나 끄기만 한 편집은 적용하지 않음 |
| `HWP_RECORD_UNSAFE` | HWP 5.x 레코드 구성이 예상과 달라 안전하게 고칠 수 없음 |
| `TEXT_SLOT_MISSING` | 글을 넣을 문단·글 자리를 만들 수 없음(문단 없는 빈 칸 등) |
| `FOOTNOTE_MARK` | 각주 표기·참조 부호 지우기. 각주는 두고 본문만 적용 |
| `FOOTNOTE_TEXT` | 각주 글 편집을 반영하지 못함. 본문만 적용 |
| `CELL_COMPLEX` | 중첩 표·글상자·서식 조각이 든 칸이라 글 자리를 믿을 수 없음 |
| `CELL_IMAGE` | 칸 안 그림 바꾸기 |
| `CELL_OBJECT_MOVE` | 칸 안 그림·표의 자리 옮기기. 원래 자리에 둠 |
| `NESTED_TABLE` | 중첩 표 넣기·지우기, 너무 깊은 중첩 |
| `CELL_LINE_CHANGE` | 칸 안 줄(문단) 수를 바꾸는 편집을 반영하지 못함 |
| `CELL_LINE_MERGED` | 칸에 더한 줄을 새 문단 대신 마지막 문단에 합쳐 넣음(부분 적용) |
| `CELL_LINE_LEFT_EMPTY` | 칸에서 지운 줄의 문단이 빈 문단으로 남음(부분 적용) |
| `NO_EDITABLE_CELL` | 고칠 수 있는 칸이 없는 표(편집 가능성 판정에만 나옴) |
| `TABLE_STRUCTURE` | 열 수·칸 수·병합 바꾸기 |
| `TABLE_ROW_CHANGE` | 행 넣기·지우기를 반영하지 못함 |
| `TABLE_ROW_KEPT` | 1열 표에서 지운 행이 빈 행으로 남음(부분 적용) |
| `EMPTY_TABLE` | 내용이 없는 새 표 |
| `TABLE_BORDER_MISSING` | 새 표의 테두리 정의를 만들 수 없음 |
| `STRUCTURE_OFF_ADD` | structure: false 라 블록 넣기를 건너뜀 |
| `STRUCTURE_OFF_REMOVE` | structure: false 라 블록 지우기를 건너뜀 |
| `BLOCK_ADD_UNSUPPORTED` | 이 블록은 넣을 수 없음(종류·자리·본뜰 문단) |
| `BLOCK_REMOVE_UNSUPPORTED` | 이 블록은 지울 수 없음(종류·자리·개체가 든 문단) |
| `OBJECT_PARA_TEXT_ONLY` | 개체·구역 정의가 든 문단은 두고 글만 비움(부분 적용) |
| `NEW_PARA_PLACEMENT` | 새 문단이 편집본과 다른 자리에 들어감(부분 적용) |
| `NEW_HEADING_PLAIN` | 본뜰 제목 문단이 없어 새 제목을 본문 모양으로 넣음(부분 적용) |
| `IMAGE_SWAP_NOT_FOUND` | 바꿀 원본 그림 자리를 찾지 못함 |
| `IMAGE_SWAP_SHARED` | 같은 그림을 여러 곳에서 써 한 곳만 바꿀 수 없음 |
| `IMAGE_SWAP_NO_FILE` | 새 그림 파일을 읽지 못함 |
| `IMAGE_SWAP_FORMAT` | 바꿀 수 없는 그림 형식 |
| `IMAGE_SWAP_FAILED` | 그림을 바꾸는 중 오류 |
| `LINK_AS_TEXT` | 링크를 하이퍼링크로 만들지 못해 글자 그대로 넣음(부분 적용) |

## 💻 CLI

[병렬 변환 성능 측정과 제한 사항](parallel-batch.md)

`--ocr-mode <mode>`로 텍스트 OCR을 설정합니다. `--ocr-mode off`처럼 공백을 쓰거나 `--ocr-mode=off`처럼 등호를 써도 됩니다.

- `auto`는 기본값입니다. PDF는 모델이 캐시에 있으면 스캔 쪽과 큰 그림의 글을 인식합니다. 이미지 파일에는 OCR을 자동으로 적용합니다.
- `on`은 OCR이 필요한 쪽과 그림의 글을 인식합니다. 작은 그림과 로고도 읽고, 모델이 없으면 처음 사용할 때 내려받습니다.
- `off`는 자동 OCR을 포함한 텍스트 OCR을 끕니다.
- `force`는 텍스트층이 있는 쪽까지 PDF의 모든 쪽을 OCR로 다시 읽습니다.

기존 옵션도 사용할 수 있습니다. `--ocr`는 `on`, `--no-ocr`는 `off`, `--ocr-force`는 `force`와 같습니다. 기존 옵션을 `--ocr-mode`와 함께 쓰면 오류가 납니다.

PDF의 수식은 `--formula-ocr`로 별도로 인식할 수 있습니다. 이미지 파일의 수식 인식은 이미지 OCR 과정에서 실행됩니다.

`--jobs N`은 상주 프로세스 N개로 파일 단위 병렬 변환을 실행합니다(기본 1). `--jobs > 1`의 다중 입력은 `-d`가 필요하며, 확장자를 제외한 파일 이름이 서로 달라야 합니다. 일부 파일이 실패해도 나머지는 계속 처리하고 종료 코드는 실패로 설정합니다. 작업 프로세스가 죽어도(메모리 부족 등) 그 파일만 실패 JSON 으로 적고, 새 작업 프로세스로 남은 파일을 처리합니다. 완료 로그와 실패 JSON은 완료 순서로 나옵니다. 프로세스 수만큼 메모리 사용이 늘고, 작은 파일은 오히려 느릴 수 있습니다. OCR은 자체 네이티브 스레드도 사용합니다. 단일 문서의 페이지 병렬화나 JavaScript/MCP API 변경은 포함하지 않습니다.

`-o` 확장자가 결과 형식과 다르면(HWPX 를 `결과.docx` 로, 마크다운을 `결과.hwp` 로) 저장하지 않고 알맞은 확장자나 명령을 알립니다. 확장자 없는 이름은 그대로 저장합니다.

```bash
# 변환
npx kordoc 사업계획서.hwpx                           # 터미널 출력
npx kordoc 보고서.hwp -o 보고서.md                   # 파일 저장 (그림은 images/보고서/)
npx kordoc *.pdf -d ./변환결과/                      # 일괄 변환
npx kordoc *.pdf --jobs 4 -d ./변환결과/             # 병렬 변환 (상주 프로세스 4개)
npx kordoc 검토서.hwpx --format json                # JSON (blocks + pages + metadata)
npx kordoc 검토서.pdf --format chunks               # RAG 구조 청크 JSON (breadcrumb + 표 독립 청크)
npx kordoc 보고서.hwpx --pages 1-3                   # 쪽 범위 (겹치지 않는 범위 같은 parse 경고는 마크다운 출력이면 stderr 에 한 줄씩, JSON 은 warnings)
npx kordoc 스캔본.pdf --ocr-mode on                  # OCR이 필요한 쪽과 그림 읽기
npx kordoc 스캔본.pdf --ocr-mode force               # 전 쪽 OCR
npx kordoc 보고서.pdf --ocr-mode off                # 텍스트 OCR 끄기
npx kordoc 잠긴문서.hwpx --password '암호'            # 열기 암호 HWPX/HWP3/HWP5
npx kordoc 시험지.pdf --no-tables                    # PDF 표 감지 끄기
npx kordoc 문서.pdf --format json --no-images         # 이미지 없이 (--plain·--html-tables 도 있음)

# 양식 채우기
npx kordoc fill 신청서.hwpx -f '성명=홍길동,주소=서울' -o 결과.hwpx
npx kordoc fill 신청서.hwpx -j values.json -o 결과.hwpx             # 서식에 적은 {{변수}}·{{#목록}} 도 채움
npx kordoc fill 신청서.hwpx --dry-run                              # 필드 목록만 (누름틀과 값이 빈 "성명:" 줄 포함)
npx kordoc fill 신청서.hwpx -j fields.json --dry-run               # 키·배열 번호별 값이 들어갈 칸(표·행·열), 쓰지 않음
npx kordoc fill 신청서.hwpx -j 값.json --formats '{"날짜":"yy.mm.dd"}' # 필드별 값 서식 (요일은 ddd, 값에 적힌 시각은 hh:mm: "yyyy. m. d.(ddd) hh:mm")
npx kordoc fill 신청서.hwpx -j 값.json --require-unique            # 한 키가 2곳 이상 매칭되면 거부
npx kordoc fill 신청서.hwpx -j 값.json --mask                      # stdout 에 채운 값 대신 안내만
npx kordoc fill --template gian -j 값.json -o 기안문.hwpx           # 내장 표준 기안문 (--list-templates)

# 생성 · 편집 · 검증
npx kordoc generate 보고서.md -o 보고서.hwpx --preset 보고서        # Markdown → 공문서 HWPX
npx kordoc generate 보고서.md -o 보고서.hwp --preset 보고서         # HWP(5.0)로 저장 — npm install @rhwp/core 필요
npx kordoc patch 원본.hwpx 편집.md -o 반영.hwpx                    # 서식 보존 패치 (.hwp 도 자동)
npx kordoc patch 원본.hwpx 편집.md --json --silent                  # 적용 수·건너뛴 편집·검증 잔차 JSON
npx kordoc to-hwpx 문서.hwp                                         # HWP → HWPX (5.x 는 서식 그대로, 같은 이름 .hwpx 가 있으면 -o 필요)
npx kordoc to-hwpx 문서.hwp --engine hancom                         # Windows 한/글 자체 저장(팝업 없이 — 승인·확인·암호 창 안 뜸, HWP 3.x 도 서식 그대로). auto: 한/글 있으면 hancom
npx kordoc compare 구버전.hwp 신버전.hwpx                           # 문서 비교 (차이 있으면 exit 1, --json)
npx kordoc seal 신청서.hwpx --image 도장.png --anchor "(인)" -o 날인.hwpx
npx kordoc memo 보고서.hwpx --anchor "찾을 문구" --text "메모 내용" -o 검토.hwpx   # 앵커 문구에 메모 달기 (.hwp 는 서식 그대로 HWPX 로)
npx kordoc lock 보고서.hwpx --password 'abc-2027' -o 보고서_암호.hwpx   # 열기 암호를 건 사본 (.hwp 는 HWPX 로 바꿔서)
npx kordoc unlock 보고서_암호.hwpx --password 'abc-2027' -o 보고서.hwpx # 열기 암호를 푼 사본 (암호 HWP 는 HWPX 사본으로)
npx kordoc validate 산출물.hwpx                                    # HWPX 구조 검증 (ZIP·필수 파트·XML)
npx kordoc lint 보고서.md                                          # 공문서 표기법 27룰 (md/txt·문서, '-'=stdin, error 면 exit 1)
npx kordoc lint 보고서.hwpx --numbers --styles                      # + 본문↔표 수치 대조·단계별 서식 편차 (확인 목록)
npx kordoc lint 보고서.md --gate --preset 보고서                    # 공문서 게이트: 표기법·문체 error + 윤문(AI 문체)·구성(왜→무엇→어떻게) 지적 → exit 1
npx kordoc lint-blocks 블록.json                                   # 블록 단위 검수: {blocks:[{id,text,table?}],options} → 지적마다 block·offset (편집 도구용)
npx kordoc lint 예산편성.hwpx --budget                              # 예산 검수: 산출근거 곱셈 검산·표 합계·합계 행 위치·외화(원화 먼저·환율)·증감 기준
npx kordoc generate 보고서.md --preset 보고서 --total-row bottom --json  # 표 합계 행 위치(기본 top)·결과 JSON {output, preset, bytes, warnings}
npx kordoc generate 보고서.md -o 보고서.hwpx --preset 보고서 --gate  # 게이트 미통과면 파일 미생성 (docs/gongmun-logic.md)
npx kordoc profile 기관서식.hwpx                                   # 표 서식 프로필 JSON → generate --profile
npx kordoc levels 기관견본.hwpx                                     # 항목부호 단계별 글꼴·크기·굵기 → generate --levels
npx kordoc generate 보고서.md -o 보고서.hwpx --levels-from 기관견본.hwpx  # 견본 단계별 서식 바로 적용
npx kordoc measure 공개보고서.pdf --preset 보고서                     # 보고서 PDF 모양 재기: 여백·줄간격·단계별(□ㅇ-※) 글꼴·크기·장 번호칸 색
npx kordoc generate 보고서.md -o 보고서.hwpx --preset 보고서 --layout 공개보고서.pdf  # 잰 모양을 프리셋 위에 적용(직접 준 옵션 우선, --plain 과 함께 쓸 수 없음)
npx kordoc generate 본문.md -o 새문서.hwpx --template 부서서식.hwpx     # 부서 견본의 제목표·담당 줄·요약 상자·□○-·※·표·참고 띠 서식으로 새 내용
npx kordoc generate 보고서.md -o 보고서.hwpx --preset 보고서 --agency 국세청  # 중앙부처 기관 서식 (보도자료 2,670건 실측, 52곳·공통)
npx kordoc pack build 보고서1.hwpx 보고서2.hwpx 보고서3.hwpx --name 광양시 -o 광양시.kpack  # 기관팩 — 우리 기관 문서로 서식 묶음 (docs/agency-pack.md)
npx kordoc pack info 광양시.kpack --guide                           # 팩 요약·작성 요령
npx kordoc generate 새보고서.md -o 새보고서.hwpx --pack 광양시.kpack       # 팩 서식으로 새 문서 (--pack-kind press …)

# 개인정보 마스킹
npx kordoc redact 민원서류.hwpx -o 마스킹.hwpx                      # 서식 보존 마스킹 + 잔존 재검사 (남으면 exit 2)
npx kordoc redact 민원서류.hwpx --mask-char '*' -o 마스킹.hwpx      # 마스크 문자 (기본 ●)
npx kordoc redact 계약서.hwp --rules rrn,phone,crn --json --dry-run # 룰 선택 + 위치별 리포트만 (crn·IP 는 opt-in)
npx kordoc redact 민원서류.hwpx --rules rrn,phone,email,name,address -o 마스킹.hwpx  # 이름·주소까지 (opt-in)
npx kordoc redact 민원서류.hwpx --model -o 마스킹.hwpx              # 이름·주소를 학습 모델로도 (맨 이름·가린 이름까지, 아래 참고)
npx kordoc redact 명부.hwpx --rules phone,name --keep 02-450-1234 --keep 김민수 -o 마스킹.hwpx  # 남길 글 (아래 참고)
npx kordoc redact 공문.pdf                                         # PDF·DOCX 등은 마스킹된 .redacted.md 만

# 렌더
npx kordoc render 결재문서.hwpx -o 미리보기.svg                     # 레이아웃 보존 SVG (캐시 없으면 reflow)
npx kordoc render 결재문서.hwpx --format png --pages 2-4 -d ./pages # PNG·JPEG·HTML·PDF 도
npx kordoc render 결재문서.hwpx --reflow-mode charAll -o 미리보기.svg # reflow 줄바꿈 keep(어절, 기본)|charAll(글자)

# 모델 · 감시
npx kordoc models --status                          # OCR 모델 상태 (--export/--import 폐쇄망 사이드로드)
npx kordoc check-ocr-models --status-only           # 상태만 JSON (옵션 빼면 없는 모델을 받음)
npx kordoc check-formula-models --status-only       # 수식 OCR 모델(MFD+MFR+tokenizer, ~155MB) 상태만
npx kordoc watch ./수신함 -d ./변환결과              # 폴더 감시 (하위 폴더 구조 유지)
npx kordoc watch ./문서 --webhook https://api/hook  # 웹훅 알림
```

- 개인정보 마스킹 결과는 공개 전에 사람이 최종 확인해야 합니다. 이미지 속 글자는 자동 탐지 범위에 포함되지 않습니다. 주소 룰(`address`)을 켜면 HWPX·HWP 에 든 JPEG·PNG 사진의 촬영 위치(EXIF·XMP 의 위도·경도)도 지웁니다.
- `redact` 종료 코드: 0 은 다 가림, 1 은 실패(잘못된 옵션·빈 `--rules`·`-o` 확장자가 결과 형식과 다름), 2 는 가린 뒤에도 남았거나 검사하지 못한 곳이
  있음입니다. 글자층 없는 PDF 쪽, 읽지 못한 표·개체·문서 이력, 형식을 모르는 미리보기 그림이 2에 듭니다(MCP 는 `isError`). `-o` 는 HWPX·HWP 면 원본과
  같은 확장자, 그 밖의 형식이면 `.md`·`.markdown`·`.txt` 만 받습니다.
- `redact --keep <글>`(여러 번 줄 수 있음, MCP `redact_document` 의 `keep`, 라이브러리 `redactText`·`redactMarkdown` 의 `keep`)은 기관 대표번호·담당자
  이름처럼 남길 글을 처음부터 가리지 않습니다. 걸린 글이 남길 글과 같거나(띄어쓰기·하이픈·점·괄호 무시, 영문 대소문자 무시) 남길 글 안에 낱말째 들어
  있으면("가온시청 031-123-4567" 안의 번호) 남기고, 글자 일부만 겹치면 가립니다(남길 "김민수" 가 다른 사람 "김민" 을 남기지 않게). 주소의 번지 하이픈은 값으로 봅니다
  (남길 "자양로 117" 은 "자양로 11-7" 을 남기지 않음). 본문·표·머리말·
  미리보기 글 어디서나 같은 기준이고 재검사도 남긴 글을 잔존으로 세지 않습니다. 문서 정보·메모의 작성자 칸은 남길 글이어도 가립니다.
  `--json` 리포트의 `kept` 는 본문에서 걸렸지만 남긴 곳 수입니다. 파일을 여럿 주면 리포트 배열에 실패한 파일도 `output: null` 과 `error`·`code` 로 들어갑니다(한 파일이 실패하면 `null`). 같은 비교 함수는 라이브러리 `redactKeepMatcher(keep)` 입니다.
- `redact --model` 은 인명·주소를 사전·문맥 룰과 함께 학습 모델 [schift-io/schift-ko-pii-ax-v1](https://huggingface.co/schift-io/schift-ko-pii-ax-v1)
  로도 찾습니다(name·address 룰을 함께 켬). 룰이 일부러 놓치는 문맥 없는 맨 이름("이수아는 …"), 가린 이름(`홍○동`·`김영*`), 띄어 쓴
  이름(`정 하 늘`), 동·지번만 있는 주소까지 잡고, 가리는 서식은 룰과 같습니다(성·시·군·구는 남김). 처음 한 번 int8 모델(151MB, `--model q4` 는
  81MB)을 `~/.cache/kordoc/models/schift-pii/` 에 받고 SHA-256 을 대조하며, `onnxruntime-node`(optional dependency)가 필요합니다. 512토큰
  조각마다 CPU 로 수십~200ms 가 더 듭니다. 폐쇄망은 온라인 PC 의 같은 캐시 폴더 파일을 반입하세요.
  모델은 npm 패키지에 들어 있지 않고 켤 때만 받습니다. kordoc 은 Schift License v2.0(Apache 2.0 + 직전 회계연도 매출 1천만 달러 초과 법인의 영리 사용
  제한, 연구·평가·비영리는 항상 허용)이 든 2026-11-23 판을 받습니다. 모델 저장소의 2026-12-24 판부터는 v2.1 입니다. 매출 100만 달러나 직원 50명을 넘는 법인의
  영리 사용에 계약이 필요하고 공공기관의 업무 사용도 영리 사용으로 봅니다(모델 파일은 두 판이 같음). 기관 업무에 쓰려면 먼저 모델을 만든 Schift 에 사용 조건을 확인하세요.
  `--model` 없이 쓰는 규칙은 kordoc 코드라 이 조건과 상관없습니다.
- `watch -d` 는 하위 폴더 구조를 그대로 둡니다. 이름이 같고 확장자만 다른 문서(`보고서.hwpx`·`보고서.pdf`)는 먼저 변환한 쪽이 `보고서.md`, 다음 쪽은 확장자를 넣은 `보고서.pdf.md` 로 저장하고 로그에 알립니다. 마크다운 결과의 그림은 `kordoc -d` 처럼 `images/<결과 이름>/` 에 저장합니다(`--format json` 은 JSON 안 base64). `--format` 은 변환과 같은 값(`markdown`·`md`·`json`·`chunks`)을 받습니다.
- `check-ocr-models`·`check-formula-models` 는 없는 모델을 내려받습니다 — 상태만 보려면 `--status-only`.
- 윈도우 명령 창·PowerShell 은 `*` 를 풀지 않고 넘깁니다. 여러 파일을 받는 명령(변환·`to-hwpx`·`redact`·`pack build`)은 `*.pdf` 같은 이름을 직접 풉니다. PowerShell 5.1 의 `>` 는 한글을 깨뜨리니 파일로 받을 때는 `-o` 를 쓰세요.
- 글 파일(`generate`·`lint` 원고, `patch` 편집본, `fill -j`·`--rows` 의 JSON·CSV)은 UTF-8, UTF-16(BOM 있음), CP949 를 가려 읽습니다. 한국어 윈도우의 엑셀 CSV 와 메모장 ANSI 저장본도 그대로 줄 수 있습니다.
- `lint` 에 HWPX·HWP·PDF 등 문서를 주면 본문을 파싱해 검사합니다. 파싱한 글은 연속 공백이 접히고 원문 굵게가 `**` 로
  옮겨지므로 "끝."·붙임 2타와 강조 남발 규칙은 원고(md/txt)에서만 봅니다. `--numbers`·`--styles` 결과는 확인 목록이라 exit 코드에 영향이 없습니다.
- `generate` 는 생성형 AI 채팅창에서 붙여 넣은 흔적(보이지 않는 글자·`【…†…】` 인용 표시·이스케이프된 `\*\*굵게\*\*`)을 정리하고 경고로 알립니다.
- `generate` 는 원고의 HTML 주석(`<!-- … -->`)을 본문에 넣지 않습니다(글자로 쓰려면 `\<!--`). 참조 링크(`[글][1]` 과 `[1]: 주소`)는 링크로 넣고 부른 정의 줄은 뺍니다. 주소가 링크 꼴이 아니거나 부른 곳이 없는 정의 줄은 본문으로 둡니다.
- HWPX `patch` 는 결과를 바이트·구조로도 검사합니다(교체하지 않은 엔트리 그대로·교체한 XML 엄격 파싱·글만 고친 섹션의 태그 보존). 깨지면 파일을 내지 않고 실패합니다. `--no-verify` 면 재파싱 검증과 함께 건너뜁니다(HWP 5.x 패치는 해당 없음).
- 파일을 쓰는 명령(변환 `-o`·`-d`, `to-hwpx`, `render`, `render-worker`, `crop`, `tables`, `seal`, `memo`, `lock`, `unlock`, `patch`, `fill`, `generate`, `profile`, `pack build`(견본), `redact`)은 출력이 입력 파일과 같은 파일이면(대소문자만 다른 이름·하드 링크·심볼릭 링크 포함) 쓰지 않고 실패합니다.
- `lock` 의 암호는 영문·숫자·기호 5~44자입니다. 한/글이 암호를 걸어 저장한 문서와 같은 방식(AES-256)으로 본문·그림·미리보기 글을 잠그고 첫 쪽 미리보기 그림은 뺍니다. 문서 정보의 제목·작성자는 암호 없이도 보입니다. 암호를 잊으면 열 수 없고, 짧은 암호는 프로그램으로 알아낼 수 있으니 길게 정하세요. 배포용 문서와 한컴 DRM 문서는 `unlock` 으로 풀지 않습니다.
- `fill -f` 는 쉼표 뒤에 `이름=` 이 오면 거기서 칸을 나눕니다. 값에 그런 글이 들면 `-j 값.json` 을 쓰세요.
- `to-hwpx --json` 은 실패도 stdout 에 JSON 으로 냅니다. 파일 하나면 `{"success": false, "input", "error", "code"}` 와 exit 2, 여러 파일·폴더면 요약 JSON 의 실패 항목에 `error`·`code` 를 싣고 exit 1 입니다. 변환 경고는 `--json` 이어도 stderr 에 보이고 JSON `warnings` 에 실립니다.
- 출력을 받는 쪽이 먼저 닫으면(`kordoc 문서.hwpx | head`) 오류 메시지 없이 끝납니다. 종료 코드는 그때까지 정해진 값(보통 0)입니다.

### 실패 계약 — 기계 판독 가능한 실패 JSON

변환 실패는 모든 `--format` 에서 stdout 에 아래 JSON 을 내고 exit 1 로 끝납니다 — `code` 로 분기하세요.

```json
{ "success": false, "fileType": "hwpx", "file": "보고서.hwpx", "error": "암호화된 문서입니다 …", "code": "ENCRYPTED" }
```

- 실패는 언제나 `success:false` 객체라 성공 출력(텍스트·배열)과 겹치지 않습니다. 여러 파일이면 실패마다 이 객체가 하나씩 이어서 나옵니다(들여쓴 여러 줄이라 줄 단위로 끊어 읽으면 안 됩니다).
- 종료 코드와 필드는 유지되고 `code` 값은 추가만 됩니다. `error` 문구는 사람용이라 계약이 아닙니다.

| `code` | 의미 |
|---|---|
| `ENCRYPTED` | 열기 암호 문서 (`--password` 필요 또는 불일치) |
| `DRM_PROTECTED` | 한컴 문서보안(DRM) — 열 수 없음 |
| `UNSUPPORTED_FORMAT` | 지원하지 않는 형식 |
| `CORRUPTED` | 시그니처 불일치·복구 불가 손상 |
| `IMAGE_BASED_PDF` | 텍스트층 없는 스캔 PDF (`--ocr-mode on` 필요) |
| `ZIP_BOMB` / `DECOMPRESSION_BOMB` | 압축 폭탄 방어 발동 |
| `NO_SECTIONS` | 본문 섹션 없음 |
| `OUTPUT_TOO_LARGE` | 출력 직렬화가 런타임 문자열 한계 초과 |
| `MISSING_DEPENDENCY` | 선택 의존성 미설치 (onnxruntime-node 등) |
| `EMPTY_INPUT` | 빈 입력 |
| `FILE_NOT_FOUND` | 입력 경로 없음 (ENOENT) |
| `PARSE_ERROR` | 그 외 파싱 실패 |

### 이미지 번들 — `images/<문서 이름>/manifest.json`

`-o`/`-d` 로 저장하면 그림은 문서마다 `images/<문서 이름>/` 에 `manifest.json` 과 함께 저장됩니다(같은 폴더로 여러 문서를 변환해도 안 덮어씀). `--format json --image-refs` 는 바이트 대신 경로만 남깁니다.

```json
[ { "name": "image_001.png", "mimeType": "image/png", "bytes": 68, "source": "BinData/image1.png" } ]
```

- `mimeType` 은 파일 머리(매직바이트)로 확인한 값, `source` 는 원본 컨테이너 안 경로입니다.
- `--chart-images`는 렌더한 차트도 이 번들에 저장합니다. 생성한 이미지에는 `source` 경로가 없습니다. 파일 형식은 `mimeType`으로 확인하세요.

HWPX 기본 차트와 위치가 확인된 HWP 5.x OLE 차트의 링크는 문서에 저장된 쪽 끝에 넣습니다. HWPX에서 한 문단에 글자처럼 배치한 차트 하나씩만 있고 각 문단 사이에 쪽나눔이 있으면 줄 위치가 없어도 쪽을 구분합니다. 저장한 쪽 수와 조판한 쪽 수가 다르고 위치를 확인할 수 없는 차트는 전체 변환에서 문서 끝에 모읍니다. `--pages`로 범위를 지정하면 쪽을 확인할 수 없는 차트 이미지를 생략하고 경고를 냅니다. 일부 차트는 원본 데이터로 간략하게 그립니다.

---

## HTTP 서버

다른 시스템에서 파일을 업로드하고 Markdown을 받으려면 `kordoc serve`를 실행하세요. 단건 호출과 비동기 작업 조회는 [HTTP API 사용법](http-api.md)을 참고하세요.

## 🤖 MCP 서버

자동 설치는 [`npx -y kordoc setup`](#ai-에이전트-연동-mcp--30초). 수동 등록:

```bash
codex mcp add kordoc -- npx -y kordoc mcp          # Codex
```

```json
{ "mcpServers": { "kordoc": { "command": "npx", "args": ["-y", "kordoc", "mcp"] } } }
```

Windows 에서 Claude Desktop 이 `.cmd` 를 못 찾으면 `"command": "cmd", "args": ["/c", "npx", "-y", "kordoc", "mcp"]`.

**23개 도구**

| 도구 | 설명 |
|------|------|
| `parse_document` | HWP/HWPX/PDF/XLSX/DOCX/PPTX/PPT/ODT → Markdown (메타데이터 포함) |
| `detect_format` | 매직 바이트로 포맷 감지 |
| `parse_metadata` | 메타데이터만 빠르게 |
| `parse_pages` | 특정 쪽 범위만. 조판 캐시 없는 HWP·HWPX 도 줄을 다시 짜서 센 쪽으로(`reflow_pages=false` 면 섹션 근사) |
| `parse_table` | N번째 표만 |
| `parse_chunks` | RAG 구조 청크 JSON — 헤딩·개조식 위계 breadcrumb + 표 독립 청크. `row_pages` 를 켜면 표 청크에 행별 원본 쪽 범위 |
| `compare_documents` | 두 문서 비교 (교차 포맷). 바뀐 블록은 이후 글 아래 `이전:` 글, 표는 바뀐 칸마다 이전 → 이후(차트 값도 표로). 200,000자를 넘으면 같은 블록 줄을 뺀다 |
| `parse_form` | 양식 필드를 JSON 으로. 누름틀은 `clickHereFields`(이름·안내문·현재 값), 서식에 적은 `{{변수}}` 는 `variables`. 200,000자를 넘으면 필드 경계에서 끊고 `next_offset` 을 준다(`field_offset` 으로 이어 받기) |
| `fill_form` | 양식에 값 채우기 (HWPX 서식 보존, 서식·유일성 가드, 내장 `template`, 값 JSON 파일 `fields_file` — 값이 대화에 안 남고 응답은 글자 수만). 값이 덮인 키와 넣지 않은 칸의 이유는 응답의 ⚠️ 줄 |
| `patch_document` | 편집한 Markdown 을 원본 HWPX/HWP 에 서식 보존 반영 |
| `convert_to_hwpx` | HWP → HWPX 변환 — HWP 5.x 는 서식 그대로(글꼴·문단 모양·표·그림·도형·수식·머리말·각주·차트), HWP 3.x 는 글·표만. 같은 이름 .hwpx 가 이미 있으면 `output_path` 필요 |
| `extract_profile` | 참조 HWPX 의 표 서식 프로필 JSON — `generate_document` 의 `profile_path` 로 재현 |
| `generate_document` | Markdown(표·수식·차트) → HWPX, 공문서 프리셋 (표 합계 행은 기본 머리행 바로 아래 — `total_row`), 부서 견본 `template_path`·기관팩 `pack_path`, 보고서 PDF 모양 `layout_path`(`preset` 과 함께) |
| `build_agency_pack` | 기관 문서(HWPX) 몇 건 → 기관팩(.kpack) — 대표 견본 고르기·원문 비우기·작성 요령 ([기관팩](agency-pack.md)) |
| `agency_pack_info` | 기관팩 요약·작성 요령 — 팩으로 원고를 쓰기 전에 읽는다 |
| `writing_guide` | 글쓰기 규칙: 기관팩 견본(또는 내장 프로필 `광진구`)에서 잰 구성 순서·분량·끝맺음·표기·자주 쓰는 말. 원고를 쓰기 전에 읽고, 다 쓴 원고는 `lint_document`(`pack_path`·`writing`)로 견본과 견준다 |
| `lint_document` | 공문서 검수 — 표기법 + 문체·윤문·구성·수치 대조·예산(산출근거 검산·표 합계·외화·증감 기준) 옵트인. 지적마다 줄·글자 위치 |
| `place_seal` | 도장/서명 이미지를 앵커 문구 위에 부유 배치 |
| `add_memo` | 앵커 문구에 메모(한글 메모 넣기) 달기 — 본문 글·서식은 그대로. 문서의 메모는 `parse_document` 의 `memos` 로 읽는다 |
| `render_document` | HWPX·HWP 를 조판 그대로 PNG/JPEG(응답 이미지)·SVG/HTML/PDF(파일)로 — 생성·수정 결과를 AI 가 눈으로 검증. `pages` 없는 HWPX PNG 는 한 장에 쌓고, 쌓으면 글자를 볼 수 없게 줄어드는 길이(A4 8쪽쯤부터)면 HWP 처럼 쪽마다 한 장(응답은 앞 8쪽) |
| `redact_document` | 개인정보 탐지 + 서식 보존 마스킹 (HWPX/HWP 는 머리말·각주·미리보기·문서 정보까지 + 잔존 재검사, 그 외는 마스킹된 Markdown). `keep` 에 남길 글 목록 |
| `crop_regions` | 렌더 영역(표·이미지·문단·도형)을 쪽 이미지에서 실배율로 잘라 저장 + regions.json |
| `extract_tables` | 표 분류(데이터표/조직도류/불확실) + 쪽·bbox + 정책별 crop — 조직도는 이미지로, 데이터표는 구조로. 200,000자를 넘으면 표 경계에서 끊고 `next_offset` 을 준다(`table_offset` 으로 이어 받기) |

파싱·렌더·변환·생성·검수 도구는 동시에 2개까지 돌고(넘는 호출은 차례를 기다림) 한 호출은 10분까지입니다. 클라이언트가 호출을 취소하거나 시간 상한을 넘으면 오류로 답하고 파싱은 다음 쪽 사이에서 멈추며, 멈춘 호출은 파일을 쓰지 않습니다. 결과를 쓰는 도구는 쓸 파일(쪽 파일·조각·regions.json·tables.json 포함)이 입력 문서·견본·그림·값 파일과 같은 파일(하드 링크 포함)이면 아무것도 쓰지 않고 거절합니다.

---

## 📚 API

### 파싱

| 함수 | 설명 |
|------|------|
| `parse(buffer, options?)` | 포맷 자동 감지 → Markdown + `IRBlock[]` (파일 경로 문자열도 받음) |
| `parseHwpx` · `parseHwp` · `parseHwp3` · `parseHwpml` | HWPX · HWP 5.x · HWP 3.x(1996~2002) · HWPML 전용 — 모두 `(buffer, options?)` |
| `parsePdf` · `parseDocx` · `parsePptx` · `parsePpt` · `parseXlsx` · `parseXls` · `parseOdt` | PDF · DOCX · PPTX · PPT(PowerPoint 97~2003) · XLSX · XLS(Excel 97~2003, BIFF8) · ODT 전용 |
| `parseImage(buffer, options?)` | 이미지(PNG/JPG/WebP·TIFF·GIF·BMP·AVIF·HEIC·PCX) 전용 — 내장 OCR 상시 적용 |
| `detectFormat(buffer)` | 동기 매직 바이트 감지 — 하위 호환을 위해 ZIP 은 `hwpx`, OLE2 는 `hwp` 반환 |
| `await detectZipFormat(buffer)` | ZIP 내부 구조로 `hwpx`·`xlsx`·`docx`·`pptx`·`odt`·`unknown` 구분 |
| `detectOle2Format(buffer)` | OLE2 내부 스트림으로 `hwp`·`xls`·`unknown` 구분 |

ZIP 종류를 가르려면 `detectFormat()` 이 `hwpx` 일 때 `await detectZipFormat(buffer)` 를 쓰세요.

<a id="형식별-함수"></a>**형식별 함수**(`parseHwpx`·`parsePdf` 등)는 파서 옵션만 적용합니다. `parse()` 가 결과에 거는 후처리 옵션, 곧 `images: false` 의 이미지 바이트 떼기, `classifyTables`, `rowPages`, `plain`, `joinSpacedLabels`, `htmlTables`, `htmlCellLinks`, 쪽별 마크다운 `pages` 결과, `signal` 은 보지 않습니다. 같은 결과가 필요하면 `parse()` 를 쓰세요(쪽별 마크다운은 `blocksToPages(result.blocks)` 로도 얻습니다). 함께 쓸 수 없는 옵션(`htmlTables: true` 와 `tableFormat`), 모르는 `tableFormat` 값, 틀린 OCR 옵션 값은 `parse()` 와 같은 규칙으로 거절합니다(`success: false`).

### 비교 · 양식 · 편집

| 함수 | 설명 |
|------|------|
| `compare(bufferA, bufferB, options?)` | IR 레벨 문서 비교 |
| `extractFormFields(blocks)` / `extractFormSchema(blocks)` | 양식 필드 인식 / + 타입·필수·빈값 추론 |
| `fillForm(input, values, outputFormat?)` | 양식 채우기 — `"markdown"`(기본)·`"hwpx"`·`"hwpx-preserve"`, 반환 `{ output, format, fill }` |
| `fillFormFields(blocks, values)` | IRBlock[] 기반 필드 값 교체 |
| `fillHwpx(buffer, values)` | HWPX XML 직접 조작 (원본 서식 보존) |
| `extractClickHereFields(buffer)` | HWPX 누름틀(CLICK_HERE) 필드 조사 — 이름·안내문 |
| `extractVars(buffer)` | HWPX 에 적힌 `{{변수}}` 의 이름과 종류(`value`·`section`) |
| `resolveBuiltinTemplate(name)` / `readBuiltinTemplate(t)` | 내장 표준 기안문 서식 조회·로드 (`gian`·`gian-simple`) |
| `patchHwpx(original, editedMarkdown, options?)` | 편집 Markdown → 원본 HWPX 서식 보존 패치. 원본은 Uint8Array(Buffer)·ArrayBuffer, 틀린 입력은 `success: false` 로 거절 |
| `patchHwp(original, editedMarkdown, options?)` | 편집 Markdown → 원본 HWP 5.x 바이너리 서식 보존 패치 |
| `openHwpxDocument(bytes, options?)` | 에디터용 블록 단위 증분 패치 세션 `HwpxSession` |
| `patchHwpxBlocks(bytes, edits, options?)` | 세션 없이 블록 편집 1회 패치 |
| `placeSealHwpx(buffer, seals)` | 도장/서명 이미지를 앵커 문구 위에 부유 배치 |
| `addMemoHwpx(buffer, memos)` | 앵커 문구에 메모 달기 — `{ anchor, text, author?, occurrence? }` |
| `lockHwpx(buffer, password)` · `unlockHwpx(buffer, password)` | 열기 암호를 건 사본 · 푼 사본(`Uint8Array`). 암호는 영문·숫자·기호 5~44자 |
| `validateHwpx(buffer)` | HWPX 구조 검증 — ZIP·mimetype·필수 파트·XML 웰폼드 |

### 생성 · 렌더

| 함수 | 설명 |
|------|------|
| `markdownToHwpx(markdown, options?)` | Markdown → HWPX (테마·서식 프로필·쪽 옵션·공문서 프리셋) |
| `hwpxToProfile(buffer)` | 참조 HWPX → 표 서식 프로필 JSON (`markdownToHwpx(md, { profile })` 로 재현) |
| `buildAgencyPack(name, samples, into?)` · `loadAgencyPack(buf)` · `packTemplate(pack, kind?)` | 기관팩 만들기·읽기·종류별 견본 — `markdownToHwpx(md, { template: packTemplate(pack) })` ([기관팩](agency-pack.md)) |
| `markdownToPdf(markdown, options?)` / `blocksToPdf(blocks, options?)` | Markdown·IRBlock[] → PDF (`puppeteer-core` 별도 설치). 문단 안 줄바꿈은 `blocksToPdf` 가 줄을 나눠 그리고 `markdownToPdf` 는 빈칸으로 잇는다(`parse()` 의 `markdown` 을 넘길 때는 `breaks: true`). 그림은 `images: result.images`(또는 그림 주소를 키로 한 바이트)로 넘긴다. HWP·HWPX 블록은 그림을 들고 있어 `blocksToPdf` 가 그대로 싣는다. 블록 수식 `$$…$$` 는 늘 그리고, 글 안의 `$…$` 는 `inlineMath`(`blocksToPdf` 는 기본 켬, `markdownToPdf`·`renderHtml` 은 기본 끔)를 따른다. `breaks` 를 켜면 네 칸 넘게 들여쓴 줄도 코드가 아니라 문단으로 읽는다 |
| `renderHtml(blocks, options?)` | IRBlock[] → 인쇄용 HTML (puppeteer 불필요, 원문 HTML 은 허용 태그만 통과 + CSP) |
| `renderHwpxToSvg(buffer, options?)` | HWPX → 레이아웃 보존 SVG — 다페이지·형광펜·도형, 캐시 없으면 `reflow` |
| `renderDocument(입력, { format, pages?, … })` | HWPX·HWP(5.x) → 쪽별 svg/png/jpeg·문서 html/pdf 자산 + `RenderScene`(쪽 로컬 pt bbox·결정적 region id) |
| `rasterizePageSvg(쪽 SVG, 폭pt, 높이pt, { format?, maxWidthPx?, … })` | 쪽 SVG 한 장(문자열) → png/jpeg. 쪽 SVG 를 sharp(librsvg)에 바로 넘기면 글자 자리가 어긋남(`x` 목록·`textLength` 를 읽지 않음) |
| `extractRenderedRegions(입력, { types?, pages?, … })` | 표·이미지·문단·도형 영역을 쪽 이미지에서 실배율 crop |
| `extractTables(입력, { policy?, … })` | 표 분류(의미표/조직도류/불확실) + 렌더 영역 조인 + 정책별 crop |

### 텍스트 · 변환 도구

| 함수 | 설명 |
|------|------|
| `lintGongmunText(text, { document?, parsed? })` | 공문서 표기법 27룰 + AI 슬롭 2룰 (`document: true` 면 붙임·"끝." 문서 단위 검사 포함, `parsed: true` 는 문서를 파싱한 글 — 원고 전용 규칙 제외) |
| `redactMarkdown(text, options?)` / `redactText(...)` | 개인정보 탐지 + 마스킹: 텍스트 단위 (파일 단위는 CLI `redact`·MCP `redact_document`). `modelSpans` 에 학습 모델 스팬을 주면 인명·주소에 섞는다. `keep` 에 남길 글을 주면 가리지 않고 `kept` 에 그 수 |
| `redactKeepMatcher(keep)` | 가리기의 남길 글 비교 함수 `(걸린 글, 그 글이 든 글, 자리) => 남길지`. 두 글자 넘는 남길 글이 없으면 `undefined` |
| `findPhotoLocations(buffer)` | 촬영 위치(위도·경도)가 남은 사진의 문서 안 이름 목록. HWPX·HWP 5.x·DOCX·PPTX·XLSX·ODT 의 JPEG·PNG. 좌표는 돌려주지 않음 |
| `loadPiiModel({ variant? })` | 인명·주소 학습 모델(schift-ko-pii-ax-v1, int8·q4) — `await m.detect(text)` 의 스팬을 같은 `text` 의 `redactMarkdown(text, { rules, modelSpans })` 로 |
| `blocksToChunks(blocks, options?)` | RAG 구조 청크 — 헤딩·개조식 위계 breadcrumb + 표 독립 청크 |
| `blocksToMarkdown(blocks)` | IRBlock[] → Markdown |
| `blocksToPages(blocks)` | IRBlock[] → `[{ pageNumber, markdown }]` |

### 타입

```typescript
import type {
  ParseResult, ParseSuccess, ParseFailure, FileType,
  IRBlock, IRBlockType, IRTable, IRCell, CellContext, RowPageRange,
  DocumentMetadata, ParseOptions, ErrorCode, OutlineItem, InvisibleText,
  DiffResult, BlockDiff, CellDiff, DiffChangeType,
  FormField, FormResult, FormFieldType, FormFieldSchema, FormSchemaResult,
  FillResult, HwpxFillResult, FillOutputFormat, FillFormOutput,
  ClickHereField, BuiltinTemplate,
  PatchOptions, PatchResult, PatchSkip,
  HwpxTheme, MarkdownToHwpxOptions, PageOptions,
  PrintPreset, PrintOptions, PageMargin,
  RenderSvgOptions, RenderSvgResult,
  SealOp, SealPlacement, PlaceSealResult,
  ValidateResult, ValidateIssue,
  RedactRule, RedactOptions, RedactHit, RedactTextResult,
  DocChunk, ChunkOptions, GongmunLintFinding,
  OcrProvider, WatchOptions,
} from "kordoc"
```

---

## 📂 지원 포맷

| 포맷 | 엔진 | 특징 |
|------|------|------|
| **HWPX** (한컴 2020+) | ZIP + XML DOM | 매니페스트, 중첩 표, 병합 셀, 손상 ZIP 복구, 조판 캐시 기반 실제 쪽 경계, 열기 암호, 양식 선택 상자·라디오 단추 |
| **HWP 5.x** (한컴 레거시) | OLE2 + CFB | 배포용 복호화, 열기 암호, 손상 CFB 복구, 각주·하이퍼링크, 21종 제어문자, 이미지 추출, 실제 쪽 경계 |
| **HWP 3.x** (1996~2002) | 단일 binary | 상용조합형 → 유니코드, 한자·기호 5,893자 lookup, 중첩 문단, 아래아(옛한글), 열기 암호 |
| **HWPML 2.x** (XML HWP) | XML DOM | HeadingType 기반 헤딩, 병합 셀, DoS 방어 |
| **PDF** | hayro (wasm) | 선·클립·무괘선 표, XY-Cut 읽기 순서, 2단 지면, 헤딩, 각주·미주, 수식 글꼴 복원, OCR, 밑줄·링크, 이미지 추출, 텍스트 품질 신호 |
| **XLSX** (Excel) | ZIP + XML DOM | 공유 문자열, 병합 셀, 다중 시트, 수식 표시, 칸 하이퍼링크와 주소를 문자열로 적은 `HYPERLINK` 수식(→ `[글](주소)`), 날짜 셀 ISO 변환, 대형 시트 스트리밍, `xlsxImages` 면 시트 그림(그리기 파트의 그림 → 시트 표 뒤 도형 글과 놓인 차례대로 그림 블록·`images`, 같은 그림 파트는 한 번만 풀고 같은 이름, 확장자 없는 파트는 바이트로 가림, 스크립트 든 SVG 는 .bin, `imageAlt` 면 그림 설명 xdr:cNvPr descr) |
| **XLS** (Excel 97~2003) | OLE2 + BIFF8 | Workbook 스트림, SST 공유 문자열, 셀·시트 추출, 칸 하이퍼링크와 주소를 문자열로 적은 `HYPERLINK` 수식(바깥 주소 → XLSX 와 같은 `[글](주소)`), `xlsxImages` 면 시트 그림(MsoDrawingGroup 그림 저장소 + 시트 MsoDrawing 의 그림 도형 → 시트 표·글상자 글 뒤 그리는 차례대로 그림 블록·`images`, PNG·JPEG·EMF·WMF·PICT·TIFF, DIB 는 BMP 로; 풀기·바이트 상한은 PPT 그림과 같음, `imageAlt` 면 도형 속성표의 설명), 문서 정보(제목·지은이·키워드·날짜) |
| **DOCX** (Word) | ZIP + XML DOM | 스타일 헤딩, 번호 매기기(실제 번호 라벨), 각주·미주, 하이퍼링크(각주·미주 안 포함), 옛 양식 필드(체크 상자 → ☒·☐, 목록 상자 → 고른 항목), 이미지 추출 |
| **ODT** (OpenDocument Text) | ZIP + XML DOM | 문단, 제목(styles.xml 의 text:outline-style 이 번호를 정하면 번호째 "1.1 목적"), 중첩 목록(체크 상자 글머리표는 `☐`·`☑`·`☒` 를 남김), 링크, 위·아래첨자, 병합·반복 표, 메타데이터. 머리글·바닥글(styles.xml 쪽 양식의 style:header·style:footer, 첫 쪽·왼쪽 판 포함)은 DOCX 처럼 본문 앞·뒤에 한 번(쓰는 쪽 양식만, 숨긴 판·쪽 번호 필드·그림은 뺌). 글상자와 사용자 정의 도형의 글은 본문 앵커 순서로 읽고 각주와 미주 본문도 추출. 그림 프레임은 첫 대체 표현의 패키지 안 그림(또는 office:binary-data 로 품은 그림)을 그 자리 그림으로(`images`, PNG·JPEG·GIF·BMP·WMF·EMF·TIFF·SVG·WebP, 확장자 없는 파트는 manifest 형식·바이트로 가림, 스크립트 든 SVG 는 .bin, 패키지 밖·바깥 주소 그림은 읽지 않음, 각주·메모 안 그림은 내지 않음, `imageAlt` 면 프레임의 svg:desc·svg:title), 차트 개체는 `charts` 면 표로, 수식 개체(MathML)는 LaTeX 로(문단 안 인라인 `$…$`, `display="block"` 이고 문단에 다른 글이 없으면 `$$…$$`). 양식 컨트롤은 놓인 자리의 글로(선택 상자 `☐`·`☑`, 라디오 단추 `○`·`●` 와 이름표, 입력 칸·목록 상자의 고른 값). 쪽 범위·암호 문서는 지원 범위 밖 |
| **PPTX** (PowerPoint) | ZIP + XML DOM | 발표 순서(sldIdLst), 슬라이드 = 쪽, 도형은 저장 순서(`pptxOrder: "position"` 이면 화면 위치 순서: 위→아래·왼→오른쪽, 제목 먼저), 구역(섹션) 이름·제목 개체 틀 헤딩, 본문 글머리 목록(2단, 글머리·번호는 도형·레이아웃·마스터 양식에서 물려받음), 병합 표, 발표자 노트(인용), 수식(OMML → LaTeX, 인라인 `$…$`·단락 `$$…$$`), 이미지 추출(개체(OLE)는 미리보기 그림, 엑셀 개체는 `charts` 를 켜면 시트 표), 숨긴 슬라이드 제외. 차트·SmartArt 글은 경고만 |
| **PPT** (PowerPoint 97~2003) | OLE2 + 레코드 ([MS-PPT]) | 편집 기록·persist 표로 살아 있는 레코드만, 슬라이드 = 쪽, 도형은 그리는 순서(`pptxOrder: "position"` 이면 PPTX 와 같은 화면 위치 순서), 제목 개체 틀 헤딩, 글머리 문단은 목록(문단 수준 → 2단 목록, 문단이 정하지 않은 글머리는 글 종류별 주 마스터·문서 기본 양식에서 물려받음), 자동 번호 문단은 번호 목록(PP9 확장의 체계·시작 번호 → `a)`·`(1)`·`①`·`A.` 같은 표지), 그 밖 글상자 문단, 워드아트 글(문단), 위·아래첨자, 엑셀 개체(OLE, `charts` 면 미리보기 그림 대신 시트 표), 글 링크(누르면 바깥 주소를 여는 글 범위 → PPTX 와 같은 `[글](주소)`, 슬라이드로 건너뛰기는 글 그대로), 표(tableProperties 의 fIsTable 이 선 그룹 도형 → 칸 사각형 모서리로 짠 격자, 덮는 칸은 병합, 칸 테두리 선은 버림), 그림 도형은 그리는 차례대로 그림(`images`, Pictures 스트림의 PNG·JPEG·EMF·WMF·PICT·TIFF, DIB 는 BMP 로; QR·빈 그림·형식 바꾸기는 PPTX 와 같음, `imageAlt` 면 도형 속성표의 설명), 발표자 노트(인용), 슬라이드 메모(`memos`, PPTX 옛 메모처럼 붙은 글은 슬라이드 제목), 숨긴 슬라이드 건너뜀, 쪽 번호·날짜·바닥글 개체 틀 버림(글 속 쪽 번호 자리는 슬라이드 번호로), 문서 요약 정보(제목·지은이·날짜). 마스터의 번호 양식·암호 문서는 아직 범위 밖 |
| **이미지** (PNG/JPG/WebP·TIFF·GIF·BMP·AVIF·HEIC·PCX) | sharp + 내장 OCR (BMP·PCX 는 내장 디코더, HEIC 는 `npm install libheif-js`) | 스크린샷·스캔·팩스·휴대폰 사진 직접 입력, 멀티페이지 TIFF·DCX 는 페이지마다, 래스터 괘선으로 표 복원. JPEG 2000·PSD 등은 형식 이름을 담아 거절 |

---

## 🔒 보안

- ZIP·압축 폭탄, XXE, 경로 순회, SSRF 를 막습니다 — 자세한 내용은 [SECURITY.md](../SECURITY.md).
- **보이지 않게 적힌 글 알림**: 흰 바탕의 흰 글자(색 채널마다 248 이상)와 3pt 미만 글자를 본문에 그대로 두고(마크다운 불변) 사실만 알립니다. 그 글이 든 블록에 `invisibleText: [{ text, chars, reason }]` 를 싣고(`text` 앞 80자, `chars` 빈칸 뺀 글자 수, `reason` 은 `"color"`·`"size"`·`"mode"`·`"hidden"`, 표 칸 안의 글이면 그 표 블록, 문서당 200곳까지), 네 글자 이상인 곳마다 `warnings` 에 `INVISIBLE_TEXT` 를 하나씩 냅니다(20곳까지, 메시지에 `1/3곳`·까닭·글자 수·앞 40자. 더 짧은 곳은 합쳐 20자 이상일 때 한 줄). 사이에 보이는 글이 없으면 한 곳으로 셉니다. 대상은 HWPX·HWP 5.x·DOCX(본문·머리글·바닥글·각주, 실행에 직접 건 색·크기)와 PDF, 엑셀(XLSX·XLS)입니다. 엑셀은 숨긴 시트·행·열의 글(`"hidden"`), 칠하지 않은 칸의 흰 글자, 3pt 미만 글자, 값을 그리지 않는 표시 형식(`;;;`)의 칸(`"mode"`)을 봅니다. 이어진 칸은 한 곳으로 묶고 시트 주소를 `cells` 에 싣습니다(칸 `"B3:D9"`, 숨긴 행 `"5:20"`, 숨긴 열 `"C:D"`, 숨긴 시트는 없음. `page` 는 시트 순번). 조건부 서식·표 서식이 칠하는 칸과 배경 그림이 있는 시트의 흰 글자는 알리지 않고, 조건부 서식이 글자를 흰색으로 바꾸는지는 계산하지 않습니다. PDF 는 3pt 미만 글자, 그리지 않는 글자(글 렌더 모드 3, 다 비치는 글자. `"mode"`), 흰 글자를 봅니다. PDF 에는 칸·문단의 바탕이 따로 없어, 흰 글자 줄을 고르게 나눈 아홉 자리 가운데 넷 이상이 흰색이 아닌 칠(채움·그림·무늬·굵은 선) 위에 있으면 보이는 글로 봅니다. 그림자·윤곽선 제목의 흰 겹, 쪽 밖에 그린 글, 확인란·라디오 단추의 흰 조각은 뺍니다. 스캔 쪽 그림 위에 얹은 OCR 글 층은 숨긴 글이 아니라서 알리지 않습니다. 문단·칸·표·글상자·쪽 배경 가운데 글에 가장 가까운 칠이 흰색이 아니면 보이는 글로 보고 알리지 않습니다. 문서를 AI 에게 읽히는 앱이 사람 눈에 안 보이는 지시문을 가려낼 때 씁니다. kordoc 은 판단하지 않으므로 로고 옆에 흰 글자로 적은 기관 이름처럼 해롭지 않은 글도 알립니다. 묶이지 않고 글 뒤에 놓인 그림·도형, 바탕쪽, HWPX·HWP 형광펜 위의 흰 글자도 알리고(자리를 조판해야 알 수 있습니다), 스타일로 물려받은 DOCX 글자 색은 보지 않습니다. 숨은 설명·DOCX 숨긴 글(`w:vanish`)·PPTX 숨긴 슬라이드는 종전대로 출력에서 빠지고 `HIDDEN_TEXT_FILTERED` 로 알립니다.
- **폐쇄망**: `KORDOC_OFFLINE=1` 은 모든 외부 통신을 막고, `KORDOC_ROOT=<디렉토리>` 는 MCP 파일 접근을 그 안으로 제한합니다. 오프라인 설치 번들·모델 옮기기는 [docs/offline-deployment.md](offline-deployment.md).

---

## 라이선스

[MIT](../LICENSE). 이 프로젝트는 아래 오픈소스를 포함합니다:

- **rhwp** (MIT, edwardkim) — HWP5 배포용 복호화·lenient CFB 파싱 알고리즘, `templates/` 의 기안문 서식
- **claw-hwp** (MIT, DoHyun468) — OOXML chartSpace 조립, 도장 부유 배치 메트릭, secure-fill 포맷엔진, validate 검사셋
- **OpenDataLoader PDF** (Apache 2.0, Hancom Inc.) — PDF 표 감지 알고리즘
- **hml-equation-parser** (Apache 2.0, Open Bapul) — HML 수식 파싱
- **PaddleOCR** (Apache 2.0, PaddlePaddle) — 텍스트 OCR 엔진 파생 (PP-OCRv5 korean)
- **Pix2Text** (MIT, breezedeus) — 수식 OCR(MFD/MFR) 알고리즘 포팅. 모델은 런타임 다운로드이며 재배포하지 않습니다 — MFD 가중치의 기반인 Ultralytics YOLOv8 은 AGPL-3.0 이므로 수식 OCR 에 의존하는 상용·비공개 제품은 해당 조건을 별도 확인하세요
- **cfb** (Apache 2.0, SheetJS) — HWP5 OLE2 컨테이너 파싱
- **hayro** (Apache 2.0 OR MIT, The Hayro Authors) — PDF 해석 엔진 (wasm 으로 배포, 크레이트 고지는 `THIRD_PARTY/hayro-pdf.txt`)
- **PDF.js** (Apache 2.0, Mozilla) — 글 조각 규칙·연산자 번호·PDF 글 디코딩을 옮겨 씀
- **JSZip** (MIT, Stuart Knightley 외) — ZIP 기반 포맷 파싱

전체 고지는 [NOTICE](../NOTICE), 라이선스 전문은 `THIRD_PARTY/` — 둘 다 npm 배포 패키지에 포함됩니다.
