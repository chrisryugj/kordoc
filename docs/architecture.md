# kordoc 아키텍처

파싱 파이프라인·모듈 구조·설계 결정·구현 주의의 상세. 작업 규칙과 요약은 [AGENTS.md](../AGENTS.md).

## 파싱 파이프라인

모든 포맷은 **IRBlock[]** (Intermediate Representation)으로 변환 후 마크다운 생성:

```
Buffer → detectFormat() [매직바이트] → 포맷별 파서 → IRBlock[] → blocksToMarkdown() → Markdown
```

## 핵심 모듈 구조

| 모듈 | 역할 |
|------|------|
| `src/index.ts` | 라이브러리 공개 API |
| `src/parse.ts` | 포맷 판별, 파서 분기, Markdown 후처리. 후처리 옵션(images: false·classifyTables·rowPages·plain·htmlTables·htmlCellLinks·쪽별 pages·signal)은 `parse()` 전용이고 형식별 함수는 파서 옵션만 쓴다. 충돌·틀린 옵션은 둘 다 `rejectedOptions` 로 거절. `signal` 은 파서가 쪽·구역·시트마다 부르는 진행률 콜백 자리(`abortable`)와 파서 앞뒤에서 본다 |
| `src/types.ts` | IR 타입 (`IRBlock`, `IRTable`, `IRCell`, `ParseResult`), 공통 상수 |
| `src/utils.ts` | 공용 유틸 (`toArrayBuffer`, `sanitizeError`, `precheckZipSize`, `sanitizeHref`, `classifyError`, `stripDtd`, `safeMin/Max`, `unescapeHtml`, `routeConsoleToStderr`, `stopFinder`·`charStop`: 앞에서 뒤로 부르는 "다음 멈춤 자리" 찾기, 앞 답을 이어 써 한 번만 훑는다) |
| `src/detect.ts` | 매직바이트 기반 포맷 감지, `detectZipFormat()`으로 HWPX/XLSX/DOCX/PPTX/ODT 구분. PDF 는 0번 자리 "%PDF" 또는 첫 1024바이트 안 "%PDF-"(`pdfHeaderOffset`, parsePdf 가 그 자리부터 읽는다, HWPML·그림 판별 뒤). `inspectOle2Format` 은 OLE2 를 hwp·xls·ppt 로 갈라 parse 가 그 파서로 보내고, 그 스트림들이 없으면 doc·other-ole2 로 갈라 UNSUPPORTED_FORMAT 으로 돌려보내며, CLI 진행 줄·MCP `detect_format` 은 `UNSUPPORTED_OLE2_LABEL`("지원하지 않는 형식(워드 .doc)" 등)로 보인다(공개 `detectOle2Format` 은 unknown). HWP3 는 서명 30바이트(뒤 7바이트는 표준 값 또는 NUL) |
| `src/hwpx/parser.ts` | HWPX 파싱 엔트리 (구현은 8모듈로 분리 — 재수출 허브) |
| `src/hwpx/section-walker.ts` | 섹션 XML 워커: 문단·표·도형을 차례로 걷는 함수들(서로 부름) |
| `src/hwpx/paragraph-info.ts` | 문단 하나의 글 읽기 `readParagraphInfo`(run·탭·하이퍼링크·누름틀·메모·각주·머리말·수식·변경 추적). 각주와 머리말 안은 섹션 워커의 함수를 인자로 받아 읽는다 |
| `src/hwpx/styles.ts` | head.xml 스타일/번호매기기 파싱 + 스타일 기반 헤딩 감지 |
| `src/hwpx/para-heading.ts` | 항목부호 자동번호 포맷 해석. 번호 세기는 `hwp5/numbering.ts` `numberCounts`(처음 쓰는 정의는 앞 정의의 위 수준을 이어받는다, 렌더 `para-number.ts` 도 같이 쓴다) |
| `src/hwpx/table-build.ts` | TableState → IRTable 구성 |
| `src/hwpx/images.ts` | 이미지 ref → ZIP 바이너리 해제 (dedupe·ZIP bomb 가드) |
| `src/hwpx/metadata.ts` | 메타데이터: Dublin Core + `Contents/content.hpf`(제목·지은이·설명·키워드·날짜, HWP5 요약 정보와 같은 필드) |
| `src/hwpx/notes.ts` | 각주·미주 번호 표기: 본문 참조 부호("1)"·"문1）")와 주석 머리 번호를 hp:t 밖 개체 속성·autoNum 에서 재구성 (HWP5 `applyNoteEffect` 와 같은 표기) |
| `src/hwpx/run-spans.ts` | 왕복 채널 run-span 판독(인라인 강조·인용 paraPr·gongmun 들여쓰기 depth 역산), section-walker 에서 분리 |
| `src/hwpx/zip-sections.ts` | 손상 ZIP 복구 + Manifest 섹션 경로 해석 |
| `src/hwpx/parser-shared.ts` | 공유 상수(ZIP 한도)·타입(WalkCtx)·XML 유틸 |
| `src/hwpx/kordoc-frames.ts` | kordoc 이 만든 제목 틀·요약 상자·목차(`__kordoc_…` 칸 이름)를 제목과 인용문으로 읽을지 정하는 판정. 칸 이름은 만든 쪽이 적는 글이라, 글이 하나도 빠지지 않을 때만 그렇게 읽는다. 파서와 편집이 같이 쓴다 |
| `src/hwpx/generator.ts` | Markdown → HWPX 역변환 엔트리 (구현은 7모듈로 분리 — 재수출 허브) |
| `src/hwpx/gen-section.ts` | secPr + 본문 section0.xml 조립 |
| `src/hwpx/gen-header.ts` | container/manifest/head.xml 생성 |
| `src/hwpx/gen-table.ts` | GFM/HTML(병합) 표 XML 생성 — 내용 비례 열폭(짧은 열 실폭 고정) + 열 역할 `colRoles`(공문서 모드: 비고·근거·마지막 보조 열 25% 상한, 내용류 열 가중 ×2·LEFT) + 실측 정부 표 문법(헤더 음영·bold·하변 이중선, 외곽 0.4mm 위계, 라벨열, 셀 CENTER 130%/LEFT, 축폭+우측 배치) |
| `src/hwpx/gen-table-bf.ts` | 표 셀 위치별 borderFill 동적 레지스트리 — 외곽 0.4/내부 0.12/헤더 DOUBLE_SLIM 조합 dedupe 발급, header.xml에 일괄 방출 |
| `src/hwpx/gen-gongmun.ts` | **v5 공문서 엔진**(2026-09-06) — 기안문·보고서·계획서·통지·회의록·업무보고(ministry) 전담. outline → scheme → 문단 XML, 두문표·결문표·제목표·요약박스 골격, □·제목 한 줄 강제, 표 셀 12→10pt 자동 축소. 항목은 부호 run + 탭(`gen-marker.ts`)·어절 줄바꿈·외톨이줄 보호, 텍스트는 `gongmun-typo.ts` 로 다듬은 뒤 조판. 개조식·보도자료·범용은 gen-section 유지 (docs/gongmunseo-engine-spec.md (i)장) |
| `src/hwpx/outline.ts` | 마크다운 블록 → 의미 아웃라인 — #/##/###·리스트 깊이·명시 부호(□ㅇ-※1.가.)를 하나의 depth로 정규화 (입력 형태 무관 동일 결과) |
| `src/hwpx/gongmun-scheme.ts` | 위계 스킴 SSOT — 서울 실결재 629건 실측(reference 2.8): 법정형 굴림 12/2타 계단, 개조식형 □ HY견고딕 17b·ㅇ 한컴돋움 15b 1타·- 휴먼명조 14 3타·※ 한컴돋움 14, 표 한컴돋움 12 #DFE6F7 |
| `src/hwpx/style-registry.ts` | charPr/paraPr/글꼴 동적 발급(dedupe) — 손계산 id 파티션 제거. 정적 블록(charPr 0~16·paraPr 0~7·글꼴 3종) 뒤에 이어붙임 |
| `src/hwpx/fit-line.ts` | 한 줄 강제 — 장평→자간→pt 축소 (실측 96/95·-4/-5 관행), 넘치면 warning. `fitParagraph`: 어절 조판을 재현해 짧은 꼬리 줄은 압축 15% 이내로 올리고, 그 밖엔 무압축·자간/장평 사다리 중 비용(벌어진 줄 + 고아 줄 + 압축량)이 가장 낮은 조합. 판단은 여유 2%. `fitCharBreaks`: 한 줄보다 긴 어절이 있는 문단을 글자 단위로, 줄 끝은 공백·목록 구분자 뒤에만 (engine-spec (k)장) |
| `src/hwpx/font-metrics.ts` | 생성·렌더용 실글꼴 폭표: 한컴오피스 번들 TTF(한컴돋움·HY견고딕·휴먼명조·HY헤드라인M·굴림체·굴림·맑은 고딕·함초롬돋움) ASCII + 기호 예외, 나머지 cjk 균일. 한글 2024 PDF 154줄 줄바꿈 재현으로 검증. `faceClassForGen`/`faceClassOf` 가 `font:이름` 으로 쓴다 |
| `src/hwpx/gen-marker.ts` | 항목부호 + 탭 원자: `markerLayout`(내어쓰기 = 부호 실폭 + 1타)·`markerRunXml`. paraPr `autoTab`(tabPr 1 = 내어쓰기용 자동 탭)과 짝, 첫 줄 내용이 둘째 줄과 같은 x |
| `src/hwpx/gongmun-typo.ts` | 공문서 문자 다듬기: 날짜·시각 범위·금액 "원" 앞 공백 → U+00A0(`escapeTextXml` 이 `<hp:nbSpace/>` 로 방출), 곧은따옴표 → ‘’“”. v5 아웃라인·개조식·보도자료 블록에 적용 |
| `src/hwpx/gen-frame-seoul.ts` | 서울 실결재 골격표 — 두문표(6행, 기관명 굴림 20b 자간띄움), 결문표(48열 격자 위 colSpan — 행마다 임의 폭 주면 한컴이 뒤틀림), 보고서 제목표·요약박스·결재선·표지. 열폭은 실측 비율 스케일 + 내용 폭 |
| `src/hwpx/gen-frame-seoul-front.ts` | 서울 방침서 앞장 — 사전 검토항목 점검표(16건 공통 고정 서식 19×5, 문항 글·자간·장평 원본 그대로, 제목 배너는 그라데이션 칸)·목차(쪽 칸은 비움). 간이기안 표지는 `gen-frame-seoul.ts` `buildReportCover`(방침서 글꼴은 `BANGCHIM_FRAME.cover`) |
| `src/hwpx/gen-frame-ministry.ts` | **중앙부처 업무보고 골격**(v4.14.0, preset `ministry`/업무보고) — 재경부 2차 업무보고 PDF 전수 실측: 표지(대외주의 박스·파란 바 2줄·HY헤드라인M 32)·목차 박스·장 띠(그라데이션 2색+파랑 이중선, 장마다 새 쪽)·절 숫자칸(#3057B9)·소제목 박스(#203A7B)·① 항목 띠(#E8F7FC/#00ACFF)·연노랑 요약박스(#FFF7CC)·별첨 띠(#0066FF). `ministryRuns` 가 선두 (키워드)·[키워드]를 파랑 bold 런으로. 스킴은 `ministryScheme`(함초롬바탕 15 전 단계 동일·145%·각주 맑은 고딕 12), 아웃라인은 `headingFrames`·`quoteBox`·`keepMarkers` 옵션 (docs/gongmunseo-engine-spec.md (j)장) |
| `src/hwpx/gen-gongmun-extra.ts` | 공문서 부속 요소 — 결재란(2×N 서명 표)·"끝." 표시·1페이지형 제목박스(색상바+gradient) |
| `src/hwpx/font-catalog.ts` | 폰트 카탈로그 — fonts 오버라이드 오타·미설치 경고(`unknownFontWarnings`), 생성은 진행 |
| `src/hwpx/gen-gongmun-fit.ts` | 공문 자동장평 계획 + 리스트 항목부호 선계산 |
| `src/hwpx/list-levels.ts` | 마크다운 목록 항목의 단계 `ListLevels`(`outline.ts`·`gen-gongmun-fit.ts` 공용): 더 들여 쓴 항목은 앞 항목 아래, 들여 쓰지 않은 원고는 부호와 번호 차례로 가른다. 사이에 문단이 끼어도 이어지는 번호("1." 다음 "2.")는 같은 단계다 |
| `src/hwpx/md-runs.ts` | 마크다운 블록/인라인 파싱 + run/문단 XML |
| `src/shared/md-html-tags.ts` | 원고에 섞인 HTML 태그를 마크다운으로 `foldHtmlTags`(HWPX·HTML·PDF 공용): 짝이 맞는 태그만. 정렬은 줄마다 `<center>글</center>`·`<right>글</right>`, 제목은 `# <center>제목</center>` 한 꼴로 낸다 |
| `src/shared/md-footnotes.ts` | 마크다운 각주 정의 모으기 `extractFootnoteDefs`(들여 쓴 다음 줄까지 한 각주, 같은 이름은 처음 것)와 파서가 낸 "(주: 1) …)" 읽기 |
| `src/hwpx/gen-ids.ts` | 생성용 NS/charPr/paraPr id 상수·테마·XML 원자 |
| `src/hwpx/gen-profile.ts` | 서식 프로필(#41) — 타입·표별 id 리맵(전역 재할당)·borderFill/charPr XML 빌더 + 표 매칭(`takeProfile` — 행·열 필수, anchor_text 우선, 앵커 없으면 table_index=방출순번) |
| `src/hwpx/extract-profile.ts` | hwpx → FormatProfile 추출 (`hwpxToProfile`): header/section 원문 파싱, top-level 표만, 첫 셀 anchor_text 포함(스키마 0.2.0). 행·열 수는 선언값(rowCnt·colCnt)을 실제 칸 주소 끝(addr + span)까지로 줄이고 열은 파서 열 상한(MAX_COLS)까지: 열 너비 배열 길이를 선언값 하나가 정하지 않게. ZIP 은 `precheckZipSize` 뒤에 연다 |
| `src/hwpx/equation.ts` | HWPX 수식 script(HULK) → LaTeX 변환 (hml-equation-parser 포팅). 맨 인자 감싸기는 원자 끝·괄호 짝 표로 세고 감쌀 자리를 개수로 적어 한 번에 편다(`\left…\right` 가 든 5천 토큰 이하 식은 종전 splice 차례) |
| `src/hwpx/equation-scan.ts` | 수식 뒤 단계(over·root…of·행렬·막대·묶음 괄호) 한 번 훑기: 왼쪽부터 읽으며 열린 괄호 더미의 맨 위를 감싼 묶음으로 쓴다(over 는 결과를 연결 목록으로 쌓는다). 괄호 짝이 어긋나거나 지우는 글에 닫는 괄호·따옴표가 끼면 null, equation.ts 가 종전 단계로(2만 자 넘으면 그 단계를 건너뜀) |
| `src/math-span.ts` | 수식 스팬 감싸기 공용 `mathSpan`(HWPX·HWP5·HWP3·DOCX·PPTX·PDF 수식 글꼴·분수 막대·수식 OCR·이미지 수식 OCR·틀 표 분수). 아래 구현 주의 |
| `src/hwpx/equation-generate.ts` | Markdown display math → EqEdit script + `<hp:equation>` XML (equation.ts 토큰맵과 왕복 정합) |
| `src/hwpx/gongmun.ts` | 공문서 모드 순수 로직 — 항목부호 8단계 시퀀스(가나다·단모음연속·원숫자), 단계별 들여쓰기(`levelIndent`), 단일형제 부호생략, 프리셋 해석(7종 — 기안문·보고서·계획서·통지·회의록·개조식·보도자료), bullet2 ㅇ/○ (v4.0.2) |
| `src/hwpx/gaejosik.ts` | 개조식(정부 표준 보고서) 순수 로직 — □○-※ 부호·크기 체계·실측 색/기하 상수 (docs/gongmunseo-engine-spec.md (f)장) |
| `src/hwpx/gongmun-lint.ts` | 공문서 표기법 검수 27룰(편람: 날짜·시간·금액·붙임·쌍점 등 13 + v4.12.1 금액 한글병기·물결표·두음법칙·외래어·차별표현·"끝." 누락 6 + v4.13.0 하이픈 날짜 1 + v4.20.0 기간 대시·요일·금액 한글 불일치·공공언어·맞춤법·"끝."/붙임 2타 7) + AI 슬롭 2룰(v4.9.0). `parsed: true`(문서를 파싱한 글)는 원고 전용(`rawSource`: 2타·강조 남발) 제외. generate 경고 채널 + `kordoc lint` (v4.0.1). `END_MARK_MISSING` 은 `{ document: true }`(lint CLI) 에서만. `COLON_SPACE` 는 표 줄 건너뜀(`skipTable`: 법정 서식 라벨 셀 "성 명 :" 은 규칙 대상 아님), `DATE_NO_SPACE` 는 법제처 연혁 표기(`<개정 2012.2.14>`·`[시행일:…]`) 제외 (v4.12.3). 룰을 손대면 `gate-fill*`(실결재 기안문 206) + `licbyl`(서식 595) 파싱 텍스트에 돌려 오탐을 실측할 것(v4.12.2 TILDE·DUEUM 좁힘 근거). `parsed` 글은 줄마다 마크다운 이스케이프를 풀어(`\~`·목록 머리 `2026\.` 등, 규칙이 문법으로 보는 `* _ \| < >` 는 둠) 원고와 같게 판정하고 column·match 는 원래 줄 자리로 돌려준다(54차 리뷰). 공백 수량자는 맞닿지 않게(`\s*X?\s*` 대신 `\s*(?:X\s*)?`) |
| `src/hwpx/budget-lint.ts` | 예산 문서 검수(`lint --budget`, MCP `lint_document` budget): 산출근거 `단가 × 수량 × 기간 = 금액` 검산(단위 아래 끝수 허용. "3만 5천원" 처럼 나눠 적은 금액과, 답을 비우고 다음 식이 이어진 글은 판정하지 않음), GFM 표 합계 재계산(소계 있으면 소계 합, 더할 행이 없는 표는 대조하지 않음)·합계 행 위치(머리행 바로 아래), 외화($·USD → 달러, 원화 먼저, 환율 기준), 증감 기준(본예산/최종예산) |
| `src/hwpx/lint-suite.ts` | 검수 묶음 `runLintSuite` — CLI `kordoc lint` 와 MCP `lint_document` 가 같은 판정·같은 JSON |
| `src/hwpx/lint-blocks.ts` | 블록 단위 검수 `lintBlocks`: 문단·표 칸 블록(id·글·표 위치)을 검수 입력 줄로 펼치고 지적을 블록 id·블록 안 위치로 되짚는다. CLI `lint-blocks`, MCP `lint_document` `blocks`, 워커 `lint_blocks`, Python SDK `lint_blocks()` 가 함께 씀. 펼칠 칸(행 × 열)이 상한(`MAX_DENSE_CELLS` 또는 칸 수의 4배)을 넘는 표는 칸마다 본문 줄로 검수하고, 지적 위치의 칸은 줄 안 칸 시작 자리 이분 탐색으로 찾는다(54차 리뷰). 블록 범위(행 0~1만·열 0~1천·글 10만 자·블록 2만)는 `lint-blocks-schema.ts` 한 곳에 두고 MCP·워커(모르는 키 거절)·CLI·라이브러리 `lintBlocks`(표 칸 자리) 가 같이 검사 |
| `src/hwpx/number-lint.ts` | 본문 수치 ↔ 표 수치 대조(`lint --numbers`, v4.20.0): 표 앞뒤 3블록 본문의 수치 가운데 그 표에 같은 단위가 있는 것만, 기준값(이상·목표 …) 제외. 찾기는 앞뒤 10블록 표, 소수·세 자리 이상 수는 단위 없는 칸과도 같은 수. 확인 목록(exit 코드 무관). 단위 표기("(억원)")는 단위만 적어 두고 찾을 때 표의 모든 수를 보며, 지적 문맥은 블록마다 한 번 만든 평평한 80자(54차 리뷰) |
| `src/hwpx/level-styles.ts` | 견본 HWPX 항목부호 단계별 서식 추출(`kordoc levels`·`generate --levels-from`·`lint --styles`, v4.20.0) — 부호는 outline.parseLeadingMarker, 서식은 부호 뒤 첫 글자의 글자 모양(fontRef hangul → 글꼴 목록). 데이터 표(칸 여럿) 안 문단 제외, 대표값은 표본 3개 이상·한 값 60% 이상 |
| `src/hwpx/agency-pack.ts` | 기관팩(.kpack): 사용자 기관 문서(HWPX) 몇 건에서 대표 견본(역할별 다수결 후보 → 교차 재현)을 골라 원문 글·작성자·결재선 사람 정보를 비운 판 + 작성 요령을 담는 코드 없는 zip. 생성은 견본 모드(gen-from-template) 그대로. 설명서 docs/agency-pack.md, 재현 벤치 bench/pack-repro.mjs. 읽기(`loadAgencyPack`)는 pack.json·guide.md 를 풀기 전 4MB 상한, pack.json 은 `pack-manifest.ts` zod 로 값 종류·배열 길이(글쓰기 프로필 낱말 목록 포함)를 본 뒤 원래 객체를 쓴다 |
| `src/hwpx/agency.ts` · `agency-styles.ts` | 기관 서식 `agency` — 중앙행정기관 보도자료 2,670건 실측(UpstageAI/korean-report-hwpx, MIT)을 levels·bullet2·fonts·띠 색 기본값으로 깔고 명시 옵션이 이긴다. 데이터는 scripts/build-agency-styles.mjs 생성물 (gongmunseo-engine-spec.md (m)장) |
| `src/hwpx/paste-clean.ts` | 생성형 AI 붙여넣기 흔적 정리(generate 입구, v4.20.0) — 보이지 않는 글자·† 인용 표시·양쪽 이스케이프 굵게(별표 런·태그 낀 짝 제외)만. 숫자 각주 [1]·NBSP·【붙임】·일부러 쓴 `\*`·코드 펜스는 그대로(실문서 마크다운 454줄에 [1] 이 정상 내용) |
| `src/roundtrip/block-map.ts` | 패치의 짝 찾기(HWPX·HWP5·세션 공용): IR 블록 → 편집 유닛(`buildOrigUnits`), 편집본이 빈 줄로 띄운 한 칸 표·1열 표의 줄을 다시 한 유닛으로(`joinSplitBoxes`), IR 문단 → 원문 문단(`resolveParagraphMappings`, 본문 앞뒤로 옮겨 낸 머리말·꼬리말 블록과 각주 부호 포함) |
| `src/roundtrip/frame-tables.ts` | kordoc 제목 틀의 편집: 제목·번호·담당자 줄 고치기와, 고친 제목을 목차와 표지의 사본에도 적기(`syncFrameCopies`) |
| `src/roundtrip/integrity.ts` | HWPX 패치 무결성 검사(v4.20.0) — 교체 안 한 엔트리 압축 바이트 그대로·교체 XML 엄격 파싱(원본부터 오류인 엔트리 제외)·글만 고친 섹션 태그 보존. 깨지면 patchHwpx 가 실패를 돌려준다 |
| `src/roundtrip/check-box.ts` | 체크형 글머리표 상자만 있는 칸·문단의 패치 규칙(HWPX·HWP5 공용). 파서는 글이 없는 문단의 상자(`☐`·`☑`)를 글로 내지만 문서에는 그 글자가 없다. 칸은 빈칸처럼 채우고(상자를 뗀 글만 씀), 켜거나 끄는 편집은 `HEAD_MARKER` 로 건너뛰고, 칸 밖 문단(`IRBlock.headOnly`)은 글로 찾지 않는다 |
| `src/roundtrip/cell-heads.ts` | 문단 모양이 찍는 머리 기호(글머리표·자동 번호)가 든 표 칸의 패치 규칙(HWPX·HWP5·세션 공용). 기호는 칸 글(IR)에만 있고 문단 글에는 없다. 줄마다 기호를 떼어 문단과 맞대고, 기호를 쓴 새 줄은 같은 기호를 찍는 문단을, 안 쓴 줄은 기호 없는 문단을 본뜬다. 지우거나 바꾼 기호는 `HEAD_MARKER` 로 알린다. 표에 더한 행의 칸 줄도 본뜬 칸을 보고 같은 규칙으로 쓴다(`newRowHeads`) |
| `src/roundtrip/row-order.ts` | 표에 행을 더하고 뺄 때의 행 순서 규칙(HWPX·HWP5 공용). 새 행이 본뜰 행은 바로 위 행, 칸 구조가 다르면 가까운 행부터 찾고 머리 행은 다른 행이 없을 때만 쓴다. 세로로 합친 묶음 안의 행이면 편집본의 `rowspan` 이 행 수와 맞는지 확인하고(`movedStarts`), 고친 뒤의 격자에 겹치거나 빈 자리가 없는지 `cellStarts` 로 본다. 칸 영역(여러 칸에 걸친 테두리·배경)의 행 번호도 새 순서로 옮긴다. 그림이나 안쪽 표가 든 행은 다른 행이 없을 때만 글만 본뜨고, 지운 행에서만 쓰던 그림은 저장할 때 파일에서 뺀다(HWPX `droppedPictures`, HWP5 는 번호를 지키려고 빈 그림으로 바꾸는 `blankDroppedPictures`) |
| `src/roundtrip/table-form.ts` | 패치 검증이 편집본의 표와 다시 읽은 표를 비교할 때 쓰는 꼴. 행을 지우면 경계가 없어진 열이 합쳐져 `colspan` 이 줄고, 끝의 빈 열이 빠지고, 다음 행이 머리 칸(`<th>`)이 되고, 합친 칸이 없어진 표는 파이프 표나 글로 나온다. 파일이 맞는데 검증이 바뀐 글로 알리지 않게 양쪽을 이 꼴로 맞춘다(`tightTable`·`mergedTablesAsRead`) |
| `src/roundtrip/link-fields.ts` | 패치 편집본에 새로 적은 링크 `[글](https://…)`: 편집 경로가 만든 splice 안에서 찾아 HWPX 하이퍼링크 필드로 바꾸고, 못 바꾼 것(HWP 5.x, 글 일부에 강조가 든 링크)은 글자로 두고 부분 적용으로 알린다 |
| `src/roundtrip/session.ts` | HWPX 세션(`HwpxSession.patchBlocks`) 블록 단위 편집. 문단 편집은 원래 블록 글과 편집 글을 같은 규칙(`irInline`: IR 이스케이프 `\$`·`\<` 를 원래 글자로, 첨자 표지는 서식 조각으로 걷음)으로 평문에 맞춰 바뀐 자리만 고치고(조각 수가 같으면 조각마다 제 run), 무변경 판정도 그 평문으로 한다. 강제 줄바꿈이 든 문단은 줄바꿈을 `\n` 으로 맞대 고치고(`lineBreakTextSplices`), 좌표로 못 잡은 문단(링크가 든 글 등)은 `patchHwpx` 와 같은 범위에서 글로 찾아 고친다(`unitScope`·`fallbackTextEdit`). 칸 편집도 줄마다 같은 규칙이고, 첨자는 `charPrBook` 글자 모양으로 쓴다. 칸 글이 칸 문단 글과 다른 칸(중첩 표·양식 개체·글상자)은 `capability` 가 잠그고 편집은 건너뛴다. 상태를 다시 만든 뒤 고친 블록 글이 의도한 글과 다르면 그 편집을 빼고 다시 적용해 건너뜀으로 알린다. 줄 배치 캐시 고르기(`changedLinesegRemovalSplices`, patchHwpx 공용)는 편집을 시작 순으로 놓고 이분 탐색이라 편집 수에 거의 선형 |
| `src/roundtrip/structure-edit.ts` | HWPX 패치 구조 편집(v4.22.15) — 문단 추가는 같은 항목 부호 원본 문단 복제(가장 가까운 것), 부호가 바뀐 수정은 그 부호 견본으로 갈아입힘, 삭제는 개체 없는 최상위 문단만(아니면 글만 비움), 갭 안 같은 꼴 표는 수정으로 짝지음, 개체(표·그림·글상자)를 담은 문단의 글 뒤에 넣은 문단은 개체 뒤에 들어가 부분 적용으로 알림(`newParaAfterObject`, HWP 공용), 미리 알 수 없는 밀림은 패치본을 다시 읽은 유닛 차례로 찾아 알림(`noteMovedParas`, verify 를 끄면 안 함), 첫 구조 편집 뒤 최상위 문단 줄 배치 캐시 제거. 대형 문서 정렬 폴백(m·n>4M)에선 끈다 |
| `src/hwpx/slop-lint.ts` · `logic-lint.ts` · `gongmun-gate.ts` | 윤문(생성형 AI 문체 `SLOP_*` 11룰)·구성(보고서·계획서 논리 구조 `LOGIC_*` 9룰 — 왜→무엇→어떻게, 문제점↔방안 짝, 배경 사실·기대효과 목표치) 검수와 공문서 게이트(표기법·문체 error + 윤문·구성 경고까지 막음). generate 경고 채널 + `kordoc lint --slop/--logic/--gate` + `generate --gate`·MCP `gate`. 등급은 사람 글 838건·AI 초안 24건 실측(`bench/gongmun-gate/calib.mjs`), 근거는 docs/gongmun-logic.md (v4.22.17) |
| `src/hwpx/munche-lint.ts` | 개조식 **문체** 검수 12룰(서술형 종결·당위·수사·대구·항목/결론 길이·리드문). 보고서·계획서·개조식·업무보고·광진구 보고서 프리셋 generate 경고 + `kordoc lint --munche`. 표기법(gongmun-lint)과 축이 다름, 실측 근거는 docs/gaejosik-munche.md (v4.9.1) |
| `src/hwpx/gen-docframe.ts` | 공문서 골격(v4.0.2) — 기안문 두문·결문(별지 제1호서식), 보고정보 행, 공고문 공고번호·발신명의, 보도자료 머리박스·담당 표. charPr는 variant·프로필 뒤 동적 id, 미사용 시 미방출 (spec (h)장) |
| `src/hwpx/gen-redrawn.ts` | 만든 공문서를 읽은 글로 다시 만들 때, 옵션이 찍을 표지 값·결재란·두문과 결문·목차를 원고에서 뺀다(`dropRedrawn`, 두 생성 경로의 첫 단계) |
| `src/hwpx/gen-levels.ts` | 항목부호 단계별 위계 타이포 `levels`(v4.12.3) — 지정 depth 마다 charPr 쌍(보통·굵게)을 docframe 뒤 id 에, 글꼴은 정적 fontface 뒤 append(한글·라틴만 참조). 실측 근거 docs/gongmunseo-reference.md 2.7(법정 8단계는 본문 동일 90% → 기본값 무변경, □/ㅇ/- 계열은 □ HY견고딕 +2~3pt bold·ㅇ 한컴돋움 bold). 내어쓰기는 `levelIndent` `markerHeight` |
| `src/hwpx/gen-gaejosik.ts` | 개조식 XML 조립 — 표지(파랑 바)·목차(1×7 스트라이프 배너+테두리 박스)·로마숫자 장 헤더 표·본문 첫 페이지 제목 반복 박스·그 아래 요약 상자(`planGaejosikSummary` — 생성기가 charPr 발급 전에 줄 수·장평을 정한다) (기하는 sizes 비례 스케일) |
| `src/hwp5/parser.ts` | HWP 5.x(OLE2) 컨테이너·문서 조립·메타데이터, 배포용·암호 복호화 |
| `src/hwp5/body.ts` | HWP 5.x 본문: 문단 리스트·컨트롤 디스패치(표·그리기 개체·수식·각주·머리말·필드), 컨트롤 ID 정규화 |
| `src/hwp5/record.ts` | 레코드 리더, UTF-16LE, zlib 압축해제. 하이픈 제어문자(0x18)는 한컴이 그리지 않아 미방출(v4.12.3, "60g/㎡"). 한컴 PUA-A 접힘 해제(v4.12.2; F00E1 네모 안 "인" 도 "(인)" — 한컴 PDF 실렌더 확인, v4.12.3) — WCHAR U+A000~A48C 는 U+F0000대 기호(결재란 "(인)"=F012B↔A12B), 펴서 `pua.ts` 표로 |
| `src/hwp5/ir-assemble.ts` | 문단·셀 IR 조립 (HWP5·HWP3 공용): 글자처럼 취급 표 앞뒤 글 분할, 셀 평탄화 줄 모델, 머리말·각주 안 표, 좌표 셀 → builder 직접 배치(후행 빈 열 트림 계약)·손상 표 정리 |
| `src/hwp5/aes.ts` | AES-128 ECB 순수 JS 구현 (배포용 복호화용) |
| `src/hwp5/crypto.ts` | HWP 배포용 문서 복호화 (MSVC LCG + AES) |
| `src/hwp5/cfb-lenient.ts` | 손상된 CFB 파일 복구 파서 (rhwp 포팅) |
| `src/hwp5/cfb-read.ts` | HWP 컨테이너 읽기(`readCfb`): cfb 라이브러리 parse 와 같은 FileIndex·FullPaths·검사·실패를 만들되 스트림 바이트를 미리 잇지 않는다. 항목 바이트는 읽을 때, 섹터가 이어진 스트림은 입력의 보기(읽기만). 찾기는 라이브러리 `CFB.find`. 쓰기가 필요한 패치·가리기 경로는 라이브러리 그대로 |
| `src/hwp5/to-hwpx/` | HWP 5.x → HWPX 서식 그대로 변환 `hwpToHwpx`(CLI `to-hwpx`, MCP `convert_to_hwpx`): DocInfo → header.xml(글꼴·글자/문단 모양·번호·스타일·테두리), 섹션 레코드 → sectionN.xml(문단·run·줄 캐시·표·개체·필드·각주), BinData·차트·스크립트. 정답은 한글이 같은 문서를 .hwp·.hwpx 로 함께 저장한 짝(`bench/hwp2hwpx.mjs`, 다른 도구 변환본 제외). 레코드에 적힌 개수(그러데이션 색·행렬 쌍)는 레코드에 남은 바이트까지만 쓰고(뒤 필드 자리는 개수대로 민다), 메모 글·연결 글상자 몫은 한 번만 펼친다. CTRL_DATA 매개변수 묶음은 잘린 항목·16겹 넘는 묶음에서 읽기를 멈춘다. 문단은 토큰마다 제 글자 모양 구간을 이분 탐색으로, 영역 태그는 위치마다 첫 영역을 한 번씩 채워 구간·토큰·영역 수에 선형. 구역 읽기 실패·구역 수/레코드 수 상한·BinData 상한은 `convertToHwpx` 의 warnings 와 `partial` 로 알리고(HWP 3.x·HWPML 은 parse 경고, CLI `to-hwpx` 종료 코드는 루트 변환처럼 경고로 바뀌지 않음), DocInfo 를 못 읽으면 오류. 변환본을 쓰는 렌더·patch 대체본·`seal`·`fill`·MCP `place_seal` 은 내부 `hwpToHwpxWithWarnings` 로 받은 변환 경고를 제 경고에 싣는다 |
| `src/hwp3/parser.ts` | HWP 3.x(1996~2002, 단일 binary stream) 파싱 — header + raw deflate + paragraph_list, 표·문단 IR 은 `hwp5/ir-assemble.ts` 공용 조립 |
| `src/hwp3/table.ts` | HWP3 표 격자 복원: 셀 정보 기하(x·y·w·h)로 행·열 경계와 병합 (한컴 HWP3→HWP5/HWPX 변환본 표 120개 재현 규칙). 격자 칸 수가 셀 수의 64배(`SPARSE_GRID_RATIO`)를 넘으면 이웃 탐색 전에 null, 파서가 칸 글을 문단으로 낸다(계단꼴 셀 표) |
| `src/hwp3/drawing.ts` | 그리기 개체 트리 워커 — ch=11 확장 블록(pic_type 3)의 도형 트리를 훑어 글상자 문단 리스트 회수 (#73). 확장 블록 슬라이스 안에서만 동작해 실패해도 본문 스트림 동기가 안 깨진다 |
| `src/hwp3/records.ts` | DocInfo 128B / DocSummary 1008B / 헤더 구조 정의 |
| `src/hwp3/johab.ts` + `johab-symbols.ts` | 상용조합형 cho/jung/jong → 0xAC00 한글 음절 + 5,893개 한자/기호 lookup (rhwp 포팅) |
| `src/hwp3/reader.ts` | LE binary cursor (Buffer 기반) |
| `src/hwpml/parser.ts` | HWPML 2.x(XML 기반 HWP) 파싱, ParaShape HeadingType 기반 헤딩 감지. 표 격자는 선언 RowCount·ColCount 가 아니라 실제 ROW 수·칸 주소로 재고, 열 MAX_COLS·칸 예산 밖 칸 글은 마지막 칸에 합쳐 TRUNCATED_TABLE(HWP5 와 같다). 각주·미주는 HWPX 표기(`hwpx/notes.ts`): 본문 자리 "N)", 주석 글은 머리 AUTONUM 째 footnoteText(칸·캡션은 " (주: …)"). 그림·도형 캡션(SHAPEOBJECT > CAPTION)과 글상자(DRAWTEXT)는 개체 자리 문단. 머리말·꼬리말·숨은 설명·바탕쪽은 들어가지 않고 HIDDEN_TEXT_FILTERED |
| `src/hwpml/heads.ts` · `inline.ts` | 문단 번호·개요 번호·글머리표(NUMBERINGLIST·BULLETLIST, 세기는 `hwpx/para-heading.ts` `nextHeadPrefix`) · 문단 안 개체 글(수식·덧말·글자 겹침·글맵시·양식) |
| `src/odt/parser.ts` | ODT(OpenDocument Text) 파싱. 머리글·바닥글은 styles.xml 쪽 양식(첫째와 양식이 가리키는 것)의 style:header·footer 를 본문 뒤에 읽어 앞·뒤에 한 번(`chromeBlocks`). 숨김 스타일은 부모 사슬 값을 스타일마다 기억해 선형 시간, 글 담는 도형(rect·ellipse·caption 등)은 앵커 자리 블록, 메모(office:annotation)는 결과 `memos`(마크다운은 `memos` 옵션일 때만), 병합 칸이 겹친 표는 겹친 칸 글을 앞 병합 칸에 잇고 TRUNCATED_TABLE. display 수식은 문단에 다른 글이 없을 때만 `$$…$$` |
| `src/odt/numbering.ts` | ODT 번호(parser.ts 에서 나눔): 목록 양식(`readListStyles`)과 제목 번호 양식 text:outline-style(`readOutlineNumbering`, 제 목록 양식을 정한 문단 스타일은 뺌)의 수준, 화면에 보이는 라벨(`orderedLabel`·`numberLabel`) |
| `src/odt/package.ts` · `text-styles.ts` · `cell-text.ts` | ODT 패키지 열기(mimetype·manifest 형식·암호화 확인)와 meta.xml(`openPackage`·`readMetadata`) · 글자 스타일의 숨김·첨자·기호 글꼴(`readHiddenStyles`·`readScriptStyles`·`readSymbolFonts`, 부모 스타일 사슬은 단마다 한 번만 읽음)과 첨자 표지(`markScript`) · 표 칸 글 도우미(`mergeCell`·`cellText`·`cellValue`). parser.ts 에서 나눔 |
| `src/odt/objects.ts` · `pictures.ts` · `common.ts` | ODT 개체(Object N)는 경로마다 한 번 읽어 수식·차트로 나눔(loadObjects, 차트 계열 상한은 범위를 펼치기 전에) · 그림은 읽기 전에 경로마다 한 번 풀어 두고(loadPictures) 읽는 쪽이 고른 차례대로 번호(OdtImages, 쓸 수 없는 그림은 번호 없이 SKIPPED_IMAGE, office:binary-data 그림도) · 이름공간·readXml·packagePath(패키지 밖·바깥 주소는 읽지 않음) |
| `src/pdf/parser.ts` | PDF 텍스트 추출, XY-Cut 읽기 순서, 헤딩 감지, 머리글/바닥글 제거 (텍스트+y클러스터링) |
| `src/pdf/document-info.ts` | PDF 열기(`loadPdf`)와 문서 정보: 메타데이터, 한컴·정밀 공백 제작기 판정, `extractPdfMetadataOnly`(parser.ts 에서 나눔, parser.ts 가 다시 내보냄) |
| `src/pdf/line-detector.ts` | 선 기반 테이블 감지 엔트리 (구현은 7모듈로 분리 — 재수출 허브) |
| `src/pdf/line-extract.ts` | 그래픽 ops → 수평/수직 선 추출 + 전처리 (음영 스택 필터, 개방 변 가상 테두리 합성). 행마다 끊어 그은 짧은 획 조각 사슬 잇기 `chainShortSegments`(칸 클립 격자 없는 쪽만, 예산서 세로선 구멍) |
| `src/pdf/table-grid.ts` | 선 교차점(Vertex) 기반 테이블 그리드 구성. 음영 칸에만 깐 클립 조각 격자 버리기 `dropShadingClipGrids`(cairo·한컴 구버전). 선 격자 중첩표 `splitNestedBoxes`: 끝점이 맞닿는 선(0.5pt)끼리 이은 닫힌 상자가 다른 틀 안쪽에 네 쪽 모두 틈을 두고 떠 있으면 떼어 `lineNested` 격자로(칸 여백 5pt 를 CONNECT_TOL 이 잇던 것), 소비측 page-blocks 가 품는 칸의 blocks 로 넣는다. 선 표의 몇 칸에만 깐 클립 조각 격자 버리기 `dropRuledFragmentClipGrids`: 조각 격자의 경계가 선 표의 경계 위에 있고(`fits`) 클립 밖의 글이 모두 안쪽 세로선이 지나는 행에 있으면(`torn`) 선 표에 맡긴다. 세로선이 없는 띠의 글은 위아래로 쌓인 표 사이의 제목이라 조각 격자를 둔다 |
| `src/pdf/cell-extract.ts` | 그리드 → 병합 셀 구조 (createMatrix) |
| `src/pdf/cell-text.ts` | 텍스트→셀 매핑 + 셀 텍스트 조립. 괘선 없는 칸 경계를 걸친 글자 단위 낱말은 한 칸(`keepWordsInOneCell`), 공백 글리프 없이 글자 틈으로만 띄운 자리(`gaps`, hayro-text 가 조각에 적음)를 칸 경계가 지나면 조각을 거기서 가름(`splitAcrossCells` 의 `cutAtCellEdges`), 칸 안 한글 줄 이음은 칸 상자가 있으면 꺾임 판정(line-wrap), 온전한 숫자 두 줄은 글자마다 꺾인 좁은 칸의 한 수(`brokenPerCharacter`)일 때만 이음 |
| `src/pdf/script-items.ts` | PDF 위·아래첨자 판정 `scriptKindsOfLine`(본문보다 작고 왼쪽 글자에 붙어 기준선이 뜨거나 가라앉은 조각)과 사후 태깅 `tagScripts` — 줄 이음·칸 줄 병합 판정(평문)을 다 한 뒤 완성된 글에서 조각을 짚어 `<sup>`·`<sub>` 를 넣고, 조각 사이에 공백 아닌 차이가 있으면 손대지 않는다 |
| `src/pdf/undersegmented.ts` | 과소분할 표 재구성 (row band 재유도) |
| `src/pdf/underline.ts` | 밑줄 감지 — baseline 밀착 수평선↔텍스트 상관, `<u>` 보존 (표 괘선·배지 오탐 방어 5겹) |
| `src/pdf/links.ts` | 링크 어노테이션(/Annots /URI) → [text](url) 래핑 (sanitizeHref 살균, 줄 단위) |
| `src/pdf/image-regions.ts` | 이미지 XObject 영역 추출 |
| `src/pdf/image-extract.ts` | 이미지 XObject 바이트 추출 — 비동기 디코딩 대기 + 순수 JS PNG 인코딩, 표 병합 후 페이지 말미 주입 |
| `src/pdf/line-types.ts` | 선 감지 공유 타입/상수 |
| `src/pdf/clip-cells.ts` | 셀 클립 사각형 → 표 그리드 (v4.12.1) — 한컴 PDF 의 셀별 `W n` 클립을 셀 기하로 확정(`TableGrid.cells`). 포함 관계로 층을 나눠 같은 부모끼리만 이웃 묶음(중첩표는 별도 그리드 + `clipParent`, 틀은 자기 층의 셀), 클립 그리드·틀과 면적 절반 이상 겹치는 line 그리드 제거(`dropGridsInside`). 칸 클립 묶음과 좌표가 같은 바깥 클립은 표 겉 클립(틀 아님), 격자 끝에 맞붙은 좁은(4pt 미만) 채움 사각형은 클립 없는 가장자리 칸, 틀 칸 안 감싸개 클립은 건너뛰고 중첩표를 틀 칸에 넣는다(v4.14.3). 소비측(`page-blocks.ts`)은 클립 그리드를 면적 오름차순으로 먼저 처리하고 `clipParent` 가 있는 표는 틀 셀의 `IRCell.blocks` 에 원문 순서로 넣는다(v4.12.2). 1칸 틀은 **네 변 획**이 있을 때만 1×1 그리드 — 획 없는 큰 컨테이너는 한컴 본문 영역 클립. 표 위에 걸친 덮개(워터마크·덮개 1칸 표, 상대 클립 10~90%)는 부모가 못 되고, 괘선이 칸 클립 변에 그어진 좁은 틈(셀 간격 표·짧게 깐 문서번호 표 칸)은 이웃으로 이어 표 단위로 닫으며, 쪽을 넘는 한 칸의 뒤 쪽 조각(이웃 없는 클립, 좌우 변 0.1pt·쪽 마지막/첫 내용)은 `continues` 로 낸다(v4.14.4) |
| `src/pdf/table-parts.ts` | 쪽 넘김 표 잇기 `mergeCrossPageTables`: 클립 표 조각은 열 경계 합집합 격자에 다시 놓고(뒤 조각에 클립 없는 열은 세로 병합 이어 늘림), 짝·홀 쪽 대칭 여백·2단 지면으로 옮겨진 조각은 쪼개진 행·글 있는 반복 머리 행 증거가 있을 때만 잇는다. 쪼개진 행은 글 이어짐(끝줄이 칸 글 오른끝까지·내어쓰기 이어짐·내어쓰기 첫 줄 뒤 내어쓴 자리에서 이어짐·목록 번호 다음 차례) 또는 칸 조각 이어짐(한컴은 글 없이 쪽을 넘은 칸 조각에 클립을 안 깖 — 글 쌍 둘 이상이면 뒤 조각 칸이 모두 여러 행이거나 괘선 없는 쪽 경계의 줄 넘침일 때만) 또는 괘선 없는 쪽 경계(칸 밑변마다 괘선을 긋는 표에서 쪽 경계만 안 그음, `ROW_RULES`)일 때 합치고, 한 줄로 끝난 이름표 뒤 다른 글이면 새 행. 뒤 쪽에서 여러 행을 덮는 칸은 앞 쪽 한 행 칸의 세로 병합 나머지로 잇는다(그 칸 글이 스스로 이어지거나 칸 조각 이어짐·괘선 없는 쪽 경계가 있을 때). 쪽 경계에 걸친 세로 병합 칸 글은 다른 열이 경계를 넘을 때만 잇는다. 첫 행 이름표를 되풀이하며 값만 다른 표(서식 되풀이)와 전폭 제목 칸만 다르고 둘째 행 짜임·이름표가 같은 상자(`restartsTitledForm`)는 새 표. 쪽 가장자리 글만 끼면 인접, 첨부 머리표(붙임·별지)·쪽 끝 띠 밖 표는 잇지 않음 |
| `src/pdf/part-join.ts` · `part-continuation.ts` | table-parts.ts 에서 나눔: 두 조각을 한 표로 잇기(`joinSplitParts`·`joinClipParts`, 쪼개진 행 합치기) · 칸 글 이어짐 판정(끝줄 채움·내어쓰기·번호 차례·절 끝맺음) |
| `src/pdf/ruled-join.ts` | 쪽마다 열 수가 다르게 나뉜 선 표를 한 표로 합치기(`joinRuledParts`): 좌우 끝과 안쪽 열 경계가 같고 뒤 조각의 첫 칸이 빈 조각만 |
| `src/pdf/cell-continuation.ts` | 쪽을 넘는 칸 잇기 `mergeContinuedCells`: 이어짐 1칸 조각(clip-cells `continues`)을 앞 쪽 표 마지막 행의 좌우 변 같은 칸에 붙이고 칸 안에서 쪽 경계로 갈린 표를 `mergeCrossPageTables` 로 다시 잇는다. parser 에서 `mergeCrossPageTables` 보다 먼저 |
| `src/pdf/table-meta.ts` | PDF 표 IR 곁정보(WeakMap/WeakSet): 클립 표·열 경계 x·채움 칸·빈 조각·칸 글줄 상자·이어짐 칸 조각(`CONT_PARTS`)·가로 괘선(`ROW_RULES`: 표 윗변·밑변과 칸 밑변 괘선 유무, 전처리가 합성한 가상 괘선 말고 그어진 획으로). 공개 IR 에 안 나감 |
| `src/pdf/cell-edges.ts` | 한컴 칸 클립 격자 칸의 보이는 변(v4.17.0): 네 변 자리의 실제 선(획·얇은 채움 괘선·짧은 조각)이 변 길이 60% 이상을 덮고 빈 길이 3pt 이하면 보임(점선 틈 3pt 이음, 옆 칸 괘선 끝 1.5pt 미만 무시). 흰 선·음영 윤곽(`nonRules`)·합성 가상 테두리는 제외. 선 격자·클러스터·booktabs·글상자 표에는 두지 않는다. 쪽 잇기(칸 복사·`appendCell`·이어짐 조각)가 변을 옮기고 합친다 |
| `src/pdf/table-trim.ts` | PDF 표 후행 빈 열 정리: HWP 계열 builder 와 같은 규칙(칸 단위 빈 열, 걸친 병합 칸은 폭 안으로), 그림만 든 칸은 빈 칸 아님 |
| `src/pdf/text-clean.ts` | PDF 마크다운 최종 정리 — 쪽번호 제거·균등배분·`mergeKoreanLines`(한글 줄 병합). v4.12.3: `normalizeAraea`(한컴 PDF 의 ㆍ→U+119E 되돌림, 셀 blocks 포함)·`splitSingleCellTables`(중첩 없는 1×1 표는 줄마다 문단 — 1×1 줄 결합의 원인은 builder 가 아니라 mergeKoreanLines). v4.14.4: 본문 줄 이음은 line-wrap(블록 조립 단계)으로 옮겨 `mergeKoreanLines` 는 블록 안 `\n`(강등 표 글·글상자)만 |
| `src/pdf/form-values.ts` | 모양 없는 양식 값 `fieldsWithoutAppearance`: 값(/V)만 있고 모양 스트림(/AP)이 없는 글 칸의 이름을 파일 바이트와 객체 스트림에서 찾아 parser 가 PARTIAL_PARSE 경고로 알린다(값은 싣지 않는다). 엔진은 모양 스트림만 읽는다 |
| `src/pdf/prose-columns.ts` | 세 단 이상 본문 쪽 가르기 `splitProseColumns`: 줄의 10% 미만만 걸치는 세로 빈 띠(8pt 이상) 둘 이상으로 나뉜 단이 저마다 10줄 넘고 줄 60% 가 단 폭을 채우며 단 폭이 고를 때만. 모든 단이 한꺼번에 벌어지는 행 사이 틈이 둘 이상이면 표다. 본문 경로(page-fallback)·격자 쪽(page-grid-blocks, `orderByPanels`)·가로 괘선 표 거르기(ruled-band-tables)가 같이 쓴다 |
| `src/pdf/page-rotation.ts` | /Rotate 쪽 세우기 `uprightTurn`: 화면에 보이는 방향으로 글이 서는 90·180·270 쪽만 글 조각(`turnItems`)·링크 사각형을 옮기고 연산자 목록 앞에 같은 행렬(OPS.transform)을 더한다. 글리프 흐름을 맞대는 복원 단계가 끝난 뒤에 옮긴다. 똑바로 쓴 글을 눕혀 둔 쪽과 글 없는 쪽(OCR)은 종전 좌표 |
| `src/pdf/header-footer.ts` | 머리글·바닥글 제거 `removeHeaderFooterBlocks`: 쪽 위아래 12% 띠에서 세 쪽 이상 반복되는 글(숫자는 # 으로 바꿔 비교)을 지운다. 표 아래의 출처·주석(`tableNotes`, "주1) …" 아래에 번호로 이어진 "2) …" 까지)과 표 위의 단위 줄("(단위: %)")은 표 내용이라 남긴다. 단위 줄은 앞쪽에도 같은 줄이 있고 위에 그 쪽 표의 제목이 없을 때만 지운다(여러 쪽에 걸친 표가 쪽마다 다시 찍은 줄). 전체 쪽의 20% 미만에만 되풀이되고 본문에 없는 구간 줄("부서: 감사담당관", 세출 과목)은 이어진 쪽 가운데 머리 줄은 첫 쪽, 바닥 줄은 끝 쪽에 남긴다. 문서 전체의 머리글·바닥글도 본문에 없으면 처음 나온 쪽·마지막에 나온 쪽에 한 번 남긴다(DOCX·ODT·HWPX 와 같다). 날짜와 초까지 찍힌 출력자 표식은 남기지 않는다. `removeHeaderFooter: false` 면 지우지 않고 `IRBlock.running` 에 적고, 남은 머리글·바닥글은 쪽 넘김 문단 잇기에서 뺀다. 쪽마다 다른 담당자를 적는 문서의 연락처 줄(☏)은 같은 줄에서 떨어진 부서·팀장 블록까지 쪽마다 남긴다. 큰 블록에 흡수된 바닥글 줄 떼기 `runningLinePatterns`·`stripAbsorbedRunningLines`. block-detect 가 다시 내보낸다 |
| `src/pdf/running-numbers.ts` | 반복되는 머리·바닥 띠 글의 바뀌는 숫자가 쪽 번호인가 `runningNumbers`(header-footer 의 `removeHeaderFooterBlocks` 가 부름): 숫자 자리마다 쪽과의 차이가 같은 쪽이 반을 넘어야 쪽 번호다(모아찍기는 두 배로 느는 것도, 바닥 띠는 붙임마다 1 로 돌아가는 것도). "문서번호 : QP-701 페이지 : 1 / 5" 는 이름표의 값이 그대로면 머리말이고, "붙임 1"·"접수번호 : 1001"·홀로 선 날짜는 쪽마다 하나씩 늘어도 본문, 표 상자도 같은 판정을 받는다. 숫자뿐인 줄이 한 쪽에 여럿이면 쪽마다 같은 높이의 줄만 쪽 번호로 본다(`numberRowsAtOneHeight`, 쪽 끝까지 내려온 수험번호 명단) |
| `src/pdf/running-ocr.ts` | 스캔 쪽마다 조금씩 다르게 읽힌 같은 머리글·바닥글을 한 글로 모으기 `unifyOcrLines`(`removeHeaderFooterBlocks` 가 OCR 쪽에만 씀): 띄어쓰기·문장부호만 다르면 같은 줄이고, 글자까지 다르면 앞뒤 두 쪽 안의 같은 높이에 비슷한 줄이 양쪽 다 있을 때만 같은 줄로 본다 |
| `src/pdf/page-number-lines.ts` | 머리글·바닥글 제거가 놓친 쪽 번호 줄 거르기 `dropPageNumberLines`: 쪽 위·아래 10% 띠의 "3"·"- 3"·"3 / 12" 문단 가운데 쪽과 함께 느는 것만 뺀다(그 띠에 숫자 줄이 있는 쪽의 반 넘게 차이가 같거나, 한 쪽뿐이면 그 쪽 차례와 같은 수). 절 번호("2 부서별 주요업무", 같은 줄 오른쪽에 그 쪽에만 있는 제목)·수험번호 명단·날짜("9/15")는 글이다. `removeHeaderFooter: false` 면 부르지 않고 "- 2 -" 도 남긴다 |
| `src/pdf/symbol-fonts.ts` | Wingdings 글리프 코드 → 유니코드 복원 (v4.12.1) — 심볼 폰트 코드가 Latin-1 글자로 나오는 것(`è`=0xE8 ➔)을 폰트 실명(`hayroFontInfo`)으로 판별해 되돌림. Windows 양식 선택 상자(Marlett g·f·e·d·c 겹침 + 체크 b)는 ☐·☑ 한 글자로 |
| `src/pdf/cluster-detector.ts` · `cluster-rows.ts` · `cluster-build.ts` | 클러스터 기반 테이블 감지 (선 없는 PDF용). 행·열 판정과 표 세우기를 두 파일로 나눔. 칸 글은 선 표와 같은 공백 규칙(`joinCellItems`, 글자 단위 제작기의 "2 0 , 7 7 5" 방지) |
| `src/pdf/cluster-grid.ts` | 선도 머리 줄도 없는 격자(`detectHeaderlessGrids`): 모든 줄이 같은 세 자리 이상에 놓인 명부. 넓은 틈으로만 칸을 나누고, 다른 표 판정이 모두 실패한 쪽에서만 쓴다 |
| `src/pdf/hayro.ts` | PDF 엔진: hayro wasm(`rust/hayro-pdf`, `src/pdf/hayro-pdf.wasm`) 로더, 문서마다 인스턴스. 쪽 일 상한(연산자·계획 크기)에 닿으면 그 앞까지 읽고 PARTIAL_PARSE, 문서 일 상한(고정 몫 + 파일 크기 몫)을 다 쓰면 남은 쪽은 읽지 않음. 한 쪽에서 엔진이 멈추면(trap) 같은 바이트로 새 인스턴스를 열어 다음 쪽부터(3번까지, 메모리를 많이 쓰다 멈췄으면 1번) |
| `src/pdf/large-arrays.ts` | 큰 배열을 호출 인자로 펼치지 않는 `minOf`·`maxOf`·`pushAll`(펼칠 때와 같은 값). 원소 12만여 개에서 `Math.min(...xs)` 가 호출 스택을 넘어 쪽 글을 잃었다 |
| `src/pdf/y-window.ts` | `byY`: 조각을 y 로 줄 세워 가로선 가까운 것만 꺼낸다(밑줄·취소선·빈칸 채우기·분수 막대 판정이 선 수 × 조각 수로 불어나던 것). 꺼낸 조각은 원래 차례, 판정 조건은 부르는 쪽이 다시 본다 |
| `src/pdf/hayro-text.ts`·`hayro-ops.ts`·`hayro-meta.ts` | hayro 사건열 → 글 조각·연산자 목록·정보 사전·링크 (판정 모듈이 읽는 모양) |
| `src/pdf/layout-measure.ts` | 보고서 PDF 모양 재기(`measurePdfLayout`, CLI `measure`·`generate --layout`): 앞 40쪽을 훑어 여백·줄간격·글머리 단계 글꼴·크기·들여쓰기·장 번호칸 색. `pageCount` 는 문서 전체 쪽 수, `sampledPages` 는 훑은 쪽 수 |
| `src/pdf/quality.ts` | PDF 페이지별 텍스트 품질 신호 계산 (한글/제어문자/PUA 비율, needsOcr 판정). 사유 `vector_text`: 글자를 곡선으로 그린 쪽(vector-glyphs) |
| `src/pdf/vector-glyphs.ts` | 벡터 글자 감지: 글자를 채운 곡선 경로로 그린 쪽(rhwp cairo·윤곽 인쇄): 음절 모양 채움 경로의 글줄 → quality `vector_text`(코퍼스 16,775쪽 한컴 PDF 오탐 0), OCR 쪽 그래픽 추림(글자 경로·클립 제외, cairo 는 음영 칸에만 클립) |
| `src/pdf/line-wrap.ts` | PDF 줄 꺾임 이음: 본문 줄을 문단으로 복원(찬 줄·새 항목 아님), 칸 안 어절 중간 꺾임, 쪽 넘김 꺾임(`joinPageBreakWraps`). 한컴 텍스트층은 줄 끝 공백을 싣지 않아 어절 중간/경계는 기하로 못 가르고 글로 판정: 조사·어미, 문서 어휘 증거(`WrapLexicon`), 한 음절 조각, 날짜 줄(HWPX 정답 22,911곳 92.9%) |
| `src/pdf/open-table-ends.ts` | 열린 위·아래 변 닫기 `closeOpenTableEnds`: 머리행 위·합계행 아래 가로선을 긋지 않고 세로선만 내려 그은 표 — 몸통 괘선 묶음 밖 같은 끝점까지 뻗은 내부 세로선 2개 이상이면 그 끝점에 가상 가로선(v4.15.5, ODL 045~047). 맨 아래 괘선에 닿은 내부 세로선이 모두 아래로 뻗었는데 끝점이 제각각이면 가장 얕은 끝점에서 닫는다(텍스트층 쪽만, ODL 182). 양끝이 같은 괘선 묶음은 세로선으로 이어진 몸통마다 갈라 본다(같은 폭 표 여럿이 위아래로 놓인 서식) |
| `src/pdf/header-box-rows.ts` | 1행 머리 상자 아래 무괘선 행 `extendHeaderBoxRows`: 머리만 칸 괘선(음영 상자)이고 데이터는 괘선 없는 표 — 상자 칸 안에만 놓인 고른 간격 글줄을 행으로 보고 가상 괘선. 클립 격자 쪽은 안 부름(v4.15.5) |
| `src/pdf/ruled-band-tables.ts` | 가로 괘선만 있는 표(booktabs) `detectRuledBandTables`: 끝점 정렬 가로선 3개 이상 사이 띠마다 열 틈이 있으면 표 — 열은 몸통 x 투영 틈, 머리 띠는 한 행(걸친 글은 병합 칸). 행 간격 8pt 표도 있어 가상 괘선 대신 IR 표를 바로 만들어 격자 경로(두 단 밴드 순서)에 넘긴다. 안·양끝 세로선(선 격자·테두리 상자)·목차는 제외(v4.15.5). 위·아래 괘선 둘뿐인 표는 몸통 행 간격보다 촘촘히 붙은 첫 줄 묶음을 머리 띠로(꺾인 머리 칸, 빈 머리 칸 허용 — 텍스트층 글만, ODL 170) |
| `src/pdf/text-box-table.ts` | 보이지 않는 글상자 표 `detectTextBoxTables`: 슬라이드 PDF 는 글상자마다 불투명도 0(ca=0) 채움 틀을 깔고 표 괘선은 래스터 그림에 굽는다 — line-extract 는 ca=0 채움·CA=0 획을 선·채움 칸에서 빼고 `hiddenBoxes` 로 모으며, 왼·오른끝이 같은 틀 열 3개 이상이 행마다 윗변을 맞추면 틀을 칸으로 표를 세운다(선 격자·클립·booktabs 없는 쪽만, ODL 200). 차트 눈금 틀은 같은 폭 열이 서지 않는다(ODL 199) |
| `src/pdf/grid-header-line.ts` | 선 격자 바로 위 무괘선 머리행 `headerLineAbove`: 몸통만 괘선으로 나눈 표의 머리 줄이 격자 폭 안에서 열마다 따로 놓이면(두 열 이상·칸 경계 걸친 글 없음·캡션 줄 아님) 머리행으로 넣는다. 다른 열에 든 조각은 1em 넘게 떨어져 있어야 하고, 빈 열은 첫 열만 받고, 단위 줄("[단위 : 천원]")은 받지 않는다(표 위 제목의 낱말이 열마다 들어가 첫 행이 되던 것). 텍스트층 글(seq)만 본다. OCR 래스터 괘선 경로에서 괴산 예산서가 무너진 전력(ODL 052·182) |
| `src/pdf/page-regions.ts` | 쪽 지면 영역(page-blocks 에서 분리): 두 단 밴드 `splitTwoColumnProse`(쪽 머리 줄·다른 단 위로 떨어진 짧은 캡션 띠 먼저, 작은 글자 각주 띠는 두 단 본문 뒤), 두 단 위 표 밴드, 3단 머리 표, 쌓인 캡션 표, 카드·인포그래픽 3열 |
| `src/pdf/local-regions.ts` | 지역 읽기 영역: 전폭 영역 아래 짧은 좌·우 단, 여백의 큰 표시 제목과 독립 본문, drop cap 줄 소속 |
| `src/pdf/table-roles.ts` | 무괘선 표 후보의 역할: 목차(증가하는 쪽번호 열)·산문 표(긴 문장 칸 과반, 짧은 라벨 열 없음)·차트(값 축·빈 칸 과반 수량) |
| `src/pdf/heading-demote.ts` | 승격 뒤 제목 강등: 쪽 가장자리 머리말·꼬리말, 캡션, 수식 번호·관계 기호 줄(#89), 소문자 시작 이어진 문장, 본문 스타일 긴 문장, 번호 없이 "다."·"오."로 끝난 문장(`shared/body-sentence.ts` `isBodySentence`: 본문의 1.35배까지, HWP·HWPX 의 글자 크기 제목 판정도 함께 쓴다), 제목 바로 아래 본문 크기 기울임 필자 줄(실제 서체 이름), 7.5pt 미만 글. 같은 줄 소문자 항목 부호("n.") + 굵은 도입문은 문단으로, 다른 서체로 떨어진 절 번호·소문자로 꺾인 둘째 줄·"&" 이음 줄은 제목에 합친다. 번호가 이어지는 목록 줄(`listLines`: "1."·"가."·"제1조" 는 셋 이상, ①·1)·(가) 는 둘 이상. 줄 사이가 멀거나 왼쪽 끝이 어긋나면 빈 서식의 항목 제목이라 둔다), 서로 다른 제목이 셋 이상인 쪽의 차례 줄, 그 쪽 본문과 서체·크기가 같고 문장으로 끝난 줄도 본문으로 되돌린다. 하위 항목 부호(ㅇ·○·◦·•·※·☞·*·- 등, `LOWER_ITEM`)로 시작하고 글자 크기가 본문의 1.25배 이하인 줄도 본문이다(본문 크기는 문서와 그 쪽에서 글자 수가 가장 많은 크기 가운데 큰 쪽) |
| `src/pdf/paragraph-lines.ts` | 줄 → 문단 결합(page-blocks 에서 분리), drop cap 소속을 결합 전에 적용 |
| `src/pdf/page-grid-blocks.ts` · `page-table-blocks.ts` · `page-fallback.ts` | page-blocks 에서 나눔(page-blocks.ts 가 다시 내보냄): 선·클립 격자가 있는 쪽의 블록 만들기(`extractBlocksWithGrids`) · 표 블록 도우미(클러스터 표·차트 블록, 이웃 표 합치기, 문단 번호) · 선 정보 없는 쪽의 XY-Cut fallback |
| `src/pdf/ruled-columns.ts` | 선으로 나눈 두 단. 글이 대부분 표 안에 있는 두 단 사이의 긴 세로선 `findRuledColumnDivider`, 쪽 가운데에 그은 단 구분선 `drawnColumnDivider`(폭 40~60% 자리·쪽 높이 절반 이상·가로지르는 가로선 없음·위아래 끝이 같은 다른 세로선 없음·양쪽에 글이나 상자 셋 이상)와 `splitAtDivider`(선 위 머리글·왼쪽 단·오른쪽 단·선 아래 꼬리글 차례). 글자 PDF 와 OCR 쪽이 같이 쓴다(page-blocks·page-grid-blocks) |
| `src/pdf/box-order.ts` | 상자가 놓인 쪽의 읽는 순서(page-grid-blocks 가 씀): 상자 위에서 시작해 옆이나 밑까지 이어지는 글 묶음을 상자 자리에서 나누기(`splitUnderBoxes`), 같은 높이에 나란한 단위를 왼쪽부터(`leftFirst`, 맨 위 높이 차 10pt 까지) |
| `src/pdf/equation-runs.ts` | 한컴 수식 글꼴(HyhwpEQ) 글 → `$…$`: U+E0xx 코드 해독표(숫자 E034~E03D·이탤릭 a~z E0E5~·A~Z E000~·그리스 E09D~·기호), 가까운 수식 글자 union-find 묶음(분수 막대는 가로로 늘려 찍어 글자 크기가 막대 길이만큼 커지므로 크기 판단에서 뺌), 막대 위·아래 `\frac`, √+윗줄 `\sqrt`, 첨자 `^{}`·`_{}`. parser 가 리터럴 `$` 이스케이프 뒤에 부른다 |
| `src/pdf/tracked-text.ts` | 자간 벌린 라틴 글 `restoreTrackedSpacing`: 글자마다 공백이 든 글 조각("E M A I L", pdf.js 와 같은 조각 규칙)을 같은 글꼴 글리프 흐름의 진짜 공백으로 다시 짠다(normalizeItems 전, 한글 균등배분 제외, 흐름이 어긋나는 글꼴은 건너뜀) |
| `src/pdf/vertical-text.ts` | 세로쓰기 글상자 `joinVerticalColumns`: 한 글자씩 쌓은 기둥(글자 높이 1~2배 간격, 네 자 이상) 둘 이상이 윗머리를 맞춰 오른쪽→왼쪽으로 늘어서고, 기둥 안 간격 중앙값이 기둥 사이×0.8·글자 높이×1.15 이하, 기둥 절반 이상에 낱말 틈이 있을 때 기둥마다 한 줄 아이템으로 바꿔 영역 안에 위→아래로 놓는다. 세로 구두점(、。)은 왼쪽 기둥에. 표 칸에 쌓인 지역명·직위 열은 간격 조건에서 빠진다 |
| `src/html-tables.ts` | `htmlTables` 옵션 후처리 `toHtmlTables`: 파이프 표를 HTML 표로(Markdown 이스케이프 해제·HTML 이스케이프, `<br>`·`<u>`·`<img>` 보존), 모든 표를 태그마다 한 줄씩 들여쓰기(prettify 모양, 빈 줄 없음). `parse()` 가 plain 뒤에 markdown·pages[].markdown 에 적용 |
| `src/plain-markdown.ts` | `plain` 옵션 후처리 `toPlainMarkdown`: 그림 자리 표시·칸 안 `<img>`·링크 URL(글만 남김)·`<u>`·`**` 를 걷는다(여는 표지마다 줄 끝까지 다시 훑지 않게 한 번 훑기). `parse()` 가 markdown 과 pages[].markdown 에 적용 |
| `src/spaced-labels.ts` | `joinSpacedLabels` 옵션 후처리: 폭을 맞추려고 한 글자씩 띄어 친 이름표를 표 칸 전부·줄 머리 + 쌍점 두 자리에서만 붙인다. 형식마다 따로 붙이면 같은 문서의 HWPX 글과 PDF 글이 어긋나므로 마크다운 한 곳에서 한다. `parse()` 가 plain 뒤, htmlTables 앞에 markdown·pages[].markdown 에 적용 |
| `src/invisible-text.ts` · `src/{hwpx,hwp5,docx,pdf,xlsx,xls}/invisible.ts` | 보이지 않게 적힌 글 알림(흰 바탕의 흰 글자·3pt 미만, PDF 는 그리지 않는 글자, 엑셀은 숨긴 시트·행·열까지): 형식별 모듈이 글자 모양으로 후보를 가리고 글에 가장 가까운 바탕(문단·칸·표 영역·표·글상자·쪽)을 본 뒤 문단마다 `noteInvisible` 로 모은다. PDF 는 사건열에서 줄마다 자리와 함께 모으고, 흰 글자(엔진이 글자 사건에 5 로 적는다)는 줄을 고르게 나눈 아홉 자리 가운데 흰색이 아닌 칠 위에 놓인 자리가 넷 미만일 때만 남기고(로고 그림 바로 뒤에 이어 쓴 글은 첫 자리가 그림 끝에 닿는다), 그림자·윤곽선 제목의 흰 겹·쪽 밖 글·양식 글꼴 조각·그림 위의 OCR 글 층은 뺀다. 엑셀은 칸을 읽으면서 안 보이는 서식의 칸만 표시하고(`markCell`) 시트마다 `invisibleCells` 가 이어진 칸을 한 곳으로 묶는다. XLS 는 서식 읽기(`xls/invisible.ts`)만 다르고 나머지는 XLSX 와 같다. `reportInvisible` 이 문단 글(PDF 는 자리)로 블록을 찾아 `IRBlock.invisibleText` 와 `INVISIBLE_TEXT` 경고를 낸다. 후보 글자 모양이 없는 문서는 아무것도 모으지 않는다 |
| `src/script-tags.ts` | 첨자 표지 공용: `wrapScript`·`tidyScriptTags`(이웃 합치기·공백 밖으로)·`plainScripts`(`plain` 의 `10^4`·`H_2O`)·`stripScriptTags`(`scriptTags` 끔: 마크다운·IR 글에서 태그만 걷음. PDF 기본값은 걷으면 옆의 수가 다른 값이 되는 첨자를 남긴다: "1,172<sup>50%</sup>" → "1,17250%", "10<sup>-3</sup>" → "10-3", "(<sup>’27</sup>1,889억원)" → "(’271,889억원)"). HWPX `hh:supscript`·HWP5 CharShape bit 15·16·DOCX `w:vertAlign`·PPTX `baseline`·PPT 글자 run 의 position·PDF 기하가 이 태그를 낸다 |
| `src/pdf/occluded-text.ts` | 가려진 글: 연산자 목록에서 불투명 사각형 채움마다 그때까지 찍은 글자 수·영역을 기록하고, 텍스트 아이템을 같은 글자 흐름으로 짚어 뒤에 칠한 사각형 안에 드는 아이템을 뺀다(ODL 079·080 쪽 배경 아래 머리글). 반투명·혼합 모드·사각형 아닌 클립은 판단 안 함, 흐름이 어긋나면 그 뒤는 손대지 않음. `re` 로 그린 사각형 경로만(`hayro-ops.ts`) |
| `src/pdf/glyph-names.ts` | ToUnicode 없이 /Differences 글리프 이름만 둔 글꼴(옛 숫자 `seven.oldstyle`·작은 대문자 `c.sc`·합자 `f_l`)을 AGL 규칙으로 글자 복원 — 제어 문자로 나오는 코드를 되살린다(ToUnicode 가 U+FFFD 로 매긴 코드 포함). TeX CM 수식 글꼴을 라틴-1 이름으로 다시 매긴 하위 글꼴(TeXCMMathsSymbols thorn=+·onequarter==·eth=(·C0=−, Italic 0x3D=/)은 원래 기호로. 글꼴의 /Differences 는 `hayroFontInfo` 가 준다. `restoreNamedGlyphs` 는 normalizeItems 전에 연산자 목록 showText 글리프(originalCharCode)를 글꼴마다 텍스트 아이템 글자에 맞춰 짚어, 공백·빈 글로 사라지는 코드(9 `nine.oldstyle`·129 `F.a`, ODL 005·006)와 ToUnicode 가 소문자로 매긴 작은 대문자(`h.smcp`, ODL 001~015)를 되살린다 — 맞춤이 어긋난 글꼴은 손대지 않음(코퍼스 PDF 1,911건 중 대상 글꼴 2건·출력 변화 0) |
| `src/pdf/broken-text.ts` | 텍스트층이 대부분 멀쩡한 쪽에서 유니코드를 모르는 글자가 든 조각만 OCR 로 읽어 채운다(`ocr: true`·OcrProvider). 앞뒤 글자가 맞고 같은 폰트의 같은 글자 코드가 같은 글자로 읽힐 때만 쓴다(조각 전체가 깨졌으면 맞춰 볼 글자가 없어 확신도만 본다). 쪽 판정은 채우지 않고 한 번 더 읽은 값을 쓰고(깨진 글자가 있는 문서만), 쪽 전체를 OCR 로 읽을 쪽은 채우지 않는다. 문서마다 `BrokenTextFiller` 하나가 호출 수를 세고 쪽마다 경고를 모은다 |
| `src/xlsx/parser.ts` | XLSX(ZIP+XML) 파싱, 공유 문자열/병합 셀 처리 |
| `src/xlsx/sheet-blocks.ts` | XLSX·XLS 공용 시트 → 표: 글 있는 행·열만 펼침(빈 행·열 제외·병합은 남은 행·열로 축소, #91), 열 수에 따른 칸 예산·절단 경고. 겹친 병합은 먼저 나온 병합이 칸을 갖는다(머리가 덮인 병합은 버리고 걸치는 병합은 줄여 칸마다 한 번만 표시). 시트 수 상한(`MAX_SHEETS` 100)과 그 경고 문구도 여기 한 곳 |
| `src/xlsx/sheet-charts.ts` | XLSX 시트의 차트·SmartArt: 시트 → 그리기 파트 → 차트·데이터 파트 관계를 따라 시트 표 뒤에 표·목록 블록. 도형 글과 그림(xdr:pic, `xlsxImages` 일 때만)은 그리기 파트를 한 번 걸어 놓인 차례대로(`sheetDrawingItems`). 바깥 관계(TargetMode="External")·r:link 그림은 part 없는 그림(링크) |
| `src/xlsx/chart-ranges.ts` | 값이 저장되지 않은 XLSX 차트의 수식(c:f·cx:f)이 가리키는 시트 칸 읽기 `ChartRanges`(`charts` 일 때만): 정의된 이름(`_xlchart.v1.N` 등)과 떨어진 영역 여럿을 풀고, 시트마다 필요한 마지막 행까지 한 번 읽는다. 여러 단 항목은 값의 점 수와 맞는 쪽을 점으로 본다. 다른 통합 문서·`#REF!`·함수 수식은 풀지 않고 PARTIAL_PARSE 로 알린다. 읽은 칸 수와 글자 수는 통합 문서의 차트 예산(`SheetTextBudget.chartLeft`)에서 뺀다 |
| `src/xlsx/sheet-pictures.ts` | XLSX 그림 파트 → 파일 이름(`XlsxImages`): 파트마다 한 번 풀고 놓인 차례대로 번호, 쓸 수 없는 파트와 패키지 밖 링크 그림은 번호 없이 SKIPPED_IMAGE(링크는 주소를 적지 않음). 형식 가리기는 ODT 와 같은 `toPicture` |
| `src/xlsx/cell-pictures.ts` | XLSX 칸 안 그림(`xlsxImages` 일 때만): 칸 vm → `metadata.xml` → 리치 값(`richData/rdrichvalue.xml`·`rdrichvaluestructure.xml`)의 그림 키 → `richValueRel.xml`·`rdRichValueWebImage.xml` 관계 → 그림 파트. 그림이 아닌 리치 값은 건드리지 않음 |
| `src/xls/pictures.ts` | XLS 그림(`xlsxImages` 일 때만): Globals 의 MsoDrawingGroup(+Continue) = OfficeArtDggContainer 의 BStore(`bstoreBlips`, FBSE 뒤가 BLIP 레코드일 때만 embeddedBlip), 시트의 MsoDrawing(+Continue)을 이은 OfficeArtDgContainer 의 그림 도형(주 속성표 pib)을 그리는 차례대로. Obj·TxO 뒤 도형이 Continue 로 오는 파일도 있어(`sheetDrawing`) TxO 몫 Continue(글 cchText 자·서식 cbRuns 바이트)를 빼고 OfficeArt 머리로 시작하는 Continue 를 합친다. 그릇이 잘렸으면 PARTIAL_PARSE. pib → BLIP 풀기·번호·바이트 상한은 `ppt/pictures.ts` 와 같은 것. 그리기 레코드 걷기는 통합 문서 하나에 예산 하나. HWP 안 엑셀 개체로 읽을 때(`parseXlsDocumentSync` 의 pictures 끔)는 내지 않는다 |
| `src/docx/parser.ts` | DOCX(ZIP+XML) 파싱, 스타일/번호매기기/각주 처리 |
| `src/docx/page-breaks.ts` | Word 조판 쪽 표지(w:lastRenderedPageBreak) 세기, 쪽을 넘는 문단·표 칸·하위 목록을 쪽별 마크다운(pages)에서 쪽마다 가르기 |
| `src/pptx/parser.ts` | PPTX(ZIP+XML) 파싱 — sldIdLst 발표 순서, 슬라이드 = 쪽(pageNumber·pageMode layout), 도형은 기본 XML 저장 순서이고 `pptxOrder: "position"` 이면 화면 위치 읽는 순서(제목 개체 틀 먼저, 그룹·mc:AlternateContent 는 한 덩어리, 위치 없는 개체 틀은 레이아웃·마스터에서 물려받고, 재귀 XY 자르기: 자를 자리가 여럿이면 저장 순서를 덜 흩뜨리는 곳, 못 자르거나 위치를 모르면 저장 순서, `layoutTables: "keep"` 은 저장 순서, 문서 하나에 자르기 예산), 개체 틀별 헤딩/목록/문단, a:tbl 병합(hMerge·vMerge 연속 칸 제외 + colAddr/rowAddr 직접 배치), 발표자 노트 quote 문단, 구역(p14:sectionLst) 이름 1단 헤딩(슬라이드 든 구역 2개 이상일 때), 숨긴 슬라이드 제외 |
| `src/pptx/comments.ts` | PPTX 슬라이드 메모 → `MemoNote`: 옛 `p:cmLst`(작성자 commentAuthors, 붙은 글 = 슬라이드 제목)·새 [MS-PPTX] `p188:cmLst`(작성자 authors 파트, 붙은 곳 = `ac:txMkLst` 글 범위 cp·len / `ac:deMkLst` 도형 글 / 그 밖 슬라이드 제목, 답글은 원 메모 다음에 따로). 블록 순번은 그 슬라이드 블록 안에서 찾고 못 찾으면 슬라이드 첫 블록 |
| `src/ppt/parser.ts` · `edits.ts` · `text-styles.ts` · `record.ts` · `order.ts` · `ole.ts` | PPT(PowerPoint 97-2003, OLE2) 파싱: [MS-PPT] 2.1.2 순서대로 Current User → 편집 사슬(UserEditAtom, 오프셋이 줄어야만 이음) → persist 표(`edits.ts`) → DocumentContainer → 슬라이드·노트 목록. 슬라이드 글은 그림(OfficeArt) 도형을 그리는 순서로 걷고(`pptxOrder: "position"` 이면 겹마다 ClientAnchor·ChildAnchor 자리로 PPTX 의 `xyCut` 을 같이 쓴다, `order.ts`), 엑셀 개체는 `charts` 일 때 도형 ExObjRefAtom → ExOleEmbedContainer 의 ExOleObjAtom → persist 표의 ExOleObjStg(무압축·zlib) 저장소 Workbook 을 HWP 엑셀 개체와 같은 시트 표로(`ole.ts`: 저장소 자리마다 한 번 읽고, 읽은 저장소 바이트는 문서 64MB 합계, 낼 때마다 본문 글자 예산에 센다. 링크 개체는 읽지 않는다), 개체 틀 글은 OutlineTextRefAtom 이 슬라이드 목록 글을 가리킨다. 노트는 NotesAtom.slideIdRef 로 잇는다. 글머리·수준(`text-styles.ts`)은 글 뒤 StyleTextPropAtom 의 문단 run, 정하지 않은 글머리는 SlideAtom.masterIdRef → 마스터 목록 → (제목 마스터면 그 주 마스터) → TextMasterStyleAtom(글 종류·수준별) → 문서 기본(DocumentTextInfoContainer). 자동 번호는 PP9 확장 StyleTextProp9Atom(글상자 = 도형 꼬리표 "___PPT9", 개체 틀 글 = 문서 꼬리표 OutlineTextProps9 의 슬라이드·글 번호)을 글자 run 의 pp9rt 묶음으로 문단에 붙이고, 글머리가 켜진 문단만 번호 목록. 글자 run 의 position 은 위·아래첨자, symbolFontRef(없으면 fontRef)가 Symbol 이면 U+F0xx 를 Symbol 글꼴표(`docx/symbol-font.ts`)로. 글상자 없는 워드아트는 속성표 gtextUNICODE. 날짜·쪽 번호·바닥글 도형은 PlaceholderAtom 이나 RoundTripHFPlaceholder12Atom 으로 알아보고 버리며, 글 속 쪽 번호 자리(SlideNumberMCAtom 이 가리키는 "*")는 슬라이드 번호로. 그림(`src/ppt/pictures.ts`)은 도형 속성표의 pib → 문서 BStore(DrawingGroup → OfficeArtDggContainer) 항목 → FBSE 안 BLIP(embeddedBlip 이 있으면 foDelay 는 무시, [MS-ODRAW] 2.2.32) 또는 Pictures 스트림(foDelay), 메타파일은 cbSize·문서 128MB 예산 안에서 DEFLATE 를 풀고 DIB 에는 BMP 파일 머리를 붙인다. 그림 설명(imageAlt)은 주·제3 속성표의 wzDescription(복합 속성 글은 항목 배열 뒤 차례대로). 글 링크는 글 뒤 MouseClickInteractiveInfoContainer(InteractiveInfoAtom 이 주소 열기면 exHyperlinkIdRef)와 바로 뒤 TextInteractiveInfoAtom 의 글 범위 짝, 주소는 문서 ExObjListContainer 의 ExHyperlinkContainer TargetAtom(sanitizeHref). 표는 그룹의 첫 도형(그룹 자신) 주·제3 속성표에 tableProperties(0x039F) fIsTable 이 선 그룹: 칸 = OfficeArtChildAnchor 가 있는 선 아닌 도형, 칸 모서리 x·y 로 격자를 짓고 여러 격자 칸을 덮는 사각형은 병합(buildTable·표 칸 예산은 PPTX 와 같음). 슬라이드 메모는 슬라이드 꼬리표 "___PPT10"(SlideProgTagsContainer → PP10SlideBinaryTagExtension)의 Comment10Container 마다 작성자(CString 0)·글(CString 1)·시각(Comment10Atom SYSTEMTIME), 붙은 글은 PPTX 옛 메모처럼 슬라이드 제목(locateMemoBlocks·메모 예산은 PPTX 와 같음). 출력 꼴은 PPTX 와 같고(`pushParagraphs`·`notesBody` 공유), 레코드 수·그릇 깊이·편집 사슬·persist 항목·슬라이드 수·글자 수 상한이 있다 |
| `src/table/builder.ts` · `markdown.ts` · `md-escape.ts` | 2-pass 그리드 테이블 빌더 · IRBlock[] → 마크다운 변환 · 출력 글 이스케이프(builder.ts 가 셋 다 다시 내보냄), `escapeHtmlCellText`로 HTML 칸 원문 이스케이프. 캡션 안 표(`captionBlocks`)는 `captionToMarkdown`/`captionToHtml` 이 표로 낸다. 문서 표 칸 예산 `claimTableCells`·`tableBudgetWarning`(HWP3·HWP5·HWPX 공용, 아래 설계 결정) |
| `src/table/gfm-protect.ts` | `escapeGfm` 이 이스케이프하지 않는 스팬(그림 참조·안전 스킴 링크 주소·수식·맨 http 주소) 찾기를 한 번 훑기로. 종전 정규식 하나와 같은 자리·같은 고르기 차례, 꼬리 끝은 `utils.stopFinder` 가 앞선 답을 이어 쓴다 |
| `src/table/layout-frames.ts` | 보이지 않는 틀 표 풀기 `unframeLayoutTables`(v4.17.0, `layoutTables` 기본 visual): 파서가 칸마다 단 보이는 변(`CELL_EDGES`: HWPX borderFill·HWP5 BORDER_FILL·한컴 PDF 칸 클립 격자의 실제 획)으로 ① 위아래 두 칸 사이 가로선만 보이는 짧은 한 줄 칸 쌍을 `$\frac{}{}$` 로 합치고(표 온 폭 두 칸은 2×1 표만) ② 세로선이 보이는 행·온 폭 가로선 사이 칸 둘 이상인 행을 표 띠로 남겨 새 표로 다시 짠다(안 쓰는 격자선·선 밖 빈 칸·빈 여백 행·후행 빈 열 접기). 나머지 행은 문단, 칸 안 표는 재귀. 곁정보 없는 표는 그대로. 그림 칸은 `CONTENT_CELLS`(PDF). 후행 빈 열은 열마다 시작 칸 수를 한 번 세고 오른쪽 끝에서 한 번 훑어 접는다. 칸 여럿인 글 행은 칸 글을 공백 하나로 잇고 이은 칸 글을 `JOINED_CELL_TEXTS`(builder, 공개 IR 밖)에 둔다: 마크다운 균등배분 접기는 문단 통째로 판정하되 칸 사이 공백은 남긴다 |
| `src/render/svg-render.ts` | 레이아웃 보존 렌더: HWPX 조판 캐시(lineseg·cellAddr·pos)를 SVG 절대배치로. 문단·표·이미지·도형 region 기록 + `<g data-kordoc-*>` 래퍼. 포맷 무관 단계 `renderSectionRoots`(구역 DOM→페이지 버퍼)·`assemblePageSvgs`(페이지별 standalone SVG) 를 HWPX·HWP5 어댑터가 공유 (#75). HWPX 파트는 `HwpxPartReader` 로 읽는다(HWPX ZIP 또는 묶지 않은 HWP 변환본) |
| `src/render/svg-section.ts` · `page-decor.ts` · `svg-objects.ts` | 구역 하나 → 쪽 버퍼(쪽 나눔 프리패스·본문·바탕쪽·머리말·각주·미주) · 쪽 테두리·배경·단 구분선·쪽 번호 · 표·그림 그리기(`drawTable`·`drawPic`, 쪽을 넘는 표의 쪽 계산 `tableContPages`) |
| `src/render/page-images.ts` | 쪽 SVG 에 싣는 그림. 조판 장면은 그림을 압축된 채로 들고(`PackedImage`, src/image/packed.ts), 출력 하나(쪽 하나·고른 쪽 전부·함께 싣는 defs·래스터할 쪽)를 조립할 때 그 출력이 쓰는 그림만 푼다(`PageImages`). 상한은 한 장을 푼 크기 200MB·출력에 싣는 파일 합 128MB·푸는 양 합 1GB 이고, 넘은 그림은 회색 상자로 두고 경고한다. 256KB 넘는 BMP 는 PNG(`bmpRowsToPng`, src/image/bmp-png.ts), WMF 는 SVG 로 바꿔 싣는다 |
| `src/render/chart-objects.ts` · `src/image/ole-picture.ts` | 본문 차트·OLE 개체를 쪽에 그린다. 한글이 저장한 개체에는 한글이 마지막으로 그린 모습(WMF·EMF·비트맵)이 `\x02OlePresNNN` 스트림으로 들어 있어 그것을 그림 틀로 싣는다(`olePicture`, [MS-OLEDS] 2.3.4). `ChartPictures` 는 구역 DOM 의 차트 `hp:switch` 를 새 갈래 내용으로 풀고 옛 갈래의 OLE 참조를 옮겨 적는다. OLE 이 없는 차트와 차트 파트만 고친 문서는 차트 자료로 그린다(`chartDataSvg`). 그린 글과 읽은 XML 은 합 3,200만 자까지 |
| `src/render/image-clip.ts` | 기준 크기(`imgDim`)가 없는 그림의 자르기 상자를 재는 공간 `imageClipSpace`: 래스터 그림은 화소 하나 = 75 HWPUNIT(파일에 적힌 해상도는 보지 않는다), WMF 는 제 크기나 15000 × 15000(`wmfClipSpace`). 크기를 알 만큼만 푼다 |
| `src/render/para-model.ts` | 렌더 문단 모델(슬롯 스트림: 글자·필러·탭)·탭 정지점(`tabAdvance`: autoTabLeft 첫 줄 = 내어쓰기, 기본 40pt)·표 실효 높이. svg-render·reflow 공유(그리기 코드 비의존) |
| `src/render/scene.ts` | RenderScene 계약 — 1-based 페이지·페이지 로컬 pt bbox·결정적 region id(`table-000017`)·다중 페이지 조각·parentId·sourceId |
| `src/render/document.ts` | 통합 렌더 API `renderDocument`/`renderDocumentToScene` — 포맷 감지(hwpx→svg-render / hwp→hwp5-scene)→페이지 선택→svg/html/png/jpeg/pdf 자산 |
| `src/render/page-probe.ts` · `src/hwpx/page-reflow-fallback.ts` · `src/hwp5/page-reflow-fallback.ts` · `src/reflow-notices.ts` | 줄 캐시 없는 HWP·HWPX 의 쪽(`reflowPages`): 렌더러가 문단 줄·개체를 그린 쪽을 `PageProbe` 가 모으고, 파서가 그 기록을 제 문단·레코드 자리로 옮겨 한 번 더 읽는다. 500쪽·15초 상한. 안 준 기본 경로는 글 40만 자나 문단과 표 칸 50,000개(`MAX_AUTO_REFLOW`)를 넘으면 다시 짜지 않는다: HWPX 는 렌더러가 구역을 읽을 때, HWP 는 HWPX 로 바꾸기 전에 레코드로(`hwp5ProbeSize`) 구한다. 경고 문구는 `reflow-notices.ts` |
| `src/render/hwp5-scene.ts` | HWP5 렌더 어댑터 (#75 Task 7) — BodyText 레코드(LINE_SEG·CTRL/TABLE/LIST_HEADER·SHAPE_COMPONENT/PICTURE)를 HWPX 동형 section DOM 으로 합성해 공용 렌더러(`renderSectionRoots`/`assemblePageSvgs`)에 전달. 레코드 오프셋 실측은 헤더 주석 |
| `src/render/emf-svg.ts` · `emf-plus.ts` · `emf-canvas.ts` · `src/image/emf.ts` | EMF 그림(따로 든 것, WMF 주석에 나눠 든 원본) → SVG 글(`metafileEmfSvg`, [MS-EMF] 레코드). `imageDataUri` 가 WMF 길보다 먼저 부른다. WMF 에 든 EMF 는 조각을 잇지 못하거나(조각 수·크기·검사합) 그리지 못하는 부분이 있으면 겉 WMF 를 그리고, 따로 든 EMF 는 그 부분만 빼고 경고한다. EMF+ 가 함께 적힌(dual) 그림은 EMF 레코드로 그리고 PNG·JPEG·아이콘만 EMF+ 원본으로 바꾼다. EMF+ 만 든 EMF 는 빼고 경고한다. 상한은 WMF 와 같은 크기를 따로 쓴다(`WmfBudget.emf`): 넘어도 겉 WMF 와 뒤 WMF 는 그린다 |
| `src/render/equation-svg.ts` · `equation-tokens.ts` · `equation-parse.ts` · `equation-box.ts` · `equation-grid.ts` · `equation-symbols.ts` · `equation-paths.ts` | 한글 수식 스크립트 → SVG(`equationSvg`). LaTeX 를 거치지 않고 스크립트를 구문 나무로 읽어(`parseEquation`) 가운데 선 위와 아래의 높이를 따로 갖는 상자로 조판하고(`layout`, 행렬·CASES 는 `gridBox`) 저장된 상자(`hp:sz`·`baseLine`)에 놓는다. 글자는 자리를 하나씩 정한 `tspan`, 큰 괄호·근호·적분·화살표는 직접 그린 길이다. 저장된 상자가 식보다 좁으면 줄 끝에서는 제 폭으로, 뒤에 글이 이어지면 상자 안에 줄여 그린다. `version` 이 빈 옛 수식은 글자 폭과 간격이 다르고 저장된 폭에 맞춰 펼친다. 스크립트 2만 자, 묶음 깊이 48, 남은 그리기 몫의 1/256 가운데 하나를 넘으면 한 줄 글(`equation-text.ts`)로 그린다 |
| `src/hwp5/table-ids.ts` | HWP5 표 순번 `t{N}` 프리패스 — 파서 `IRTable.sourceId` 와 렌더 `RenderRegion.sourceId` 공용 키 |
| `src/render/html.ts` · `pdf.ts` · `regions.ts` | 레이아웃 HTML(`.kordoc-page[data-page]`+인쇄 CSS) · HTML→PDF(puppeteer-core optional) · region crop(`cropRect` bbox×실배율, `extractRenderedRegions`) |
| `src/table/classifier.ts` · `analyze.ts` · `visual.ts` | 표 분류(의미/비표/불확실 휴리스틱, 키워드는 구조 증거 게이트) · opt-in 트리 배선+표현 정책 · 분류↔렌더 region 조인(HWPX `hp:tbl id`·HWP5 `t{N}`)·`extractTables` (#76). 한 id 를 여러 표가 쓰면 같은 id 안에서 나온 차례로 짝짓고(파서·렌더 모두 문서 순서), 조각은 짝지은 region id 로 붙인다. 렌더 여부는 파서가 정한 형식(`fileType`)으로 가른다 |
| `src/render/layout.ts` | 렌더 순수 계산 — uint32 음수(toInt32), 표 열 경계 전파 솔버, 행 높이(max+콘텐츠 성장) |
| `src/render/head-styles.ts` | 렌더용 header.xml 스타일 — charPr(크기·굵기·색·장평·자간)/paraPr 정렬/borderFill |
| `src/diff/compare.ts` · `align.ts` · `text-diff.ts` · `excerpt.ts` | 문서 비교 (블록 단위 diff). `excerpt.ts` 는 CLI·MCP 가 바뀐 자리를 글로 보이는 도우미. 정규화 글(표는 차원과 칸마다 글)이 같은 블록을 Myers 로 기준점 삼고(편집 거리 2,000 초과면 양쪽에 한 번씩만 나오는 글의 LIS 로 나눠 다시), 기준점 사이 구간만 유사도로 짝짓는다(구간 쌍 25만 초과면 비례 대각선 둘레 창, 모든 구간의 대각선부터 한 겹씩 함께 넓힌다). 짝 고르기는 짝 수 다음 유사도 합 최대(펜윅 트리). 쌍 유사도는 길이 차·글자 구성 상한으로 거른 뒤 비트 병렬 Levenshtein, 비교 한 번에 거르기·유사도 계산 예산(약 1초)을 두고 넘으면 더 넓히지 않는다(남은 블록은 삭제+추가). unchanged 는 글이 같은 짝뿐. 표 칸 diff 는 같은 방식으로 행부터 맞춘다. 메모·숨은 설명은 본문과 따로 짝지어 본문 diffs 뒤에 `source` 를 달아 낸다 |
| `src/form/recognize.ts` | 양식 서식 레이블-값 쌍 추출, 라벨 셀 판별 |
| `src/form/process-chart.ts` | 처리 절차 그림 행 `processChartRows`("처리절차" 제목 행부터 표 끝, 제목이 없으면 상자 사이 화살표 행 구역): 칸 찾기·두 채우기 경로 모두 건너뛴다 |
| `src/form/match.ts` | 양식 필드 매칭 공용 유틸 (정규화, 접두사 매칭). 접두사 매칭은 이름이 꼭 같은 칸이 문서에 없는 키만. 칸 이름 `labelNames` 는 끝 괄호 설명과 괄호 빈칸, 앞의 항목 번호("③ 주 소")를 뺀 이름도 같은 이름으로 본다 |
| `src/form/cell-patterns.ts` | 칸 안 패턴 `fillInCellPatterns`(괄호 빈칸 "일반(  )통"과 고르기 표지)과 고르기 표지 `checkMarks`(표 밖 줄도 쓴다). 네모가 이름 앞에 있는지 뒤에 있는지는 줄이나 괄호 묶음마다 정한다 |
| `src/form/paren-blank.ts` | 괄호 빈칸("주소⏎(전화번호 :    )") 읽기 `parenBlanks`: 괄호 안 이름마다 값 자리. 이름표 판정에는 괄호 빈칸을 뺀 글(`withoutParenBlanks`)을 쓴다 (인식·두 채우기 경로 공용) |
| `src/form/keep.ts` | 값 칸을 덮지 않을 자리 `keepReason`(앞부분만 같은 칸의 글·다른 칸의 이름·묶음 머리·안내 글 ※·고르기 칸·빈 이름표나 서명란이 든 여러 줄 칸)과 경고 `settleKept`. 옆에 값 칸이 없는 이름표는 칸 안 이름 뒤가 값 자리인지(`canFillInLabel`·`nameLine`·`isStackedName`), 괄호 빈칸에 어느 키를 적을지(`BlankPicker`)도 여기서 정한다. 이미 있던 글을 바꿨으면 그 글을 기록에 남기고(`noteReplaced` → `filled[].replaced`) 한 줄로 알린다(`replacedNote`) (두 채우기 경로 공용) |
| `src/form/filler.ts` · `ir-text.ts` | IRBlock[] 기반 양식 필드 값 채우기. 렌더는 강조 조각이 든 문단에 `spans`, 그림·강조·중첩 표가 든 칸에 `cell.blocks` 를 쓰므로 글을 바꿀 때 셋을 함께 맞춘다 |
| `src/form/seal.ts` · `seal-spot.ts` · `memo.ts` | 도장(글 앞 부유 그림)·메모(MEMO 필드). 앵커는 둘 다 `paraTCharMap` 표시값(한컴 PUA 기호 "(인)" 을 편 글)에서 문서 순서로 찾아 등장 순번이 파싱 출력과 같다. 도장 자리는 `seal-spot.ts` 가 잰다: 도장을 오프셋 0 으로 넣은 문서를 미리보기로 조판해 앵커가 그려진 자리와 도장 기준점(그림이 든 줄 위, 칸 안이면 표가 든 본문 줄 위와 본문 왼쪽)의 차이를 오프셋으로 적는다(음수는 부호 없는 32비트). 표가 쪽을 넘어 앵커가 표 시작과 다른 쪽이면 `flowWithText="1"` 로 칸 안에 두고 다시 잰다. 조판하지 못하면(15초·구역 XML 5천만 자 상한) 어림하고 경고: 본문 폭은 렌더(`readSectionGeom`)와 같은 규칙(landscape NARROWLY 면 폭·높이 바꿈, 제본 여백), 줄이 넘어가는 문단은 글자 폭으로 줄 나눔을 흉내 내 앵커 줄 안 자리(한글 줄 배치 캐시가 한 줄이면 한 줄, 세로는 캐시 vertpos 또는 줄 간격), 용지 오른쪽 끝 밖이면 안으로 당기고 경고. 크기 300mm·dx·dy ±1000mm 상한 |
| `src/hwpx/crypto.ts` · `lock.ts` | 암호 HWPX 읽기(제자리 복호)·열기 암호를 건 사본과 푼 사본(`lockHwpx`·`unlockHwpx`, CLI `lock`·`unlock`). 방식은 OpenDocument v1.2 암호화, 잠그는 파트는 한/글 저장본과 같다 |
| `src/form/filler-hwpx.ts` | HWPX XML 직접 조작으로 양식 채우기 (원본 서식 100% 보존) |
| `src/ocr/engine.ts` | 내장 텍스트 OCR 엔진 — PP-OCRv5 korean det(DBNet)+rec(CTC) ONNX 추론, 모델 선택마다 세션 하나(로컬 모델 파일은 읽은 바이트를 SHA-256 대조 뒤 그 바이트로 연다). `ocrChars` 의 글자 신뢰도·대안은 greedy 디코드(`ctcDecode`)가 같은 시점에서 함께 낸다 |
| `src/ocr/page-read.ts` | 쪽 하나를 읽는 본체 `PageRead`: 검출 상자를 줄 작업으로 가르고(`lineJobs`), 읽은 글을 고르고 되살리고, 버린 상자와 두 줄 상자를 다시 읽는다. 모델 호출은 엔진이 넘긴 함수 하나로만 한다 |
| `src/ocr/ort-pool.ts` · `mlx-worker.ts` | 모델 계산을 나눠 맡는 풀. CPU 워커 스레드, WebGPU 프로세스(Apple Silicon 기본), MLX 파이썬 프로세스(`KORDOC_MLX_PYTHON`, 본문은 `mlx-worker.ts` 의 글). GPU 확률은 끝자리가 CPU 와 달라서 글이 갈릴 수 있는 줄(1·2위가 붙음), 신뢰도가 문턱에 붙은 줄(`nearScore`), 붙은 비교를 만난 줄(`above`·`aboveMean` → `CloseCall`)은 CPU 로 다시 읽어 결과를 CPU 로만 읽은 것과 맞춘다. 처음 줄과 64줄마다 하나, 처음 쪽과 32쪽마다 한 쪽은 CPU 로도 재어 어긋나면 GPU 를 끈다. 검출은 오차를 재 본 입력 크기까지만 GPU 에 맡긴다(`gpuArea`). GPU 가 안 되거나 답이 없으면 까닭을 stderr 에 적고 MLX → WebGPU → CPU 차례로 넘어간다. CPU 워커는 여덟까지고 저마다 모델을 따로 올리므로, 다 쓴 출력 버퍼를 바로 풀고 메모리 아레나를 끈다 |
| `src/ocr/raster-ocr.ts` · `ocr-blocks.ts` | PDF 와 이미지가 함께 쓰는 층: 바로 세운 래스터 읽기(`readUpright`), 큰 검출·손글씨 rec 로 다시 읽을지 판정(`recognizeOcrPage`), GPU 오차로 갈릴 비교를 만났을 때 한도를 줄여 다시 정하기(`settled`), 옵션 → 설정 · 글줄 묶기와 블록 만들기(`groupOcrLines`, `ocrItemsToBlocks`) |
| `src/ocr/ocr-table-repair.ts` | OCR 표 고치기: 연락처 열·머리 칸·이름과 값 열·본문 행·쌓인 행 규칙 |
| `src/ocr/engine-params.ts` · `engine-decode.ts` · `row-marks.ts` · `number-reread.ts` · `engine-load.ts` | engine.ts 에서 나눔(engine.ts 가 공개 이름을 다시 내보냄): 결과 타입·조율 값·문턱값 · CTC 디코드(`ctcDecode`)·연결 성분 박스 · 줄과 행 가장자리 표지 · 숫자 다시 읽기 판정 · optional dependency·모델 파일 읽기 |
| `src/ocr/models.ts` | OCR 모델 스펙(HF 공식 변환본, SHA 핀. server det·v6 medium det·손글씨 rec 는 고를 때만 받는 선택 모델) + 모델 선택(`ocrDet`·`ocrRec`·`ocrRecDict`) + inference.yml 사전 파서. 준비(`ensureOcrModelsFor`)는 `formula/models.ts` `ensureCachedModels` 를 쓴다. `unreadyOcrModels` 는 받지 않고 SHA-256 까지 검증만(자동 OCR) |
| `src/ocr/fetch-gate.ts` | 문서 하나의 손글씨 rec 받기 `ModelFetchGate`: 모델 선택마다 문서에 한 번만 받아 보고 실패도 기억, 받기를 기다린 시간을 잰다. 쪽 제한 시간 `withPageTimeout` 은 그 시간을 빼고 잰다(PDF·멀티페이지 이미지·삽입 그림 OCR 이 문서마다 하나를 만든다). 쪽을 겹쳐 읽을 때는 `SharedClock` 이 쪽마다 제 몫의 시간만 센다 |
| `src/ocr/options.ts` | OCR 엔진 옵션 값 검증 — parse()·parse-worker 공용, 모델 모듈을 끌어오지 않는다 |
| `src/ocr/ctc-beam.ts` | `ocrLineCandidates`: rec 출력에 CTC prefix beam search 를 돌려 줄의 상위 읽기 후보와 확률을 낸다(빔 32·시점마다 상위 8 클래스). greedy 디코드·줄 글·`confidence` 는 그대로 |
| `src/ocr/page-images.ts` | `pageImages`: OCR 경로가 읽은 페이지 래스터를 PNG·무손실 WebP 로 모은다. 누적 128MB·래스터 픽셀 합계 10억 상한(렌더링·인코딩 전에 잡는다) |
| `src/ocr/pdf-ocr.ts` | PDF OCR 브릿지: pdfium 래스터 → 내장 엔진/사용자 프로바이더 → 블록 파이프라인 (좌표는 PDF pt 환산, **pdfium page.number 는 0-based, +1 환산 필수**). 벡터 글자 쪽(`vector_text`)은 기울기 보정 없이 그 쪽 실제 벡터 괘선으로 표 복원. `ocrLines` 쪽 줄은 블록과 함께 돌려준다(래스터 px). 자동 OCR 설정(`noFetch`)은 모델을 받지 않고 캐시 파일을 검증만 해 깨졌으면 "OCR 모델 캐시 손상" 으로 OCR 하지 않는다. 손글씨 다시 읽기는 검출 상자 0 인 쪽(`stats.detected`)을 건너뛰고, 큰 검출 다시 읽기는 det 긴 변 4096 안에서 |
| `src/ocr/ruling-lines.ts` | 래스터 괘선 감지 — 페이지 픽셀 이진화+런렝스로 표 수평/수직 선 추출 → 선 기반 표 파이프라인 공급 (오탐 방어 3겹: 최소길이 20pt·두께 상한 2.5pt·양측 잉크 포위 제외). 점선 괘선·채움 사각형 변(표 괘선에 맞물린 것만)·흐린 선(잉크 상한 205)·표 위아랫변의 기운 굵은 선(행 괘선 둘 이상과 양 끝이 같은 것만) |
| `src/ocr/embedded-image-ocr.ts` | HWP·HWPX 삽입 그림 속 글(#143): `ocr` 가 `true`·`"force"`·함수일 때만 그림 블록 뒤에 image-ocr 결과 블록을 넣음(장식 그림·WMF·EMF 건너뜀, 기본은 산출 불변). 같은 그림 바이트(SHA-256)는 한 번만 읽어 참조마다 사본을 넣고, 서로 다른 그림은 문서당 100개(`MAX_EMBEDDED_OCR_IMAGES`)까지, 넘으면 PARTIAL_PARSE |
| `src/pdf/formula/pipeline.ts` | 수식 OCR(MFD 검출 + MFR 인식). 세션 셋은 프로세스에서 함께 쓴다(`getFormulaPipeline`, 실패는 기억하지 않음), pdfium 은 `runOnBuffer` 마다 연다. 쪽은 2배율로 그리되 OCR 래스터 상한(`MAX_OCR_PIXELS`) 안으로 줄이고(`downscaled`), 건너뛴 쪽·영역은 `failures` 로 돌려 호출자가 PARTIAL_PARSE 경고로 낸다 |
| `src/pdf/formula/models.ts` | 모델 받기·검증(OCR·수식·개인정보 모델 공용). `ensureCachedModels`: 프로세스에서 SHA-256 을 확인한 파일(크기·수정 시각)은 다시 해시하지 않고, 같은 파일을 준비하는 호출은 진행 중인 일 하나를 같이 기다린다. 받기 실패는 KordocError "모델 받기 실패(사유)"(호스트 이름까지만, 전체 주소 없음), 받은 바이트 없이 60초면 끊는다 |
| `src/ocr/image-ocr.ts` | 이미지(PNG/JPG/WebP·TIFF·GIF·AVIF, BMP 는 kordoc 디코더, HEIC 는 libheif-js) 직접 입력 OCR — 멀티페이지 TIFF 는 페이지마다: sharp 디코딩 → 기울기 보정 → 내장 엔진 상시 적용 + 괘선 감지 (해상도는 메타데이터·쪽 비율로 추정, 없으면 216dpi) |
| `src/ocr/line-split.ts` | 검출 박스 픽셀 분석: 세로로 이어 붙은 키 큰 박스(세로쓰기 머리·균등배분 목차)를 행 밴드로 갈라 따로 인식, 잉크 경계(`inkBounds`)로 박스 좌표 조임. 목차 리더 점 무리(`leaderRuns`)·숫자 앞 △▲ 판정. 글리프 모양 판정(괄호 「」【】·따옴표 머리·원문자 고리·로마 숫자 세로 획·줄 머리 글머리 ◎●▪□)과 한 줄 박스에 걸린 이웃 줄 끝자락·상자 테두리(`edgeTrim` — 엔진이 그 부분을 배경으로 지운 crop 도 인식해 신뢰도 0.06 넘게 높을 때만 씀, 그림 영역 OCR 에선 끔) |
| `src/ocr/ink.ts` · `glyph-shapes.ts` · `checkbox-frames.ts` | line-split.ts 에서 나눔(line-split.ts 가 다시 내보냄): 박스 휘도·잉크 대비 통계·잉크 연결 성분 · 글리프 모양 판정 · 서식 체크 칸 |
| `src/ocr/glyph-restore.ts` | 인식 글자열 되살리기 배선(`restoreGlyphs` — CTC 글자와 1:1 배열 한 벌을 도는 단일 패스): 글자 자리(steps)를 박스 픽셀로 옮겨 line-split 모양 판정으로 [ ] → 「」【】, 곧은 따옴표 → ‘“(연도 생략·줄에 하나뿐인 자리만), 숫자 → ①~⑨, 두 글자 사이에서 빠진 · ▲ 「 」 □(`gapGlyphs`, 공백 자리 · 와 0 자리 □ 포함), I·Ⅱ → Ⅰ~Ⅲ(획 수)·"." 로 시작한 제목 줄 앞 로마 숫자, 서식 체크 칸(`checkboxFrames` — 가는 테두리 □·꺾쇠 [ ] 와 안의 표시)을 ☑·□·[√]·[] 로 |
| `src/ocr/fractions.ts` | 한 글자 크기의 분수(½·3/4): 얇은 가로줄의 위아래나 빗금의 양쪽에 키가 비슷한 조각 둘이 떨어져 있는 자리를 찾아(`fractionSpots`) 두 조각을 따로 읽고, 둘 다 한두 자리 수일 때만 "1/2" 로 적는다(`fractionText`). 잉크가 번져 두 수와 가로줄이 한 덩이로 맞닿은 자리(`joined`)는 가로줄이 두 수보다 넓고 두 수의 신뢰도가 0.9 이상일 때만 바꾼다(8·e 도 한 덩이이고 가운데 가로줄이 있다). 줄 인식기가 숫자·부호로 읽었거나 좁은 한글로 읽은 자리만 묻는다(`fractionAsks`) |
| `src/ocr/postprocess.ts` | OCR 문자열 후처리: 사전에 없는 공문서 기호 복원(○·△·곧은/굽은 따옴표·○○ 자리표시), 쉼표 숫자 붙임, 떠도는 리더 점 제거, 목차 한 줄 잇기(리더 양쪽·쪽번호 열 맞춤), "(cid:)"·배경 도안 환각 제거 |
| `src/ocr/crop.ts` | 인식 입력 준비: 밴드 서브 박스 좌표·라인 crop 리사이즈(회전 포함) |
| `src/ocr/deskew.ts` | 스캔 기울기 보정: 투영 프로파일 제곱합으로 각도 추정, PDF·이미지 경로 공통. 페이지를 겹치는 가로 띠로 나눠 띠마다 각을 재고, 위아래 각이 다르면(원근) 회전 대신 행마다 세로로 밀어 편다(`dewarp`). 눕힌 쪽은 `readUpright` 가 세운 뒤에 잰다 |
| `src/ocr/stamp.ts` | 붉은 도장(직인·간인): 붉은 덩어리의 크기·테두리·잉크 색으로 찾고(`findStamps`), 읽히는 붉은 글씨를 빼고(`readsAsText`. 7mm 넘는 글자뿐이면 읽은 줄이 도장 잉크를 거의 다 덮을 때만 글씨다), 도장 자리의 붉은 잉크를 종이 색으로 바꾼 래스터로 읽는다(`withoutStamps`). 남은 잉크 점 때문에 높아진 본문 줄의 상자는 다른 본문 줄 높이로 맞춘다(`levelStampLines`). 결과의 쪽 그림은 원본 |
| `src/ocr/text-gaps.ts` | 글자 사이 빈 폭: 인식 모델이 빠뜨린 띄어쓰기를 그 줄 자간보다 글자 높이 0.28배 넘게 벌어진 자리에 넣는다(`wordSpaces`) |
| `src/ocr/side-strip.ts` | 쪽 바깥 8% 띠의 색인 탭·장식 글씨를 본문에서 떼어 쪽 끝 문단 하나로 |
| `src/shared/offline.ts` | 폐쇄망 게이트 — `KORDOC_OFFLINE` 아웃바운드 킬스위치(`assertNetworkAllowed`), `KORDOC_ROOT` 파일 접근 루트 제한(`assertWithinRoot`, realpath 기준). **새 네트워크 호출은 반드시 여기를 경유** |
| `src/shared/input-file.ts` | 문서 입력 파일 읽기 `readInputFile`: O_NONBLOCK 으로 열고 연 fd 의 fstat 이 일반 파일이 아니면 오류(/dev/zero·FIFO 는 stat 크기 0), fstat 크기만큼 읽고 더 있으면 상한(500MB) + 1 바이트에서 멈춘다. `parse(경로)`·`fillForm`·`renderDocument`·`extractTables`·parse-worker·CLI(루트 변환과 사용자 파일을 읽는 모든 하위 명령)·MCP `readValidatedFile` 공용. CLI 의 표준 입력 "-" 는 `readInputStdin`(같은 상한). 글 파일(원고·편집본·CSV·JSON)은 `decodeText` 로 푼다(BOM, UTF-8, 아니면 CP949: 완성형 밖 8,822자까지 `shared/cp949.ts`) |
| `src/shared/write-result.ts` | CLI·watch 의 결과 쓰기 `writeResult`: 같은 폴더의 임시 파일에 다 쓴 뒤 새 결과는 이름을 바꾸고, 있던 결과는 내용만 제자리에 쓴다(확장 속성·ACL·소유자 유지. MCP 는 `mcp/shared.ts` `writeOutputFile`). 그림 저장 `saveImageFiles`, 링크 `linkSavedImages` 와 그 역 `unlinkSavedImages`(patch 입구) |
| `src/shared/generate-images.ts` | CLI·MCP 생성 이미지 로더 `loadGenerationImages` — 파일마다 실경로를 이미지 폴더(MCP 는 `KORDOC_ROOT` 도) 안인지 보고 `O_NOFOLLOW`·일반 파일만 연다. 한글·URL 인코딩·하위 폴더 이름 지원 (#101) |
| `src/shared/hidden-comments.ts` | 한글 숨은 설명 글을 `compare` 에만 넘기는 내부 옵션(심볼 키). parse 결과에는 내지 않는다 |
| `src/shared/symbol-fonts.ts` | Wingdings 코드표 SSOT: PDF 심볼 폰트 글리프와 HWP/HWPX 한컴 심볼 PUA(U+F021~F0FF) 공용 |
| `src/shared/model-bundle.ts` | OCR·수식 모델 오프라인 사이드로드 (`kordoc models --export/--import`) — SHA 스펙이 SSOT, manifest 없음 |
| `src/shared/chart-xml.ts` | DrawingML 차트(c:chartSpace) → 캡션 달린 표(항목 열 + 계열 열, 값 캐시 기준), SmartArt 데이터 → 중첩 목록. PPTX·DOCX·XLSX·HWPX(`Chart/chartN.xml`)·HWP(OLE 안 OOXML 차트, `hwp5/ole-chart.ts`) 공용. 재현율은 `bench/chart-recall.mjs` |
| `src/shared/chartex-xml.ts` | 확장 차트(cx:chartSpace, [MS-ODRAWXML] 2.24: 폭포·트리맵·선버스트·깔때기·히스토그램·파레토·상자 수염·지도) 읽기: 계열이 `cx:dataId` 로 가리키는 `cx:data` 묶음의 항목·값. `chart-xml.ts` 의 `parseChartXml` 이 불러 c:chartSpace 와 같은 표로 낸다 |
| `src/shared/mathml.ts` | 표현 MathML(W3C MathML 3.0 3장 요소) → LaTeX. ODT 수식 개체(`Object N/content.xml` 의 math)를 DOCX 수식과 같은 `$…$`·`$$…$$` 로. semantics 의 annotation 은 읽지 않고, 큰 연산자·함수 이름·악센트 표는 docx/equation.ts 와 같이 씀, 깊이 상한에서 안쪽을 버리고 PARTIAL_PARSE |
| `src/shared/read-lines.ts` | NDJSON 한 줄씩 읽기 `readLines`: \n(0x0A) 바이트로만 자르고 상한을 넘은 줄은 `tooLarge`. parse-worker protocol 1·2 와 render-worker 의 요청, `kordoc serve` 가 받는 워커 응답 공용(node:readline 은 U+2028·U+2029 에서도 줄을 나눈다) |
| `src/shared/name-table.ts` | 문서·사용자가 적은 이름(글꼴·번호 형식·엔티티·LaTeX 명령·확장자 등)으로 찾는 표 `nameTable`: 프로토타입 없는 객체라 "constructor"·"toString" 이 내장 함수로 읽히지 않는다. 이름으로 찾는 새 표는 이것이나 Map 으로 만든다 |
| `src/shared/excel-object.ts` | PPTX·DOCX 에 끼운 엑셀 개체(`embeddings` 의 통합 문서) → 시트 표(charts). XLSX(ZIP)·XLS(복합 문서)를 앞 바이트로 가리고, 파트마다 한 번만 읽는다. 푸는 바이트는 문서마다 64MB 까지(개체 폴더는 ZIP 사전 검사가 빼고 센다), 시트 표는 바깥 문서의 표 칸·시트 글자 예산을 함께 쓴다 |
| `src/shared/warning-cap.ts` | 반복 경고 상한 `pushCapped`(XLSX·XLS·PPT·PPTX·DOCX·ODT·HWPX·HWP·HWP3 그림 경고와 HWPX 건너뛴 도형): 같은 경고 목록(문서 하나)에서 같은 머리·코드·사유는 처음 10건만 싣고 그 뒤는 그 자리 요약 한 줄("<머리> 경고 N건 생략 (같은 사유: …)")의 수만 늘린다. 머리마다 사유가 20가지를 넘으면 나머지는 "그 밖 사유" 한 줄 |
| `src/shared/ooxml-package.ts` | DOCX·XLSX·PPTX 열기 `openOoxml`: 파트를 관례 이름이 아니라 관계(`_rels/.rels` 의 officeDocument, 주 파트 관계의 형식)로 찾아 파서가 찾는 이름으로도 열리게 하고, 빠진 파트·손상·암호 ZIP 을 알린다. 그림·개체 폴더의 파트는 XML 이름에 연결하지 않는다(압축 해제 상한 밖에서 풀린다). OOXML 파트를 새로 읽을 때는 `PARTS` 에 관계 형식을 더한다 |
| `src/page-range.ts` | 페이지 범위 문자열 파싱 (`"1-3,5"` → `Set<number>`). `firstPages` 는 쪽 수를 모를 때 작은 번호부터 n 쪽(MCP render_document 가 응답에 담을 쪽만 렌더) |
| `src/page-markdown.ts` | 페이지별 마크다운 사영 (#68) — `IRBlock.pageNumber` 로 갈라 페이지마다 `blocksToMarkdown()`. `parse()` 가 `ParseSuccess.pages` 로 붙인다 |
| `src/watch.ts` | 디렉토리 감시 모드 + Webhook 알림. 결과 이름은 `createOutputNamer`: 보통 `보고서.md`, 이름이 같은 다른 문서가 이미 쓰면 `보고서.pdf.md`. 파일은 먼저 열고(`O_NOFOLLOW`) 연 fd 의 dev·ino 가 실경로로 찾은 감시 폴더 안 파일과 같을 때만 그 fd 로 크기 대기·읽기(하드링크는 건너뜀). 변환 칸(3)은 변환을 마치면 비우고 웹훅은 칸 밖에서 동시 4개까지, 상태 줄까지 전체 기한 10초, 2xx 아니면 실패, 5xx·연결 오류는 1초·3초 뒤 다시 |
| `src/cli.ts` | Commander 기반 CLI 진입점(루트 파싱 명령). 하위 명령은 `src/cli/commands-{docs,convert,lock,generate,pack,render,system,worker,serve}.ts` (등록 순서 = 도움말 순서) |
| `src/serve/` | `kordoc serve` HTTP API. 서버가 업로드·작업 한도를 관리하고 SQLite와 로컬 파일에 작업을 저장한다. 상주 `parse-worker --protocol 2` 자식 프로세스가 요청한 결과 필드를 반환한다. [HTTP API](http-api.md) |
| `src/mcp.ts` | MCP 서버 진입점 (Claude/Cursor 연동, 23개 도구). 도구는 `src/mcp/tools-{parse,form,render,generate,lint,convert}.ts`, 경로 검증·파일 읽기는 `src/mcp/shared.ts` (테스트용 헬퍼 재수출). 응답 상한(200,000자)을 넘는 JSON 은 `src/mcp/json-page.ts` `jsonPage`(필드·표)와 `chunkPage`(청크)가 항목 경계에서 끊고 `next_offset` 을 준다. 결과를 쓰는 도구는 쓸 파일을 모두 이름 지은 뒤 `assertNotInput` 으로 입력(문서·견본·그림·값 파일)과 파일 정체를 견주고 쓴다(55차 리뷰). 무거운 도구 20개는 `src/mcp/limits.ts` `heavyTool` 로 실행한다: 동시 2개·한 호출 10분, SDK 의 취소 신호와 시간 상한을 합친 signal 을 parse 로 넘기고, 멈춘 호출은 바로 오류로 답하되 일이 끝날 때까지 칸을 차지하며 `writeOutputFile` 이 AsyncLocalStorage 의 신호를 보고 쓰지 않는다 |
| `src/print/renderer.ts` | 인쇄용 Chromium 공용 기동 `launchLockedPage`: JavaScript 끔·data:/about: 외 요청 차단·기동 한도 90초. HTML 은 `setPageHtml` 로 싣는다(Chromium 이 100MiB 넘는 메시지에서 연결을 끊어 1,600만 자씩 나눠 보냄). 렌더 PDF도 둘을 함께 쓴다. 종이보다 넓은 표는 인쇄 직전 `fit-tables.ts` 가 그 표만 맞춘다 |
| `src/render/wmf-svg.ts` | 벡터 WMF 그림 → SVG 글(`wmfToSvg`, [MS-WMF] 레코드: 펜·붓·글꼴·선·다각형·타원·호·글·비트맵). 쪽 SVG 를 조립할 때 `imageDataUri` 가 부르고 비트맵 하나만 든 WMF 는 그 BMP 를 싣는다. 문서 상한 `WmfBudget`(푼 화소 2억·만든 글 3,200만 자)을 넘으면 그 그림을 빼고 경고. `wmfClipSpace` 는 imgDim 없는 WMF 의 자르기 상자 기준 공간 |
| `src/print/line-rules.ts` | PDF·HTML 의 줄 판정을 HWPX 생성에 맞추는 markdown-it 규칙: 날짜 줄은 목록이 아니고, 문장 바로 아래 `---` 는 가로줄, 부르지 않은 링크 정의는 글, 정렬 줄은 `text-align` |
| `src/print/footnotes.ts` | PDF·HTML 의 각주: 표시에 번호와 링크를 달고 글을 문서 끝에 모은다 |
| `src/print/images.ts` | PDF(`renderHtml`)에 싣는 그림 `imageSource`: 넘겨받은 바이트를 `data:` URI 로. 형식은 바이트로 정하고 EMF·WMF 는 `drawableImage` 로 SVG 를 만든다. HTML 하나에 192M 자까지. `blockImages` 는 블록이 든 그림을 모은다 |
| `src/print/math.ts` | PDF 의 수식: markdown-it 규칙(`$$…$$` 블록, `inlineMath` 의 `$…$`, HTML 표 칸) → `latexLikeToEqEdit` → `equationFigure`(src/render/equation-svg.ts) 의 SVG. 크기는 em 이라 글자 크기를 따른다 |
| `src/render/rasterize.ts` | SVG → PNG 래스터 (sharp optional, render_document MCP용) + `rasterizePageSvg` 페이지 단위 png/jpeg(실배율 보고, 공개 함수) |
| `src/render/raster-images.ts` | 쪽 래스터(librsvg)에 넘기는 그림. 못 그리는 형식(SVG·BMP·GIF·WebP·TIFF)은 PNG 로 바꾸고, 그림 화소 합이 1,600만을 넘는 쪽은 큰 그림을 줄인다(librsvg 가 쪽의 그림을 모두 원래 화소대로 풀어 든다). 한 쪽에 푸는 화소 20억, 줄인 뒤 6,400만, 쪽끼리 함께 쓰려고 드는 그림 32MB 가 상한이다 |
| `src/redact.ts` | PII 탐지·마스킹 엔진: 정규화·겹침 처리·인라인 표지(선형 시간). 룰 정의는 `redact-rules.ts`(번호형)·`redact-name.ts`(인명)·`redact-address.ts`(주소) |
| `src/redact-rules.ts` | redact 룰: 룰별 정규식 변형·검증기(생년월일·Luhn·사업자/법인 체크섬·전화 국번)·라벨 사전(창 안 라벨 전부 반영) |
| `src/redact-local-phone.ts` | 지역번호 없이 적은 전화("☎2345-6789"·"과장(2345-1450)")가 전화로 쓰인 자리인지의 판정. 연도 범위·문서 번호·규격 번호와 모양이 같아 이름표·직위·나열·전화 열에서만 받는다. 이 변형만 주소 뒤에 돈다(`DETECT_STEPS`) |
| `src/redact-name.ts` · `redact-name-words.ts` | opt-in 룰 `name`: 문맥 게이트(라벨·표 머리글 "성명"·역할어·호칭·직함·결재선·연락처 옆·소속 괄호·나열·명패·한자 병기·사람 이름을 담는 열쇠) + 성씨 사전 + 이름 음절, 문맥 없는 맨이름은 안 잡음. 낱말 목록(성씨·조사·역할어·직함·이름이 아닌 낱말·이름 음절)은 `redact-name-words.ts`. 룰을 손대면 `redact-bench.mjs --corpus --corpus-rules=name,address` 로 오탐 재실측 |
| `src/redact-address.ts` | opt-in 룰 `address`: 도로명·지번 문법 + 행정구역 사전, 시·도·시·군·구는 남기고 그 아래를 가림, 행정구역만 있는 글은 주소 아님 |
| `src/redact-doc.ts` | 파일 단위 마스킹 `redactDocument`(CLI `redact`·MCP `redact_document`): parse → 탐지 → 컨테이너 수술 → 재파싱 잔존 검사. 본문에서 찾은 값(리터럴)은 마크다운 출력 다른 자리에도 전파, 바이너리 조각에는 인명·주소 룰 대신 리터럴만 |
| `src/redact-hwpx.ts` · `redact-hwp5.ts` | 컨테이너 PII 수술: HWPX 는 ZIP 안 모든 XML 문단·텍스트 노드·속성·미리보기, HWP5 는 전 스트림 레코드(같은 길이 치환, 한컴 압축 꼬리 보존, 미할당 섹터 wipe) |
| `src/redact-scrub.ts` | 파일 마스킹 공용: 텍스트 탐지(룰+리터럴), 바이너리 문자열 조각 훑기(UTF-16·OLE·EMF), 빈 미리보기 이미지 |
| `src/redact-table.ts` | 가리기의 표 문맥: 칸마다 열 머리 글(제목 행·두 줄 머리·세로 병합·칸 안 표, `headingTracker`)과 마크다운 표 행 나누기. 마크다운·HWPX·HWP·미리보기·재검사가 같은 기준 |
| `src/redact-cells.ts` | 문단 하나로는 안 보이는 번호: 칸을 넘는 번호(`crossCellPii`, 한 글자 칸·앞뒤 열)와 한 칸 안에서 줄이 바뀐 번호(`brokenPii`), 줄이 갈린 채 적힌 본문 값(`brokenLiterals`) |
| `src/redact-history.ts` | HWP 5.x 문서 이력(DocHistory) 가리기: 레코드를 나눠 HWPML 글을 문단·표 행 단위로. 읽지 못하면 미검사 |
| `src/chunks.ts` | RAG용 구조 청킹 — IR 위계(헤딩·listDepth·표) → breadcrumb 청크 JSON |

## 주요 설계 결정

- **IR 패턴**: 파서가 직접 마크다운을 생성하지 않고, `IRBlock[]`로 정규화 후 `blocksToMarkdown()`에서 일괄 변환
- **2-pass 테이블**: Pass 1에서 colSpan/rowSpan 고려한 그리드 크기 계산, Pass 2에서 셀 배치
- **표 칸 예산**: 표 하나의 격자는 `MAX_TABLE_CELLS`(200만 칸) 안이다(열이 적으면 행 상한을 늘린다). HWP3·HWP5·HWPX 는 격자를 깔기 전에
  `claimTableCells`(table/builder) 로 묻는다: 격자가 셀 수의 64배(`SPARSE_GRID_RATIO`)를 넘거나 문서 전체 표 격자 누계가 같은 200만 칸을 넘으면
  표 대신 캡션과 칸 글을 표 자리에 문단으로 내고, 다 읽은 뒤 TRUNCATED_TABLE 경고 하나(`tableBudgetWarning`). 예산은 문서마다 하나
  (HWP3 파서 문맥, HWP5 `Hwp5DocState`, HWPX `SectionShared`). HWP3 는 이웃 탐색 전에, HWP5 는 겹침 정리 전에, HWPX 는 builder 에 `budget` 을
  넘겨 격자 할당 직전에 묻는다. 계단꼴 셀 표 하나가 200만 칸이었고 표 수만큼 곱해졌다. 코퍼스 표는 많아야 HWP3 8.3배·HWP5 14.1배·HWPX 15.4배,
  문서 누계 많아야 52,770칸. XLS 레코드 수 상한(100만)도 문서 단위이고 닿으면 PARTIAL_PARSE
- **그림 화소 예산**: 원본 그림을 화소로 푸는 단계(빈 그림 빼기·형식 변환·HWP·HWP3 그림 인라인)는 문서마다 `PixelBudget`(image/transcode.ts,
  합계 2억 화소) 하나를 쓴다. parse 가 형식마다 만들어 단계에 넘기고(HWP5·HWP3 파서의 인라인 포함), 디코더(BMP·WMF 속 DIB·PCX·DCX·HEIC)는
  RGBA 를 잡기 전에, sharp 경로(GIF·TIFF 등)는 머리 크기(metadata)로 예산에서 뺀다. PNG·JPEG·WebP 는 기본으로 풀지 않는 형식이라 넣지 않는다
  (빈 그림 빼기에 넣었더니 사진 많은 코퍼스 문서 3건이 2억을 넘었다, sharp 장당 상한만). 같은 그림(이름)은 단계가 여럿이어도 한 번만 뺀다(`decodeInBudget`).
  RLE BMP 는 따로 압축 바이트당 1,024화소(100만 화소 아래 제외, 예산 없는 OCR·렌더 경로에도). 넘는 그림은 원본 그대로 두고 마지막 그림
  단계가 SKIPPED_IMAGE 경고 하나. PCX 는 반복이 63바이트까지라 압축 바이트당 화소가 본디 묶여(8비트 31.5) 비율 상한 없이 예산만 본다.
  코퍼스 그림 문서 743건은 많아야 6,040만 화소
- **OCR·수식 모델 받기 (55차 리뷰)**: ocr 을 지정하지 않은 PDF 의 자동 OCR 은 받지 않는다. 캐시 파일을 SHA-256 으로 검증만 하고 깨졌으면
  "OCR 모델 캐시 손상" 경고와 NEEDS_OCR 만 낸다. OCR 을 켠 호출의 손글씨 rec 받기는 문서에 한 번(실패 기억), 쪽 제한 시간 밖에서 기다린다.
  검증은 파일마다 프로세스에서 한 번, 같은 파일을 동시에 받으면 받기 하나를 같이 기다리고, 수식 파이프라인 세션도 프로세스에서 함께 쓴다
- **깨진 ZIP 복구**: HWPX Central Directory 손상 시 Local File Header(PK\x03\x04) 직접 스캔
- **PDF 엔진 wasm**: `src/pdf/hayro-pdf.wasm` 을 빌드가 `dist/` 로 복사하고 `import.meta.url` 옆에서 읽는다(재생성: `node rust/hayro-pdf/build.mjs`, hayro-syntax 는 저장소 사본 `rust/hayro-pdf/vendor/hayro-syntax` 를 쓴다: 고친 곳은 그 폴더의 KORDOC-CHANGES.md). cfb는 `noExternal`로 번들에 포함
- **HWP5 레코드 구조**: 4바이트 헤더(tagId 10bit, level 10bit, size 12bit), FLAG_COMPRESSED 시 inflateRawSync
- **공문서 항목부호 뒤는 탭**: 부호 run(부호 + `<hp:tab/>`) + 내용 run, 문단은 `tabPrIDRef="1"`(autoTabLeft). 공백을 쓰면
  양쪽 정렬이 부호 뒤 공백을 늘려 첫 줄 내용이 둘째 줄보다 오른쪽에 선다(실결재 99%가 가진 결함). 헤더는 공문서 모드에서
  `TAB_PROPS_GONGMUN`(tabPr 0·1)을 방출. v5 본문은 어절 줄바꿈(BREAK_WORD)+외톨이줄 보호, 날짜·금액은 묶음 빈칸 (engine-spec (k)장)
- **v5 공문서(official/report/plan/notice/minutes)는 gen-gongmun.ts 경로** — gen-section의 h2Marker·coverH1Idx·docframe 분기는 개조식·보도자료·범용에만 산다. 위계·글꼴 값을 바꾸려면 gongmun-scheme.ts 하나만 (reference 2.8 실측 인용 필수). □ 두 줄·제목 두 줄은 fit-line이 막는다 — 실렌더 확인은 `bench/visual` 또는 scratch capture(한컴 창 1500px로 좁혀 HUD 회피)
- **공문서 모드 paraPr margin**: HWPX `<hh:margin>`은 **반드시 자식요소형**(`<hc:intent>`/`<hc:left>`/`<hc:right>`/`<hc:prev>`/`<hc:next>`, `xmlns:hc` 선언 필수). 속성형(`indent="…"`)은 한컴이 무시함. 내어쓰기 = `<hc:intent>` **음수**(둘째 줄을 오른쪽으로), 깊이 들여쓰기 = `<hc:left>` 누적. (실제 한컴 공문서 파일로 검증한 모델)

## 빌드 설정 (scripts/build.mjs)

두 개의 빌드 파이프라인:
1. **라이브러리** (`src/index.ts`): ESM + CJS, dts 생성, hayro wasm 은 dist/ 에 파일로 / `cfb` bundled
2. **바이너리** (`src/cli.ts`, `src/mcp.ts`): ESM only, shebang 자동 삽입

## 구현 주의 (상세)

- `IRBlock` 타입 변경 시 모든 파서(hwpx, hwp5, pdf)와 `table/builder.ts`에 영향
- HWP5 파서에서 21개 제어 문자 처리 로직 주의 (`record.ts`)
- PDF 파서의 Y좌표 그룹핑은 3px(`groupByY`), 줄 안 틈은 글자 크기 비례 — 탭은 max(2em, 30), 공백은 `spaceGapThreshold`(`mergeLineSimple`)
- 새 포맷은 `src/parse.ts`의 분기에 연결한다. CLI 변환은 생성·렌더 모듈을 불러오지 않고 이 파싱 진입점을 호출한다.
- **`breakNonLatinWord`는 이름 역전**: `BREAK_WORD`=어절 유지, `KEEP_WORD`=글자 단위
  (한글 COM 실렌더 실측 — `docs/gongmunseo-engine-spec.md` (f)장 줄나눔 절 참조).
  어절 줄바꿈 의도로 `KEEP_WORD`를 쓰면 정확히 반대로 나온다. `breakLatinWord`는 이름대로.
- 한글 실조판 검증은 COM 자동화(HWPFrame.HwpObject `Open`→`SaveAs PDF`)로 사람 없이 가능 —
  `bench/hangul-com-pdf.ps1` → `bench/extract-pdf-lines.mjs` → `bench/verify-junctions.mjs` 체인
- **OUTLINE 헤딩 금지 (공문서 모드)**: `<hh:heading type="OUTLINE">` 문단은 한글이 개요
  번호("1.", "1.1.")를 강제로 그린다 — `outlineShapeIDRef=0`·`numFormat=NONE`으로도 못 끔
  (COM 실렌더 실측). 공문서 모드는 명명 스타일("개요 N") + 파서의 스타일명 헤딩 감지로 왕복 보존
- **treatAsChar 표의 줄간격**: 표를 담는 호스트 문단의 lineSpacing %가 표 줄높이에 곱해진다 —
  페이지급 대형 표(목차 박스 등)는 저줄간격 호스트(GJ_PARA_BAR류) 필수, 아니면 페이지 분리됨
- **HWPX 스타일 요소 전수 분석**은 `scripts/style-digest.mjs`로 압축 JSON 덤프 후 대조
  (골라 읽기 금지 — 실측 원본 16종 전수 대조로 v4.0.0 스펙 확정한 방법론)
- **colPr 필수 (생성 경로)**: 섹션 첫 run에 secPr 뒤 `<hp:colPr colCount="1">`이 없으면
  한글이 컬럼 영역을 좌우 10mm씩 좁게 잡는다 — 본문 우측 미달 + 광폭 treatAsChar 표의
  우측 여백 침범 (v4.0.2 GAP-01, COM 실렌더 실측). 새 섹션 생성 경로 추가 시 누락 금지
- **아웃바운드는 2곳뿐** (`src/pdf/formula/models.ts` 모델 다운로드, `src/watch.ts` webhook).
  둘 다 `assertNetworkAllowed()` 뒤에 있다 — 세 번째를 만들지 말 것. 폐쇄망 배포의 근거
  문서(`docs/offline-deployment.md`)가 요청 지점(`fetch` 와 `node:http`·`node:https` 의 `request`)을 재현 가능한 grep 으로 주장한다
- **한컴 PDF 표는 클립이 진실**: 한컴 PDF 1.3 은 표 셀마다 `W n` 클립 사각형을 깐다(획 괘선과
  무관). 별지서식처럼 테두리 "없음" 셀이 많은 표는 획으로는 복원이 안 되고, 실선 표도 line
  경로(교차점 클러스터·MIN_COL_WIDTH 병합)보다 클립 셀이 정확하다 — pdf-table-gt cellExact
  0.73 → 0.96 (v4.12.1). 클립 셀 판정을 손댈 때는 `bench/pdf-table-gt.mjs` 와
  `licbyl/` HWP↔PDF 셀 대조를 함께 볼 것. `mergeParallelLines` 는 입력 선 객체를 **제자리 수정**하므로
  전처리 뒤의 선을 클립 판정(획 유무)에 넘기면 결과가 달라진다
- **HWP5 `flattenLayoutTables` 는 여러 쪽 본문 상자만 푼다**: 칸이 A4 용지(84,188 HWPUNIT)보다 높은 표만 해체 대상이고, 나머지는
  `markNonLayoutTable` 로 건너뛴다(v4.15.7) — 종전엔 3행 이하·글 많은 표를 모두 풀어 같은 문서의 HWPX 표 130개가 사라지고 틀 안 중첩표가
  바깥 단부터 풀려 5~8단이 4단이 됐다(score·roundtrip·한국 PDF 표 게이트 출력은 그대로). 칸 테두리 기준(보이는 변 있는 표만 유지)은 91.7%로
  여러 쪽 기준 92.7%보다 낮아 버렸다. 본문 전체를 9쪽짜리 상자에 담은 문서(rhwp issue3637)는 여전히 푼다
- **PDF 1칸 틀은 획 4변이 조건**: 한컴 PDF 는 본문 영역(여백 안쪽)에도 클립을 깔고 그 안에 페이지의
  모든 표·칩이 들어간다. 획 없는 컨테이너를 틀로 삼으면 페이지가 통째로 1×1 표가 되어 pair 게이트가
  0.985 → 0.87 로 무너진다(v4.12.2 실측). 테두리 없는 1칸 틀(별표 1×1 프레임·선서문 바깥)은 v4.12.3 부터
  **제목 아래 틀** 기하로만 삼는다(`titledFrame`: 윗변 ≥ 페이지 20%·폭 ≥ 60%·머리말 띠 아래 위쪽에 글 존재·안에 글 존재).
  "문서 전 페이지 반복 클립 = 본문 영역" 가설은 반증됨(본문 영역 클립은 쪽마다 y1 이 다르고 별표는 1쪽). 폭 조건을
  빼면 2단 채용공고 단 상자(폭 38%)가 틀이 되어 pdf-table-gt cellF1 0.945 → 0.933 회귀(pair06 실측)
- **PDF 본문은 문단 블록이다 (v4.14.4)**: 시각 줄마다 블록을 만들던 것을 line-wrap 이 문단으로 복원한다(어절 중간 꺾임은 붙이고 경계는 띄움).
  왼쪽 정렬은 다음 어절이 남은 폭에 들어가지 못하는 줄도 잇는다. 정렬 판정의 찬 줄 비율은 찬 줄·꺾임 후보만으로 센다.
  짧은 문단 끝줄까지 분모에 넣으면 양쪽 정렬의 두 줄 문단·한 줄 문단이 섞인 본문을 왼쪽 정렬로 오인해 문단 경계를 지운다.
  중·일문은 다음 줄 전체가 한 어절이 아니다. 글자 단위로 남은 폭을 비교하고, 이을 때 공백을 넣지 않는다(국한문 어절은 기존 판정).
  `extractPageBlocksWithLines` 는 쪽 순서로 부를 때 `carry`(쪽을 넘는 칸, clip-cells)와 `lexicon`(문서 어휘, line-wrap)을 받는다(OCR 경로는 둘 다 없이 쪽 단위).
  헤딩 판정의 글꼴 크기 중앙값은 **아이템 수** 기준이라 아이템을 쪼개는 변경은 중앙값을 흔든다(성과평가 보고서: 낱말 조각 +535개로 14→13pt, 본문 2,180줄이 `###`)
- **한컴 PDF 쪽 넘김 증거 (v4.14.4 실측)**: 글 없이 쪽을 넘은 칸 조각에는 클립을 깔지 않는다(1.3.0.550. 546·538 은 깔기도 하니 뒤 쪽 빈 클립을 새 칸
  증거로 쓰지 말 것). 칸 테두리 괘선은 칸 클립 **변**에 그어진다. 틈 한가운데 괘선(글줄마다 클립을 까는 Microsoft Print To PDF)은 칸 경계 증거가 아니다.
  클립 좌표 묶음 `CLIP_COORD_TOL` 0.3 → 0.1 은 반증됐다(0.1~0.3pt 차 같은 경계가 흔함, exact −0.33pp). 머리글 제거(상하 12%·3쪽 반복)는 제목 행 반복으로
  쪽마다 찍힌 절 제목의 원본 1회분까지 지운다(규제영향분석서 "Ⅲ. 규제의 실효성"). 커버리지 채점기도 반복 줄을 빼서 안 보이고 `pdf-text-gt` 로만 보인다(잔여)
- **수식 스팬은 `mathSpan` 으로만 만든다 (52차 리뷰)**: `escapeGfm` 은 KaTeX 문법을 지키려고 `$…$`·`$$…$$` 를 이스케이프하지 않으므로
  스팬 안 글은 만드는 자리에서 막는다. 앞 역슬래시가 짝수 개인 `$` 는 `\$`, 끝 역슬래시가 홀수 개면 뒤에 빈칸(닫는 `$` 가 `\$` 로 읽혀
  뒤 본문까지 수식이 되던 것), HTML 을 여는 `<`(뒤가 영문자·`/`·`!`·`?`, 본문 `\<` 와 같은 글자 범위) 뒤와 `](` 사이에 빈칸(수식 렌더는
  빈칸을 그리지 않는다). 태그 이름 뒤 꼴까지 보는 더 좁은 규칙은 태그 끝이 스팬 밖까지 이어질 수 있고 너그러운 렌더러(브라우저 토크나이저)는
  `<` 바로 뒤 글자만 보므로 쓰지 않았다. 채점(`mdToPlain`)은 수식 스팬을 통째로 지우고 수식 벤치는 빈칸을 무시해 점수에 닿지 않는다.
  `escapeGfm` 도 보호한 수식 스팬에 같은 끊기를 한 번 더 건다(앞 글 끝 역슬래시로 짝이 어긋난 스팬 방어, 파서가 낸 스팬엔 그대로)
- **본문폭급 표(48180)는 outMargin 좌우 0**: 283이면 진행폭(w+566)이 컬럼폭을 넘어 1mm
  침범 — 실물(t2)도 표지 표만 0. `gen-gaejosik.ts table()`이 w 기준 자동 분기 (v4.0.2)
