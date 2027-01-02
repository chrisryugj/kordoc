/** kordoc 공통 타입 정의 */

// ─── 중간 표현 (Intermediate Representation) ─────────

export interface CellContext {
  text: string
  colSpan: number
  rowSpan: number
  /** HWP5 셀 열 주소 (0-based) — 병합 테이블 배치용 */
  colAddr?: number
  /** HWP5 셀 행 주소 (0-based) — 병합 테이블 배치용 */
  rowAddr?: number
}

/** 블록 타입 — v2.0에서 heading, list, image, separator 추가 */
export type IRBlockType = "paragraph" | "table" | "heading" | "list" | "image" | "separator"

/** 인라인 강조 run-span — 문단 텍스트를 서식 단위로 쪼갠 조각 (텍스트 연결 = block.text) */
export interface IRSpan {
  text: string
  bold?: boolean
  italic?: boolean
  strike?: boolean
  /** 밑줄 — 개정문 추가·변경 표시 등. GFM 문법이 없어 <u>…</u> 인라인 HTML 로 방출 */
  underline?: boolean
  code?: boolean
  /**
   * 미기입 누름틀의 안내문(HWPX CLICK_HERE, 수정 안 됨). 한컴은 화면에만 흐리게 보이고 인쇄하지 않는다.
   * 블록 `text` 에는 남기고(양식 채우기·패치가 원문 자리와 맞대도록) 마크다운에서는 뺀다 (v4.14.3)
   */
  placeholder?: boolean
}

export interface IRBlock {
  type: IRBlockType
  /** 블록 글. HWPX·HWP5·HWP3 은 원문의 리터럴 `$` 를 `\$` 로 담고 `$…$`·`$$…$$` 는 수식 스팬에만 쓴다 (v4.14.3) */
  text?: string
  /** 원본 공백 규칙을 적용한 글. 렌더링에서 공백과 글을 다시 정리하지 않는다. */
  preserveWhitespace?: boolean
  table?: IRTable
  /** 헤딩 레벨 (1-6), type="heading"일 때 사용 */
  level?: number
  /** 원본 페이지 번호 (1-based) */
  pageNumber?: number
  /** 바운딩 박스 — PDF에서만 제공 */
  bbox?: BoundingBox
  /** 텍스트 스타일 정보 (선택) */
  style?: InlineStyle
  /** 리스트 타입, type="list"일 때 사용 */
  listType?: "ordered" | "unordered"
  /** 원본 목록 부호. 지정하면 text 는 부호를 포함하지 않는다. */
  listMarker?: string
  /** 중첩 리스트 아이템 */
  children?: IRBlock[]
  /** 하이퍼링크 URL */
  href?: string
  /** 각주/미주 텍스트 (인라인 삽입용) */
  footnoteText?: string
  /** 각주/미주 본문의 구조 블록(문단·표, 원문 순서) — 주석 안에 표가 있을 때만 (#149, HWPX).
   *  footnoteText 는 종전대로 평탄화 글("A / B\nC / D")이고, 표 격자는 이쪽에만 남는다 */
  footnoteBlocks?: IRBlock[]
  /** 이미지 데이터 (type="image"일 때) */
  imageData?: ImageData
  /** 그림 속 QR 코드 값 (type="image", `ParseOptions.qrCodes` 를 켰을 때 읽은 것만, #187) */
  qr?: string[]
  /** 그림 설명(대체 텍스트, type="image") — `ParseOptions.imageAlt` 를 켰을 때 사람이 쓴 것만(자동 생성·경로·파일 이름·숫자만인 설명은 뺌).
   *  형식에 매이지 않는 필드: 지금은 PPTX(p:cNvPr@descr)·DOCX(wp:docPr@descr)·PPT(도형 속성표 wzDescription)가 채운다 */
  alt?: string
  /** 인라인 강조 run-span (선택 — kordoc 생성 hwpx 왕복 채널 + 외래 실속성 볼드/이탤릭).
   *  존재하면 마크다운 변환이 **·*·` 마커를 재방출한다 */
  spans?: IRSpan[]
  /** 인용문 문단 (선택 — kordoc 생성 hwpx 왕복 채널) — 마크다운 변환이 "> " 접두 재방출 */
  quote?: boolean
  /**
   * 문단 들여쓰기(HWPUNIT, 선택) — HWPX paraPr `<hh:margin>` 자식요소형 hc:left
   * (+양수 hc:intent 첫줄분). 마크다운 방출엔 쓰지 않는 관찰 슬롯 — gongmun 리스트
   * depth 재유도·양식 분석 등 소비자 몫 (v4.0.4)
   */
  indent?: number
  /**
   * gongmun 리스트 단계(1~7, 선택) — indent를 levelIndent 단위로 역산한 소비 결과
   * (v4.0.5). md 리스트 문법과 충돌하는 부호('- '·'1) ') 문단에만 채워지며,
   * 마크다운 변환이 2칸/단계 선행 공백을 방출해 재생성 시 depth가 복원된다
   */
  listDepth?: number
  /**
   * 쪽 위·아래 띠에서 쪽마다 되풀이되는 머리글·바닥글로 본 블록 (선택, PDF 세 쪽 이상). `removeHeaderFooter: false` 로 남겼을 때만 적는다.
   * 글이 쪽마다 조금씩 다르게 읽힌 스캔 쪽(OCR)과 쪽 번호도 든다. 표 칸에 섞여 읽힌 줄은 적지 못한다
   */
  running?: "header" | "footer"
  /** 글이 없는 문단의 체크형 글머리표 상자("☐"·"☑")만 낸 문단 (선택, HWPX·HWP 5.x). 상자는 문단 모양이 찍어 문서에 그 글자가 없다 */
  headOnly?: boolean
  /**
   * 이 블록에 든 보이지 않게 적힌 글 (선택, 있을 때만). 글은 `text`·마크다운에 그대로 있고 여기에는 어느 글이 왜 안 보이는지만 싣는다.
   * 표 칸 안의 글이면 그 표 블록에 싣는다. HWPX·HWP 5.x·DOCX·PDF·XLSX·XLS. 판단(숨긴 지시인지 로고 옆 기관 이름인지)은 하지 않는다
   */
  invisibleText?: InvisibleText[]
}

/** 보이지 않게 적힌 글 한 곳: 한 문단에서(엑셀은 이어진 칸들에서) 같은 까닭으로 안 보이고 사이에 보이는 글이 없는 글 (`IRBlock.invisibleText`, 경고 INVISIBLE_TEXT) */
export interface InvisibleText {
  /** 그 글의 앞 80자 (빈칸은 한 칸으로) */
  text: string
  /** 그 글의 글자 수 (빈칸 제외) */
  chars: number
  /**
   * 보이지 않는 까닭
   * - `"color"`: 글자 색이 흰색 계열(채널마다 248 이상)이고, 글자 음영이 없고, 문단·칸·표·글상자·쪽 배경 가운데 글에 가장 가까운 칠이 없거나 흰색.
   *   PDF 는 바탕을 따로 적지 않아 줄마다 고르게 나눈 아홉 자리를 보고, 흰색이 아닌 칠·그림·굵은 선 위에 놓인 자리가 넷 미만인 줄.
   *   엑셀은 칸을 칠하지 않았고 조건부 서식·표 서식이 칠하는 범위도 아닌 칸
   * - `"size"`: 글자 크기 3pt 미만 (HWPX·HWP 는 상대 크기까지 곱한 값)
   * - `"mode"`: PDF 가 그리지 않는 글로 적은 것 (글 렌더 모드 3, 다 비치는 글자. 스캔 쪽 그림 위의 OCR 글 층은 뺀다), 엑셀의 값을 그리지 않는 표시 형식(`;;;`)
   * - `"hidden"`: 엑셀의 숨긴 시트·행·열. 숨긴 시트는 한 곳, 시트마다 숨긴 행의 글을 모아 한 곳, 숨긴 열의 글을 모아 한 곳이다
   */
  reason: "color" | "size" | "mode" | "hidden"
  /** 엑셀: 그 글이 든 칸 주소("B3:C9"). 숨긴 행은 "5:20,31:31", 숨긴 열은 "C:D" 꼴로 다섯 범위까지. 숨긴 시트에는 없다 */
  cells?: string
}

/** 추출된 이미지 바이너리 데이터 */
export interface ImageData {
  /** 이미지 바이너리 */
  data: Uint8Array
  /** MIME 타입 (image/png, image/jpeg, image/gif, image/bmp, image/wmf, image/emf) */
  mimeType: string
  /** 원본 파일명 (있는 경우) */
  filename?: string
}

/** 바운딩 박스 — PDF 포인트 단위 (72pt = 1인치) */
export interface BoundingBox {
  page: number
  x: number
  y: number
  width: number
  height: number
}

/** 인라인 텍스트 스타일 */
export interface InlineStyle {
  bold?: boolean
  italic?: boolean
  /** 취소선 — 법령 개정문 등의 삭제 표시. 판정은 취소선 모양 whitelist (비트만 믿으면 오탐) */
  strike?: boolean
  /** 밑줄 — 판정은 밑줄 종류 BOTTOM 한정 (NONE 이 기본 잡음, 코퍼스 실측) */
  underline?: boolean
  fontSize?: number
  fontName?: string
}

// ─── 표 분류 계약 (#76) — 분류기 내부 점수 구조(TableSignals)는 노출하지 않는다 ───

export type TableClassificationKind = "semantic-table" | "non-tabular-layout" | "uncertain"

export type TableClassificationReason =
  | "repeated-row-schema"
  | "grid-regularity"
  | "high-active-density"
  | "column-type-consistency"
  | "nested-structure-wrapper"
  | "span-irregularity"
  | "spacer-bands"
  | "extreme-sparsity"
  | "diagram-context-keyword"
  | "low-evidence"
  | "ambiguous-scores"

/** 휴리스틱 분류 결과 — confidence 는 확률이 아니라 두 점수의 격차 */
export interface TableClassificationSummary {
  kind: TableClassificationKind
  confidence: number
  semanticScore: number
  nonTabularScore: number
  reasons: TableClassificationReason[]
}

export interface IRTable {
  rows: number
  cols: number
  cells: IRCell[][]
  /** PDF의 1열 데이터 표나 테두리가 있는 빈 입력란을 HTML 표로 유지한다. 목록성 틀의 평탄화와 구분한다. */
  renderAsTable?: boolean
  /** 첫 행을 헤더로 렌더링할지 여부 (현재: rows > 1이면 true — 의미적 감지가 아닌 레이아웃 힌트) */
  hasHeader: boolean
  /** opt-in 분류(`ParseOptions.classifyTables`) 결과 — #76 */
  classification?: TableClassificationSummary
  /** 원본 표 식별자(HWPX `hp:tbl id`) — 렌더 region(`RenderRegion.sourceId`)과의 조인 키 */
  sourceId?: string
  /**
   * XLSX·XLS 시트 표에서만: 표 행 i 가 원본 시트의 몇 번째 행인가(0부터, 길이 = rows). 글 없는 행·열은 표에서 빠지므로
   * 표 서수와 시트 주소가 다르다 — 표 칸 (i, j) 의 원본 칸은 (sourceRows[i], sourceCols[j]) 다(시트 A1 = (0, 0))
   */
  sourceRows?: number[]
  /** XLSX·XLS 시트 표에서만: 표 열 j 가 원본 시트의 몇 번째 열인가(0부터, 길이 = cols). `sourceRows` 참고 */
  sourceCols?: number[]
  /**
   * `ParseOptions.rowPages` 를 켰을 때만: 표 행 i(`cells[i]`)가 놓인 원본 쪽 범위 (#373, 길이 = rows). 문서 `blocks` 의 표 블록에 달고,
   * 칸 안 중첩 표에는 달지 않는다. 블록 `pageNumber` 는 그대로 표가 시작하는 쪽이다. PDF 와 조판 쪽(`metadata.pageMode: "layout"`)으로 읽은 HWP·HWPX
   */
  rowPages?: RowPageRange[]
  /** `tableFormat: "gfm"` 관계 표지의 표 id(`t1`, `t2` …) — 문서 블록 트리 전위 순회 순번. 그 옵션으로 렌더할 때만 채워진다(원본 id 아님) */
  markdownId?: string
  /** 렌더 인프라가 준 페이지 로컬 pt 조각(다중 페이지 표는 여럿) — extractTables 가 채운다 */
  regions?: BoundingBox[]
  /** 표 캡션 (예: "표 1. 부서별 예산") — v3.0 */
  caption?: string
  /** 캡션이 원문 쪽에서 표 아래에 있다(PDF) — 마크다운은 읽는 순서대로 캡션을 표 뒤에 낸다 */
  captionBelow?: boolean
  /**
   * 캡션 내부 블록 콘텐츠 — v4.2.8 (#55).
   * 캡션 안 중첩표·문단을 구조 그대로, 원문 순서대로 보존한다 (IRCell.blocks와 같은 계약).
   * 표가 있을 때만 채워지며, caption은 하위 호환용 평탄화 문자열로 계속 제공된다.
   */
  captionBlocks?: IRBlock[]
}

/**
 * 표 논리 행 하나가 놓인 원본 쪽 범위 (#373). 쪽 번호는 1부터, 양 끝을 넣는다. 행 글이 쪽 경계에서 갈려 다음 쪽으로 넘어갔으면 start < end.
 * 쪽 넘김 잇기가 뺀 되풀이 머리 행은 표 행이 아니라 범위에도 없다(머리 행은 처음 나온 쪽의 행 하나다)
 */
export interface RowPageRange {
  start: number
  end: number
  /**
   * 근거
   * - `"measured"`: PDF 에서 그 행 조각이 그려진 쪽을 잇기가 확인했다
   * - `"layout"`: HWP·HWPX 조판 정보(저장 칸 높이·줄 자리)로 행을 쪽에 흘려 센 쪽
   * - `"inferred"`: 직접 근거가 없어 표 시작 쪽이나 윗행 쪽으로 미뤘다. 잇기가 행 자리를 맞추지 못한 표, 칸이 모두 위 칸 세로 병합에 덮인 행,
   *   용지보다 높은데 행 쪽을 세지 못한 HWP·HWPX 표(PAGE_BOUNDARY_APPROXIMATE 경고 쪽부터) 등
   */
  source: "measured" | "layout" | "inferred"
}

export interface IRCell {
  text: string
  /** 원본 공백 규칙을 적용한 칸 글. */
  preserveWhitespace?: boolean
  colSpan: number
  rowSpan: number
  /**
   * 셀 내부 블록 콘텐츠 — v3.0.
   * 중첩 표·이미지 등 구조 콘텐츠(또는 왕복 채널 span 문단)가 있는 셀에만 채워지며,
   * 그 안의 문단·표·이미지를 문서(원문) 순서대로 보존한다. 다중 문단뿐인 평문 셀은
   * blocks 없이 text 평탄화(문단을 `\n`으로 결합)로만 제공된다 (blocks 무게 억제, #57).
   * 표와 텍스트가 한 줄에 번갈아 놓인 셀도 배치 순서를 따른다 (v4.2.3, #49).
   * blocks가 있으면 text는 blocks의 평탄화 텍스트(하위 호환용)다.
   */
  blocks?: IRBlock[]
  /** 제목 셀 여부 (HWP5 width_ref bit2 / HWPX header 속성) — v3.0. DOCX 는 머리 행 반복(w:tblHeader) 행의 칸, PDF 는 쪽마다 되풀이된 머리 행의 칸 */
  isHeader?: boolean
  /**
   * 칸 좌표 — PDF·OCR 표에서 괘선이나 칸 클립으로 찾은 칸에만 있다 (블록 `bbox` 와 같은 PDF pt, 아래 원점).
   * kordoc 이 한 칸을 여러 칸으로 나누면(이름·값, 글줄마다 행 등) 나뉜 칸이 모두 원래 칸의 좌표를 갖는다.
   * 행이 덜 나뉜 표를 글줄로 다시 짠 행에는 없고, 페이지를 넘어 이은 칸은 첫 페이지 칸의 좌표다
   */
  bbox?: BoundingBox
}

// ─── 메타데이터 ─────────────────────────────────────

/** 문서 메타데이터 — 각 포맷에서 추출 가능한 필드만 채워짐 */
export interface DocumentMetadata {
  /** 문서 제목 */
  title?: string
  /** 작성자 */
  author?: string
  /** 작성 프로그램 (예: "한글 2020", "Adobe Acrobat") */
  creator?: string
  /** 생성일시 (ISO 8601) */
  createdAt?: string
  /** 수정일시 (ISO 8601) */
  modifiedAt?: string
  /** 페이지/섹션 수: pageMode="layout"이면 조판 정보로 센 페이지 수, "reflow"면 다시 짠 줄을 더해 센 페이지 수, "section"이면 섹션 수 */
  pageCount?: number
  /**
   * 페이지 경계 신뢰도 (#66) — "layout": 조판 정보 기반 실제 페이지
   * (한컴 저장본 HWP/HWPX·PDF·COM, PPTX 슬라이드, Word 조판 표지로 센 쪽 수가 app.xml Pages 와 같은 DOCX), "section": 섹션 단위 근사
   * (조판 캐시 없는 생성 파일). HWP/HWPX/PDF·PPTX·DOCX에서만 설정된다.
   * HWP/HWPX는 행 사이에서 쪽을 넘는 표를 행 높이로 흘려 쪽을 센다(#369). 행 높이 근거가 없는 용지보다 높은 표가 있으면
   * "layout"에서도 PAGE_BOUNDARY_APPROXIMATE 경고를 내고, 경고의 page부터 쪽 번호와 전체 pageCount가 부정확할 수 있다.
   * 조판 캐시가 본문 표 높이를 담지 않은 구간은 표 행 높이로 다시 흘려 쪽을 센다. 그 구간에 행 높이를 잴 수 없는 표가 있으면 같은 경고를 그 쪽부터 낸다(#373)
   * "reflow": HWP/HWPX 에서 조판 캐시로 쪽을 못 센 구역의 줄을 kordoc 렌더러로 다시 짜서 센 실제 페이지 추정(`reflowPages` 기본 켬, false 면 "section")
   * (나머지 구역은 "layout" 과 같이 조판 캐시로 센다). 다시 짠 첫 구역의 첫 쪽부터 PAGE_BOUNDARY_APPROXIMATE 경고를 낸다
   */
  pageMode?: "layout" | "section" | "reflow"
  /** 문서 포맷 버전 (예: HWP "5.1.0.1") */
  version?: string
  /** 설명 */
  description?: string
  /** 키워드 */
  keywords?: string[]
}

// ─── 파싱 옵션 ──────────────────────────────────────

/** 파싱 옵션 — parse() 함수에 전달 */
export interface ParseOptions {
  /**
   * 파싱할 페이지/섹션 범위 (1-based).
   * - 숫자: 5 (쪽 하나)
   * - 배열: [1, 2, 3]
   * - 문자열: "1-3", "1,3,5-7"
   *
   * PDF: 정확한 페이지 단위. HWP/HWPX: 섹션 단위 근사치.
   * DOCX: Word 가 저장한 조판 쪽 — 쪽을 매기지 않은 문서(표지 없음·app.xml Pages 와 쪽 수 다름)는 거르지 않는다.
   */
  pages?: number | number[] | string
  /** 이미지 기반 PDF OCR (선택).
   *  - 지정 안 함(기본): 내장 모델이 이미 캐시에 있으면(`kordoc models` 로 받았거나 앞서 `ocr: true` 로 받은 경우) 텍스트층이
   *    없는 쪽(스캔·글자를 곡선으로 그린 쪽)과 글 없는 큰 그림(쪽 면적 5% 넘는) 속 글을 자동 인식한다. 모델이 없으면 다운로드하지
   *    않고 NEEDS_OCR·SKIPPED_IMAGE 경고만.
   *  - `false`: 끈다.
   *  - `true`: 내장 엔진(PP-OCRv5 korean, ~18MB 자동 다운로드)으로 OCR 필요 판정
   *    페이지만 인식 (스캔 페이지·글꼴 매핑 깨진 페이지·스캔에 다른 프로그램의 OCR 글을 숨은 글자층으로 얹은 페이지). 정상 페이지는 파싱 결과를 유지하되
   *    유니코드를 모르는 글자가 든 줄만 읽어 그 글자를 채운다. 깨졌다고 판정한 페이지도 OCR 글과
   *    낱말이 80% 이상 같으면 텍스트층을 둔다.
   *  - `"force"`: 전 페이지를 내장 엔진으로 강제 OCR.
   *  - 함수: 사용자 제공 OcrProvider (Claude Vision·Tesseract 등) — 판정은 `true`와 동일. OCR 할 쪽은 쪽 전체를, 텍스트층이 멀쩡한 쪽의
   *    글 없는 그림은 그림 영역마다 잘라 PNG 로 넘기고 결과를 그 그림 자리(표 칸 안 그림이면 그 칸 안)에 넣는다. 유니코드를 모르는 글자가
   *    든 줄도 하나씩 잘라 넘긴다(문서마다 1,000줄까지. 200줄을 넘는 쪽은 읽지 않는다). */
  ocr?: boolean | "force" | OcrProvider
  /** 실험적 스캔 전처리(기본 끔). 전체 쪽 OCR 입력의 워터마크를 약하게 한다.
   *  내장 OCR은 보정한 쪽의 글머리 기호를 원본에서 확인하고 ocrLines의 같은 행을 왼쪽부터 정렬한다.
   *  원본 이미지·표 괘선과 일반 쪽 그림은 유지한다. 외부 OCR은 본문에 겹친 짙은 회색 사선도 검사하고, 보정한 경우 PNG를 받는다. */
  ocrWatermark?: boolean
  /** 내장 OCR 이 인식한 줄을 결과 `ocrLines` 로 낸다 (PDF·이미지 입력, 기본 끔 — 끄면 산출 불변).
   *  `true`: 블록을 만드는 데 쓴 줄. `"all"`: 거기에 저신뢰(conf < 0.5)로 버린 줄도 `dropped: true` 로 함께.
   *  사용자 OcrProvider·HWP 삽입 그림 OCR 에는 줄 좌표가 없어 해당 없음 */
  ocrLines?: boolean | "all"
  /** `ocrLines` 의 연장 — 줄마다 인식 모델의 상위 읽기 후보를 이 개수까지 `candidates` 로 낸다 (1~5 정수, 기본 0 = 끔 — 끄면 출력 불변).
   *  `ocrLines` 와 함께 쓴다 */
  ocrLineCandidates?: number
  /** `ocrLines` 의 연장 — 줄마다 글자별 신뢰도·상자를 `chars` 로 낸다 (기본 끔 — 끄면 출력 불변). `true`: 글자만.
   *  1~5 정수: 글자마다 인식 모델이 다음으로 본 글자(대안)를 이 개수까지 함께. `ocrLines` 와 함께 쓴다 */
  ocrChars?: boolean | number
  /** PDF·이미지 입력의 페이지 래스터를 결과 `pageImages` 로 낸다 (기본 false, `ocr: false` 여도 낸다).
   *  `true`·`"png"`: PNG. `"webp"`: 무손실 WebP(optional dependency `sharp`, 없으면 PNG 로 내고 경고).
   *  `"watermark-reduced"`는 쪽마다 워터마크를 완화한 PNG 를 낸다. 원본 이미지·OCR 입력·좌표는 바꾸지 않는다.
   *  누적 128MB·래스터 픽셀 합계 10억(1,000페이지)에 닿은 뒤의 페이지는 빼고 경고(`SKIPPED_IMAGE`)한다 */
  pageImages?: boolean | "png" | "webp" | "watermark-reduced"
  /** 내장 OCR 글줄 검출 모델. 기본 `"mobile"`(PP-OCRv5 mobile det, ~5MB). `"server"`: PP-OCRv5 server det(~88MB, 첫 사용 시
   *  다운로드 — 작은 글자에 강하지만 느리다). `"medium"`: PP-OCRv6 medium det(~62MB, 첫 사용 시 다운로드 — 기울임·흐림·스캔·잡음 같은
   *  열화 입력에 강하고 깨끗한 PDF 는 기본이 낫다). 객체: 로컬 ONNX 파일(`path` 절대 경로 + `sha256` 필수, 다르면 로드 거부) */
  ocrDet?: "mobile" | "server" | "medium" | OcrModelFile
  /** 글줄 검출 입력 긴 변(px, 32~4096 정수). 기본 960 (PP-OCRv5 공식 resize_long) — 키우면 작은 글자를 더 잡고 느려진다 */
  ocrDetLongSide?: number
  /** 내장 OCR 글자 인식 모델. 기본은 PP-OCRv5 korean rec 로 읽고, 쪽 평균 확신도가 .9 아래인 쪽(손글씨 쪽)만 손글씨 rec v1.0 으로 다시 읽어
   *  확신도가 뚜렷이 오를 때 그 쪽을 바꾼다(문턱은 docs/usage.md. 손글씨 rec ~15MB 는 그런 쪽을 처음 만났을 때 받고, 받지 못하면 기본 rec 결과 그대로).
   *  `"printed"`: 기본 rec 만(손글씨 rec 를 받지도 쓰지도 않는다). `"handwriting"`: 손글씨·공문서·숫자·기호 데이터로 추가 학습한 한국어 rec v1.2
   *  (수기 서류용, 내장 사전 끝에 ₩·〃 를 더한 전용 사전). `"auto"`: 기본보다 너그러운 문턱(.90 아래·.06 상승)으로 손글씨 쪽을 v1.0 으로 바꾸고 모델을 미리 받는다.
   *  객체: 로컬 ONNX 파일(미세조정 rec 등) — `path` 절대 경로 + `sha256` 필수. 출력 클래스 수가 사전 + 2 여야 한다 */
  ocrRec?: "handwriting" | "auto" | "printed" | OcrModelFile
  /** 글자 인식 사전(PaddleOCR inference.yml 의 `PostProcess.character_dict`)을 로컬 파일로 — `path` 절대 경로 + `sha256` 필수.
   *  지정 안 하면 내장 한국어 사전(11,945자) */
  ocrRecDict?: OcrModelFile
  /** 진행률 콜백 — current: 현재 페이지/섹션, total: 전체 수 */
  onProgress?: (current: number, total: number) => void
  /** 취소 신호: `parse()` 가 쪽(PDF·OCR)·구역(HWP·HWPX)·시트(XLS·XLSX) 사이와 파싱 앞뒤에 보고, 취소되면 `signal.reason` 으로
   *  거부한다(결과 객체를 돌려주지 않는다). 형식별 함수(`parseHwpx` 등)는 보지 않는다. 수식 OCR 한 쪽 안처럼 쪽 사이가 아닌 일은 그 일이 끝난 뒤 멈춘다 */
  signal?: AbortSignal
  /** PDF 머리글/바닥글 자동 제거. false 면 지우지 않고 그 블록에 `running` 을 적는다 */
  removeHeaderFooter?: boolean
  /**
   * 위·아래첨자를 인라인 HTML `<sup>`·`<sub>` 로 표기 — 평문으로 펴면 "10⁴ m²" 가 "104 m2", "x_i" 가 "xi" 로 값이 바뀐다.
   * 기본: HWPX·HWP·DOCX 켬(글자 모양에 적힌 첨자), PDF 는 떼면 옆의 수가 다른 값이 되는 첨자만(글자 크기·기준선으로 추정한다.
   * "국비 1,172⁵⁰%" → "1,17250%", "10⁻³" → "10-3". 논문·수식 문서는 true 권장). false 면 모든 형식에서 평문. OCR 로 읽은 글은 늘 평문
   */
  scriptTags?: boolean
  /** 평문 Markdown — 그림 자리 표시·링크 URL·밑줄(`<u>`)·굵게(`**`) 표기를 빼고 글만 (제목·목록·표 구조는 유지).
   *  첨자 `<sup>`·`<sub>` 는 값이 남게 `10^4`·`H_2O` 로 편다. 이미지 바이트를 따로 저장하지 않는 색인·RAG 용. 기본 false. `blocks` IR 은 그대로 */
  plain?: boolean
  /** 폭을 맞추려고 한 글자씩 띄어 친 이름표를 Markdown 에서 붙인다("성 명" → "성명", "○ 사 업 비 : 3억원" → "○ 사업비 : 3억원"). 검색·요약·표 뽑기용.
   *  붙이는 자리는 둘: 표 칸(칸 안 줄) 전부가 한 글자씩 띄운 한글 2~6자인 곳, 줄 머리(글머리표·번호 뒤)의 그런 무리 바로 뒤가 쌍점인 곳.
   *  문장 속 한 글자 낱말("할 수"·"일 때")과 날짜·번호 기입 빈칸("년 월 일"·"제 호")은 그대로. 기본 false: 끄면 출력 불변(원문 빈칸 그대로).
   *  모든 형식이 같은 규칙을 지난다: 굵게 표기(`**`)나 묶음 빈칸이 낀 HWPX·HWP 이름표도 표기 없는 PDF 이름표와 같이 붙는다. `blocks` IR 은 그대로 */
  joinSpacedLabels?: boolean
  /** 모든 표를 HTML 로 — 파이프 표도 HTML 표로 옮기고, 표마다 태그를 한 줄씩 들여써 낸다(BeautifulSoup prettify 모양, 첫 행 `<th>`).
   *  HTML 표만 다루는 소비자·채점기용. 기본 false(병합·중첩 없는 표는 GFM 파이프 표) */
  htmlTables?: boolean
  /** HTML 표 셀의 `[텍스트](URL)`·URL 을 `<a href>` 로 — GFM 은 HTML 블록 안의 마크다운을 해석하지 않아 병합·중첩 표 셀의 링크가 뷰어에서
   *  눌리지 않는다. 안전한 스킴(http·https·mailto·tel, `#`)만. 기본 false — LLM·RAG 에는 주소를 두 번 싣는 표기라서 */
  htmlCellLinks?: boolean
  /** `"gfm"`: 모든 표를 HTML 없이 GFM 파이프 표로 — 세로 병합 칸은 덮인 행마다 같은 값, 가로 병합 칸은 시작 칸에만 값, 셀 안 표는 부모 표 뒤 독립 표로 꺼내고
   *  부모·자식 관계를 `<!-- <table id="t2" parent_id="t1" /> -->` 표지로 남긴다(RAG 색인용). 모든 칸이 머리 칸(`IRCell.isHeader`)인 행이 맨 위부터 두 줄 이상이면
   *  표 윗줄 표지에 `header_rows="2"` 처럼 그 수를 적는다(GFM 머리는 한 줄뿐이다. 모든 행이 머리 칸인 표에는 적지 않는다). `htmlTables: true` 와 함께 쓸 수 없다(`htmlTables: false` 는 된다). 기본: 병합·중첩 표는 HTML */
  tableFormat?: "gfm"
  /** 표 오른쪽 끝의 빈 열(서식 문서의 입력란) 보존 (#47).
   *  기본 false: 마크다운 가독성을 위해 후행 빈 열을 트림.
   *  HWPX·HWP 5.x 는 통째로 빈 1열 표(한 칸 입력 상자)도 HTML 표로 낸다 — 기본은 내지 않는다.
   *  양식 인식 경로(parse_form·fill)는 내부적으로 항상 켠다. */
  keepTrailingEmptyCols?: boolean
  /** 테두리가 안 보이는 틀 표 처리 (v4.17.0). 기본 `"visual"`: 보이는 대로 — 선이 없는 틀은 글로 풀고 선이 보이는 부분만 표로,
   *  칸으로 조립한 분수는 `$\frac{…}{…}$` 수식으로. `"keep"`: 종전대로 원본 표 구조 그대로(왕복 패치·양식 채우기처럼
   *  원본 표 서수가 필요한 경로). HWPX·HWP5·PDF. `"keep"` 에서는 `charts` 를 켜도 차트를 표로 내지 않는다(원본 표가 아니라 서수가 밀린다) */
  layoutTables?: "visual" | "keep"
  /** 구조 파싱 뒤 표를 의미표/레이아웃/불확실로 분류해 `IRTable.classification` 에 붙인다 (#76).
   *  기본 false — 기본 parse 출력 불변. 중첩표·셀 blocks·캡션 blocks 까지 재귀, 원문 순서는 바꾸지 않는다. */
  classifyTables?: boolean
  /** 문서 `blocks` 의 표마다 행별 원본 쪽 범위를 `IRTable.rowPages` 에 단다 (#373). 여러 쪽에 걸친 표에서 행 하나를 쪽과 함께 인용할 때.
   *  PDF 와 조판 쪽(`pageMode: "layout"`·`"reflow"`)의 HWP·HWPX. 기본 false, 끄면 출력 불변. 마크다운·쪽별 `pages` 는 켜도 그대로 */
  rowPages?: boolean
  /** 조판 캐시(줄 배치 정보)가 없어 쪽을 세지 못한 HWP·HWPX 구역을 kordoc 렌더러로 줄을 다시 짜서 쪽을 센다. 기본(안 줌·true) 켬: 다시 짠 구역이
   *  있으면 `pageMode: "reflow"`, 블록 `pageNumber`·`pageCount`·`pages` 필터가 다시 센 쪽을 따른다. true 를 주면 다시 짠 첫 쪽부터 PAGE_BOUNDARY_APPROXIMATE
   *  경고를 내고, 안 주면 이 안내 없이 pageMode 로만 알린다. 안 준 기본 경로에서 글이 40만 자를 넘거나 문단·표 칸이
   *  50,000개를 넘거나(렌더러 메모리, true 면 다시 짠다), 다시 짠 쪽이 500쪽이나 15초를 넘거나, 그린 쪽을 문단에 맞추지 못하거나, 표 칸 예산을 넘은 문서(TRUNCATED_TABLE)면 섹션 근사
   *  (`pageMode: "section"`)로 두고 그 사유를 같은 경고로 낸다.
   *  false 면 다시 짜지 않고 섹션 근사(4.26.3 까지의 기본). 조판 캐시로 모든 구역을 센 문서는 어느 값이든 출력이 같다. 글은 바뀌지 않고 쪽 정보만 바뀐다 */
  reflowPages?: boolean
  /** 빈 문단(텍스트 없는 hp:p) 보존 (#57). 기본 false: 종전대로 빈 문단 제거.
   *  켜면 본문은 `text: ""` paragraph 블록으로, 표 셀은 빈 줄로 순서대로 보존해
   *  "원문 문단 수 = 줄 수" 대응을 유지한다 (행 줄맞춤 서식 문서용).
   *  개체(표·이미지·글상자)만 있는 문단은 개체 출력이 따로 있어 대상이 아니다.
   *  현재 HWPX 경로 적용. */
  keepEmptyParagraphs?: boolean
  /** 미기입 누름틀 안내문도 마크다운에 낸다 (#92). 기본 false: 종전대로 뺀다(한컴은 화면에만 흐리게 보이고 인쇄하지 않는 글).
   *  빈 서식 문서에서 "이 칸에 무엇을 적나"(예: "학교명 기재 금지")가 안내문뿐일 때 켠다. HWPX·HWP5,
   *  DOCX(채우지 않은 콘텐츠 컨트롤 sdtPr > showingPlcHdr 의 안내문)·ODT(text:placeholder) */
  includeFieldPlaceholders?: boolean
  /** 메모(한글 "메모 넣기")를 마크다운 끝에 "메모" 절로 모아 낸다 (#180). 기본 false: 본문만, 메모는 결과 `memos` 로만. HWPX·HWP5·DOCX·XLSX·ODT·PPTX·PPT(슬라이드 메모) */
  memos?: boolean
  /** 비밀번호로 보호된 문서의 열기 암호.
   *  HWPX(ODF AES-256-CBC)·HWP3(DES) 지원. 한컴 DRM(문서 보안)은 별개라 해당 없음. */
  password?: string
  /** 원본 파일 경로 (DRM COM fallback에 필요, 내부 전용) */
  filePath?: string
  /**
   * DRM 걸린 HWPX·배포용 HWP 를 만나면 Windows 의 한컴오피스 한글을 자동화(COM)로 띄워 글을 읽는다(filePath 가 있을 때, 기본 true).
   * false 거나 환경 변수 KORDOC_NO_HANCOM=1 이면 한글을 띄우지 않고 DRM·배포용 안내로 끝낸다 (한글 창·프로세스를 띄우면 안 되는 서버·감싼 앱용)
   */
  hancomFallback?: boolean
  /**
   * PDF·이미지 수식 OCR 활성화 (기본 false). 이미지 입력은 같은 모델로 래스터의 수식 영역을 찾아 그 자리 OCR 글상자를
   * `$...$` 로 바꾼다(수식 구조가 있고 덮은 글이 한글 위주가 아닌 영역만 — src/ocr/image-formula.ts).
   *
   * 활성화 시 각 PDF 페이지를 이미지로 렌더링 → YOLOv8 기반 수식 영역 검출 →
   * TrOCR 기반 LaTeX 인식. 감지된 수식은 `$...$` (inline) / `$$...$$` (display) 로
   * 블록 텍스트에 삽입된다.
   *
   * 필수 optional 의존성: `onnxruntime-node`, `@huggingface/tokenizers`,
   * `sharp`. 미설치 시 parse 에 실패하지 않고 **경고만** 남기고
   * 수식 인식은 skip 한다 (일반 텍스트 추출은 정상 동작).
   *
   * 모델(~155MB) 은 첫 사용 시 HuggingFace 에서 자동 다운로드 되어
   * `~/.cache/kordoc/models/pix2text/` 에 SHA-256 검증과 함께 저장된다.
   */
  formulaOcr?: boolean
  /**
   * 레이아웃 표 페이지 반복 헤더(러닝 헤더) 정리 휴리스틱 활성화 (기본 false).
   *
   * 구형 HWP5 문서가 페이지마다 재삽입한 짧은 번호매김 러닝 헤더
   * ("2. 과제 구축 내용")를 최초 1회만 남기고 이후 중복을 제거한다.
   * 다만 페이지 위치 정보가 없는 HWP5 특성상 이 휴리스틱은 정당하게 반복되는
   * 번호매김 문단(예: 붙임/별지별 재번호 "1. 목적")도 삭제할 수 있어 opt-in 으로
   * 둔다. 활성 시 제거가 발생하면 HIDDEN_TEXT_FILTERED 경고를 남긴다.
   */
  dedupeRunningHeaders?: boolean
  /**
   * 추출된 이미지를 마크다운에 base64 data URI 로 인라인 (기본 false).
   *
   * 활성화 시 `![image](image_001.bmp)` 참조를 `![image](data:image/png;base64,...)` 로
   * 치환한다. 임베드된 BMP 는 PNG 로 무손실 압축 후 인라인하여 용량을 크게 줄인다.
   * 별도 이미지 파일 없이 자체 완결형 마크다운이 되어 MCP/AI 에이전트 소비에 적합하다.
   * (현재 HWP5 경로 지원)
   */
  inlineImages?: boolean
  /**
   * 이미지 바이트 추출 (기본 true). false 면 결과에 이미지 바이트를 싣지 않는다.
   * `images` 는 비고, 블록의 `imageData` 도 떼며, HWP5 `inlineImages` 도 무시한다.
   * 그림 자리 표시(`![image](…)`)는 마크다운·블록에 그대로 남아 위치는 알 수 있다.
   * PDF 는 큰 그림을 디코딩하지 않고 원본 바이트로 중복만 가린다. 자리 표시는 바이트를 뽑을 때와 같되, 풀어 봐야 아는
   * 깨진 그림에도 자리 표시가 남고 메모리 보호용 128MB 누적 상한은 걸리지 않아 그 상한 뒤의 그림도 남는다. DOCX 는 그림 파트(`word/media`·`word/embeddings`)를
   * 풀지 않고 ZIP 비압축 상한(100MB)에도 세지 않는다 (#108).
   *
   * 검색 색인처럼 글자만 필요한 호출자용이다. 그림이 많은 문서는 base64 로 불어난 이미지가
   * JSON 출력의 대부분을 차지했다 (PDF 실측 200MB → 9.5MB, CPU 시간 30% 감소). 본문 글자와
   * OCR 은 이 옵션과 무관하다.
   */
  images?: boolean
  /** 그림 속 QR 코드를 읽어 그림 블록 `qr` 과 Markdown 그림 자리 다음 줄에 값을 낸다 (#187). 기본 false — 끄면 출력 불변.
   *  모든 형식의 그림(HWP·HWPX·HWP3·DOCX·PPTX·PPT·ODT·PDF, XLSX·XLS 는 `xlsxImages` 를 켰을 때), `images: false` 여도 읽는다. optional dependency `zxing-wasm` 이 필요하다 */
  qrCodes?: boolean
  /** 그림 설명(대체 텍스트)을 그림 블록 `alt` 와 Markdown 그림 자리 다음 줄 "*그림: 설명*" 으로 낸다. 기본 false — 끄면 출력 불변.
   *  켜도 사람이 쓴 설명이 아닌 값은 뺀다: PowerPoint·Word 자동 생성 설명, 경로(드라이브 문자·\\·/ 로 시작), 그림 파일 이름, 숫자만, 문장 부호만.
   *  지금은 PPTX·DOCX·PPT·ODT·HWPX·HWP 와 XLSX·XLS(`xlsxImages` 를 켰을 때) 를 읽는다. `images: false` 여도 낸다 */
  imageAlt?: boolean
  /** XLSX·XLS 백분율 서식(내장 9·10, % 든 사용자 서식) 칸을 엑셀 화면처럼 "25%"·"12.34%" 로 낸다. 기본 false: 끄면 원래 값(0.25) 그대로 */
  xlsxPercent?: boolean
  /** XLSX·XLS 시트 그림(XLSX 그리기 파트의 xdr:pic, XLS 시트 MsoDrawing 의 그림 도형)을 시트 표 뒤 그림 블록과 결과 `images` 로 낸다.
   *  XLSX 칸 안에 넣은 그림(엑셀의 "셀에 배치"·IMAGE 함수)은 그 칸 글로: 저장된 "#VALUE!" 대신 `![image](이름)`.
   *  기본 false: 끄면 출력 불변(그림 파트를 읽지 않는다). 시트 그림은 본문 칸 밖 자료라 켤 때만 낸다 */
  xlsxImages?: boolean
  /** PPTX·PPT 슬라이드 안 도형을 읽는 순서 (#316). PPT 는 OfficeArtClientAnchor·OfficeArtChildAnchor 자리로 같은 규칙. 기본 `"xml"`: 슬라이드 XML 에 저장된 순서(만든 순서) 그대로.
   *  `"position"`: 화면 위 자리로 위→아래·왼→오른쪽, 제목 개체 틀 먼저. 그룹·mc:AlternateContent 는 한 덩어리로 놓고, 위치 없는 개체 틀은
   *  레이아웃·마스터 자리를 물려받는다. 겹쳐서 자를 수 없거나 위치를 모르는 도형이 있는 슬라이드·그룹 안은 저장 순서. `layoutTables: "keep"` 에서는 저장 순서 */
  pptxOrder?: "xml" | "position"
  /** 차트 값을 표로("차트: 제목 (종류)" 캡션, 항목 열 + 계열 열), SmartArt 를 중첩 목록으로 낸다. HWP·HWPX·DOCX·PPTX·XLSX·ODT(차트 개체의 자체 표).
   *  HWP·HWPX·PPT·PPTX·DOCX 안 엑셀 개체(OLE, BIFF8 통합 문서)도 시트 표로("엑셀 개체: 시트 이름" 캡션).
   *  기본 false — 끄면 출력 불변(차트는 본문 글이 아니라 별도 파트의 그림 자료다). `layoutTables: "keep"` 에서는 내지 않는다 */
  charts?: boolean
  /** HWP5·HWPX 차트를 쪽 끝의 그림으로 내보낸다. HWPX 기본 차트와 저장 위치가 확인된 HWP5 OLE 차트는 원본의 저장 쪽을 따른다.
   * 저장·조판 쪽 수가 다르고 위치를 확인할 수 없는 OLE 차트는 전체 변환 시 문서 끝에 놓고, `pages` 지정 시 생략한다.
   * 기본 false. `@rhwp/core` 와 `sharp` 가 필요하며 `images: false` 에서는 끈다. */
  chartImages?: boolean
  /**
   * 그림 형식 (#188). 기본(지정 안 함)은 LLM 이 읽는 형식으로 정규화한다 — 주요 LLM API(Claude·OpenAI·Gemini)가 모두 받는
   * PNG·JPEG·WebP 는 원본 바이트 그대로, 그 밖(BMP·GIF·TIFF·AVIF·HEIC·SVG)은 PNG. PDF 그림은 지금처럼 PNG. 이미지 파일 입력은 페이지마다 그 페이지 이미지.
   * 지정하면 모든 그림이 그 형식이다 — 파일명(`image_NNN.png`·`.webp`)·MIME·바이트가 같은 형식이고, 형식은 확장자가 아니라 바이트로 판정한다.
   * - `"png"`: PNG. 이미 PNG 인 그림은 바이트 그대로, BMP 는 kordoc 디코더, HEIC 는 optional dependency `libheif-js`, 그 밖(JPEG·GIF·TIFF·AVIF·WebP·SVG)은 sharp.
   * - `"webp"`: 무손실 WebP(`exact`). PDF 그림 200개 실측 25.5 → 14.8MB(58%), 인코딩 CPU 3.25 → 8.6초(4개 스레드로 경과 시간 2.58 → 2.1초).
   * 보이는 그림을 맞춘다: EXIF 회전 적용, ICC 프로필·CMYK 는 sRGB, 움직이는 GIF 는 첫 장, SVG 는 그린 그림.
   * 바꿀 수 없는 그림(WMF·EMF, 못 읽는 BMP 변형·손상, WebP 한도 16,383px 초과)은 원본 형식(PDF 는 PNG)으로 내고 경고(`SKIPPED_IMAGE`)한다.
   * HWP·HWPX·DOCX 2,782개(그림 6,412개) 실측: png 6,109개 바꿈·4,099 → 775MB, webp 5,680개 바꿈·4,099 → 504MB.
   * optional dependency `sharp` 가 필요하다(없으면 `"png"` 는 BMP·PNG 만 맞추고 경고). `images: false` 면 인코딩하지 않는다
   */
  imageFormat?: "png" | "webp"
  /**
   * PDF 그림 블록의 자리. 기본 `"page-end"` — 그 쪽 마지막 블록 뒤에 모으고 그림 블록에 `bbox` 가 없다(4.24.51 까지와 같다).
   * `"flow"` — 그림을 쪽 위 자리로 글 블록 사이에 끼운다: 같은 단(가로로 겹치는 블록)에서
   * 그림 위쪽 변 이상 높이에서 시작하는 마지막 블록 뒤, 그런 블록이 없으면 그 단의 첫 블록 앞. 쪽 안 그림은 위→아래·왼→오른 순서.
   * 표 칸 상자 안에 놓인 그림은 그 칸에 든다(칸 글에 `![image](이름)` 줄, 칸 `blocks` 에 그림 블록: HWPX 와 같은 꼴).
   * 그림 블록에 `bbox` 를 붙인다. 같은 그림을 여러 쪽에 다시 그리면 처음 나온 자리에만 블록이 생긴다.
   * 다른 형식은 원문 순서라 무관하다. 기본이 `"page-end"` 인 까닭: ODL 정답 마크다운에 그림 줄이 없어 `"flow"` 는 쪽 머리 로고가
   * 첫 제목 앞에 오는 등 제목 구조 점수만 깎는다(종합 .9649 → .9640, 글은 같음)
   */
  imagePlacement?: "page-end" | "flow"
  /**
   * 빈 그림 빼기 (기본 false — 출력 불변). 켜면 흰 바탕에 합성했을 때 거의 한 색인 그림(채널마다 최댓값−최솟값 24 이하:
   * 빈 판·단색 띠·옅은 그러데이션 배경)을 그림 블록·`images`·글에 박힌 참조에서 뺀다. 한 색에 투명도로 모양을 낸 아이콘은 남는다.
   * 그림 바이트를 낼 때만 본다(`images: false` 면 판정하지 않는다). 모든 형식. PDF 는 디코딩한 화소로 보고, 다른 형식은 원본 그림을
   * 풀어 본다(BMP 는 내장 디코더, 그 밖은 optional dependency `sharp`, WMF·EMF 는 남긴다). 번호(`image_NNN`)는 남은 그림으로 매긴다(PDF)
   */
  dropBlankImages?: boolean
  /**
   * PDF 문서당 그림 추출 개수 상한 (기본 200). 넘는 그림은 블록·바이트 모두 내지 않고 SKIPPED_IMAGE 경고에 생략한 쪽 범위를 적는다.
   * 그림 하나가 띠 조각 여럿으로 저장된 긴 문서에서 뒤쪽 그림까지 받으려면 올린다 (#294). PDF 전용
   */
  maxImages?: number
  /** PDF 문서당 추출 그림 누적 바이트 상한 (기본 128MB = 134,217,728). PDF 전용 (#294) */
  maxImageBytes?: number
  /**
   * PDF 표 감지 활성화 (기본 true). false 면 선 기반 그리드·클러스터 표 감지를 모두 끄고
   * 자연 읽기순 텍스트만 뽑는다 (#64).
   *
   * 시각적 테두리 박스(시험지 안내문·보기 상자)가 표로 잡히면 주변 본문이 셀 매핑으로
   * 끌려 들어가 문항 순서가 뒤집히는데, 표가 애초에 필요 없는 텍스트 중심 사용처에는
   * 우회 수단이 없었다. 표가 실제로 있는 문서에 켜면 표 구조가 문단으로 흩어지므로
   * 문서 종류를 아는 호출자만 쓰는 opt-out 이다. PDF 전용 — 다른 포맷은 무시.
   */
  tables?: boolean
}

// ─── 파싱 경고 ──────────────────────────────────────

/** 파싱 중 스킵/실패한 요소 보고 */
export interface ParseWarning {
  /** 관련 페이지 번호 (알 수 있는 경우) */
  page?: number
  /** 경고 메시지 */
  message: string
  /** 구조화된 경고 코드 */
  code: WarningCode
}

export type WarningCode =
  | "SKIPPED_IMAGE"
  | "SKIPPED_OLE"
  | "TRUNCATED_TABLE"
  /** 유니코드를 모르는 글자를 OCR 로 읽지 못해 텍스트층을 그대로 냈다 (쪽마다 하나) */
  | "OCR_FALLBACK"
  | "UNSUPPORTED_ELEMENT"
  | "BROKEN_ZIP_RECOVERY"
  | "HIDDEN_TEXT_FILTERED"
  | "MALFORMED_XML"
  | "PARTIAL_PARSE"
  | "LENIENT_CFB_RECOVERY"
  | "NEEDS_OCR"
  | "OCR_FAILED"
  /** 쪽 전체를 OCR 로 읽었거나(문서에 하나), 유니코드를 모르는 글자만 OCR 로 채웠다(쪽마다 하나, 채운 글자 수) */
  | "OCR_APPLIED"
  | "OCR_LOW_CONF"
  /** 붉은 도장(직인·간인)이 찍힌 자리를 붉은 잉크를 빼고 읽었다. 도장 글은 결과에 없다 (쪽마다 하나) */
  | "OCR_STAMP"
  /** 쪽 위아래 가장자리의 철 구멍 자국이나 점으로 찍은 로고가 "C"·"O" 로 읽혀 결과에서 뺐다 (쪽마다 하나). 뺀 줄은 `ocrLines: "all"` 에 `dropped` 로 있다 */
  | "OCR_MARGIN_GLYPH"
  /** 스캔 그림에 다른 프로그램의 OCR 글이 숨은 글자층으로 얹힌 쪽을 그 글자층 그대로 냈다. 오독이 있을 수 있고 `ocr: true` 면 그림에서 다시 읽는다 (문서에 하나) */
  | "SCAN_TEXT_LAYER"
  | "COM_EMPTY"
  | "DRM_COM_FALLBACK"
  /** 조판 캐시 없는 섹션 단위 필터(#66) 또는 표 내부 경계 누락 가능성(#369, page부터 근사) */
  | "PAGE_BOUNDARY_APPROXIMATE"
  /** 보이지 않게 적힌 글(흰 바탕의 흰 글자·3pt 미만 글자, PDF 는 그리지 않는 글자, 엑셀은 숨긴 시트·행·열)이 본문에 그대로 들어 있다. 글은 빼지 않는다: 4자 이상인 곳마다 경고 하나(20곳까지),
   *  더 짧은 곳은 합쳐 20자 이상일 때 한 줄. 자리는 짧은 곳까지 모두 `IRBlock.invisibleText` */
  | "INVISIBLE_TEXT"

/** 문서 구조 (헤딩 트리) */
export interface OutlineItem {
  level: number
  text: string
  pageNumber?: number
}

// ─── 에러 코드 ──────────────────────────────────────

/** 구조화된 에러 코드 — 프로그래밍적 에러 핸들링용 */
export type ErrorCode =
  | "EMPTY_INPUT"
  | "UNSUPPORTED_FORMAT"
  | "ENCRYPTED"
  | "DRM_PROTECTED"
  | "CORRUPTED"
  | "DECOMPRESSION_BOMB"
  | "ZIP_BOMB"
  | "IMAGE_BASED_PDF"
  | "NO_SECTIONS"
  | "PARSE_ERROR"
  | "MISSING_DEPENDENCY"
  /** 결과 직렬화가 런타임 문자열 한계를 넘음 — 이미지 다량 문서의 JSON 출력 (#65) */
  | "OUTPUT_TOO_LARGE"
  /** 입력 경로가 존재하지 않음(ENOENT) — 문서 파싱 이전 단계의 실패 */
  | "FILE_NOT_FOUND"

// ─── 파싱 결과 (discriminated union) ────────────────

/** 감지된 파일 형식 */
export type FileType = "hwpx" | "hwp" | "hwp3" | "hwpml" | "pdf" | "xlsx" | "xls" | "docx" | "pptx" | "ppt" | "odt" | "image" | "unknown"

interface ParseResultBase {
  fileType: FileType
  /** 페이지/섹션 수 — PDF: 실제 페이지 수, HWP/HWPX: 섹션 수, XLSX: 시트 수 */
  pageCount?: number
  /** 이미지 기반 PDF 여부 (텍스트 추출 불가) */
  isImageBased?: boolean
}

export interface ParseSuccess extends ParseResultBase {
  success: true
  /** 추출된 마크다운 텍스트 */
  markdown: string
  /**
   * 중간 표현 블록 (구조화된 데이터 접근용).
   * 블록은 문서(원문) 읽기 순서를 따른다 — 한 문단 안에 글자취급(treatAsChar)
   * 표와 텍스트가 섞여 있어도 배치 순서대로 방출된다 (v4.2.3, #50).
   */
  blocks: IRBlock[]
  /** 문서 메타데이터 */
  metadata?: DocumentMetadata
  /** 문서 구조 (헤딩 트리) — v2.0 */
  outline?: OutlineItem[]
  /** 파싱 중 발생한 경고 — v2.0 */
  warnings?: ParseWarning[]
  /** 추출된 이미지 목록 — 마크다운에서 파일명으로 참조됨 */
  images?: ExtractedImage[]
  /**
   * 페이지별 마크다운 (#68) — `blocks` 의 `pageNumber` 로 갈라 페이지마다 다시
   * 마크다운을 만든 것. 페이지 경계는 `metadata.pageMode` 와 PAGE_BOUNDARY_APPROXIMATE 경고를 함께 확인한다
   * ("layout" = 조판 정보 기준, "section" = 섹션 근사). `pages` 옵션으로 범위를
   * 줄이면 그 범위만 담긴다. 페이지 번호를 매기지 않는 문서(Word 조판 표지가 없는 DOCX 등)에서는 없고,
   * XLSX 는 `pageCount` 와 같은 의미로 시트 한 장이 한 쪽이다.
   *
   * 여러 페이지에 걸친 표는 `blocks` 에서 시작 페이지 한 블록이다. PDF 와 HWP/HWPX("layout")는 여기서
   * 행이 놓인 쪽마다 표를 갈라 싣고(#136, #369), 그 밖의 형식은 표가 이어지는 중간 페이지의 `markdown` 이
   * 빈 문자열일 수 있다 (현 IR 구조의 한계).
   */
  pages?: PageMarkdown[]
  /** 페이지별 텍스트 품질 신호 — PDF에서만 제공 */
  pageQuality?: PageQuality[]
  /** 문서 단위 품질 요약 — PDF에서만 제공 */
  qualitySummary?: DocumentQualitySummary
  /** 내장 OCR 이 읽은 쪽별 글줄 — `ocrLines` 옵션을 켠 PDF·이미지 입력에서만(OCR 을 돌린 쪽이 없으면 빈 배열). 쪽 번호 순 */
  ocrLines?: OcrPageLines[]
  /** PDF·이미지에서 내보낸 쪽 그림. `pageImages`를 켜면 OCR 사용 여부와 관계없이 쪽 번호 순으로 담는다 */
  pageImages?: PageImage[]
  /** 문서의 메모(한글 "메모 넣기"). 메모가 있는 HWPX·HWP5·DOCX(메모)·XLSX(칸 메모)·ODT(office:annotation)·PPTX·PPT(슬라이드 메모) 문서에서만, 문서 순서 (#180). 본문 마크다운에는 섞지 않는다
   *  (`memos` 옵션을 켜면 끝에 모아 낸다) */
  memos?: MemoNote[]
}

/** 메모 하나 (#180) */
export interface MemoNote {
  /** 메모 글 — 메모 안 문단은 줄바꿈으로 잇는다 */
  text: string
  /** 메모가 붙은 본문 글 (한글이 메모 범위로 칠한 글). 2,000자를 넘으면 앞 2,000자 */
  anchor: string
  /** 메모가 붙은 문단의 글 (표 칸 안이면 그 칸 문단). 문단이 2,000자를 넘으면 메모 자리 앞 500자부터 `anchor` 뒤 500자까지만 싣는다
   *  (한 문단에 메모가 많아도 결과가 메모 수 × 문단 길이로 커지지 않게) */
  paragraph: string
  /** `paragraph` 안에서 `anchor` 가 시작하는 글자 위치 (문단을 줄였으면 줄인 글 기준) */
  offset: number
  /** 메모가 붙은 문단이 든 블록의 `blocks` 순번 (표 칸 안이면 그 표 블록) — 못 찾으면 없음 */
  blockIndex?: number
  /** 작성자 */
  author?: string
  /** 만든 시각 (ISO 8601) */
  createdAt?: string
  /** 문서 안 메모 번호 */
  number?: number
}

/** 로컬 OCR 모델 파일 — 엔진은 로드 전에 SHA-256 을 대조하고 다르면 거부한다 */
export interface OcrModelFile {
  /** 절대 경로 */
  path: string
  /** 기대 SHA-256 (16진 소문자 64자) */
  sha256: string
}

/**
 * OCR 쪽 하나의 글줄. 좌표는 OCR 래스터 픽셀(왼쪽 위 원점, y 아래로)이다 — PDF 는 쪽을 `scale` 배(기본 3 = 216dpi)로 그린 래스터,
 * 이미지는 EXIF 방향대로 세운 이미지 자체(24MP 를 넘어 줄였으면 줄인 크기 — `width`·`height` 로 안다).
 * 블록 `bbox`(PDF pt, 아래 원점)로 옮기려면 `x / scale`, `pageHeightPt − (y + h) / scale`.
 */
export interface OcrPageLines {
  pageNumber: number
  /** 래스터 폭·높이 (px) */
  width: number
  height: number
  /** 래스터 px / PDF pt (이미지는 메타데이터 DPI·판형으로 추정한 값) */
  scale: number
  /** 기울기 보정으로 래스터를 돌린 각(°, 양수 = 반시계로 세움). 좌표는 돌린 래스터 기준 — 보정하지 않았으면 0.
   *  입력 좌표로는 θ = deskewAngle, (cx, cy) = ((width−1)/2, (height−1)/2) 로 x₀ = cx + (x−cx)cosθ − (y−cy)sinθ, y₀ = cy + (x−cx)sinθ + (y−cy)cosθ */
  deskewAngle: number
  /** 글줄 기울기가 위아래로 달라(휴대폰으로 비스듬히 찍은 쪽) 행마다 세로로 밀어 편 쪽만. 좌표는 편 래스터 기준이고, 원근에 회전이 겹친 쪽은 deskewAngle 만큼 먼저 돌린 뒤 폈다
   *  (입력 좌표로는 이 펴기를 먼저 되돌리고 deskewAngle 회전을 나중에 되돌린다).
   *  knots 는 [행 y(px), 그 행의 기울기 θ(°, deskewAngle 과 같은 뜻)] 이고 θ(y) 는 기준점 사이를 잇는 구간 직선(바깥은 끝 기준점 각)이다.
   *  입력 좌표로는 x₀ = x, y₀ = y + (x − cx)·tan θ(y) */
  dewarp?: { cx: number; knots: Array<[number, number]> }
  /** 텍스트층이 있는 쪽이라 그림 영역만 읽었다 — 원본 PDF 좌표를 유지하고 deskewAngle은 0, 그 영역 안 줄만 담긴다 */
  regionsOnly?: true
  /** 붉은 잉크를 빼고 읽은 도장 자리(여유를 조금 둔 상자). 겹친 줄은 도장에 가려 잘못 읽었을 수 있다 */
  stamps?: Array<{ x: number; y: number; w: number; h: number }>
  /** 위→아래, 왼→오른 순 */
  lines: OcrLine[]
}

export interface OcrLine {
  text: string
  /** 잉크 외곽 상자 (래스터 px) */
  box: { x: number; y: number; w: number; h: number }
  /** CTC 평균 신뢰도 0~1 */
  confidence: number
  /** 저신뢰로 버렸거나 가장자리의 둥근 무늬(OCR_MARGIN_GLYPH)라 블록에 들어가지 않은 줄 (`ocrLines: "all"` 일 때만) */
  dropped?: true
  /** 인식 모델의 읽기 후보, 확률 내림차순 (`ocrLineCandidates` 를 켰을 때만). 줄 상자 하나를 읽어 그대로 낸 줄에만 있다 —
   *  이어 붙였거나 다시 읽어 고친 줄에는 없다 */
  candidates?: OcrLineCandidate[]
  /** 글자마다 신뢰도·상자 (`ocrChars` 를 켰을 때만). 이으면 `text` 와 같다 — 표기 후처리로 글이 바뀌었거나, 이어 붙였거나 다시 읽어
   *  고쳤거나, 세로로 돌려 읽은 줄에는 없다 */
  chars?: OcrChar[]
}

/** OCR 줄의 글자 하나 */
export interface OcrChar {
  /** 글자 하나 (코드 포인트 하나, 공백 포함) */
  text: string
  /** 글자 상자 (래스터 px). 세로는 줄 상자 그대로, 가로는 인식 시점으로 나눈 근사다 — 글자 모양을 잰 것이 아니다 */
  box: { x: number; y: number; w: number; h: number }
  /** 이 글자를 고른 CTC 시점의 확률 0~1 — 줄의 `confidence` 는 이 값을 글자마다 평균한 것이다 */
  confidence: number
  /** 같은 시점에서 다음으로 확률이 높은 글자, 확률 내림차순 (`ocrChars` 가 1~5 일 때, 0.001 이상만) */
  alternatives?: OcrCharAlternative[]
}

/** 글자 대안 — `confidence` 는 고른 글자의 `confidence` 와 같은 시점·같은 척도다 */
export interface OcrCharAlternative {
  text: string
  confidence: number
}

/** OCR 줄의 읽기 후보. `text` 는 표기 후처리 전의 인식 결과(앞뒤 공백만 뗌)라 줄의 `text` 와 기호·글머리에서 다를 수 있다.
 *  `probability` 는 그 읽기의 확률(같은 글이 되는 CTC 정렬을 모두 더한 값, 0~1)이라 같은 줄의 후보끼리 견줄 수 있다 — 줄의 `confidence`(가장 유력한 정렬에서 글자별 최고 확률의 평균)와는 다른 척도 */
export interface OcrLineCandidate {
  text: string
  probability: number
}

/** 페이지 래스터 하나 (ParseSuccess.pageImages 항목) — `OcrPageLines` 의 좌표가 가리키는 래스터다. 이미지 입력은 EXIF 방향대로 세운
 *  이미지(OCR 이 기울기를 보정했으면 보정한 것), PDF 는 OCR 배율로 렌더링한 페이지. `filename`·`mimeType`·`data` 는 `ExtractedImage` 와 같다 */
export interface PageImage {
  pageNumber: number
  /** 예: page_001.png */
  filename: string
  /** 래스터 폭·높이 (px) */
  width: number
  height: number
  mimeType: "image/png" | "image/webp"
  data: Uint8Array
}

/** 페이지 한 장의 마크다운 (#68). ParseSuccess.pages 항목. */
export interface PageMarkdown {
  /** 원본 페이지 번호 (1-based) */
  pageNumber: number
  /** 그 페이지 블록만으로 만든 마크다운. 블록이 없으면 빈 문자열 */
  markdown: string
}

/** 페이지별 텍스트 품질 신호 (PDF 전용). 자세한 설명은 src/pdf/quality.ts */
export interface PageQuality {
  page: number
  textChars: number
  hangulRatio: number
  controlCharRatio: number
  replacementCharRatio: number
  puaRatio: number
  needsOcr: boolean
  ocrReason?: "vector_text" | "low_text" | "high_pua" | "high_control" | "high_replacement" | "garbled_hangul"
  /** 이 쪽의 본문에 OCR 결과를 반영했으면 true */
  ocrApplied?: boolean
}

/** 문서 단위 품질 요약 (PDF 전용). */
export interface DocumentQualitySummary {
  totalPages: number
  totalTextChars: number
  avgHangulRatio: number
  avgControlCharRatio: number
  avgReplacementCharRatio: number
  avgPuaRatio: number
  lowTextPageCount: number
  highPuaPageCount: number
  needsOcr: boolean
  ocrCandidatePages: number[]
}

/** 추출된 이미지 — ParseSuccess.images에 포함 */
export interface ExtractedImage {
  /** 마크다운에서 참조되는 파일명 (예: image_001.png) */
  filename: string
  /** 이미지 바이너리 */
  data: Uint8Array
  /** MIME 타입 */
  mimeType: string
  /** 원본 컨테이너 내 항목명 (HWPX/DOCX ZIP 경로, HWP5 BinData 스토리지명 — PDF 등 합성 이미지는 없음, #70) */
  source?: string
}

export interface ParseFailure extends ParseResultBase {
  success: false
  /** 오류 메시지 */
  error: string
  /** 구조화된 에러 코드 */
  code?: ErrorCode
}

export type ParseResult = ParseSuccess | ParseFailure

// ─── 문서 비교 (Diff) ───────────────────────────────

export type DiffChangeType = "added" | "removed" | "modified" | "unchanged"

export interface BlockDiff {
  type: DiffChangeType
  /** 원본 블록 (added이면 undefined) */
  before?: IRBlock
  /** 변경 후 블록 (removed이면 undefined) */
  after?: IRBlock
  /**
   * modified 테이블의 셀 단위 diff. 두 표 차원이 크게 달라 칸 diff 가 (두 표 행 수 합) × (큰 열 수) 로 두 표 칸 수 합의 2배(작은 표는 256칸)를
   * 넘는 짝(예: 1×200 표와 2,000×1 표)은 없다. 그때는 before·after 표와 similarity 로 본다
   */
  cellDiffs?: CellDiff[][]
  /** 유사도 (0-1) */
  similarity?: number
  /**
   * 본문 밖 글이면 그 종류: 메모(`"memo"`) 또는 한글 숨은 설명(`"hiddenComment"`). 이때 before·after 는 문서의 블록이 아니라
   * "[메모] 메모 글 「붙은 글」"·"[숨은 설명] 글" 을 담은 문단이다. `compare` 만 내고, 본문 블록 뒤에 온다
   */
  source?: "memo" | "hiddenComment"
}

export interface CellDiff {
  type: DiffChangeType
  before?: string
  after?: string
}

export interface DiffResult {
  stats: { added: number; removed: number; modified: number; unchanged: number }
  diffs: BlockDiff[]
}

// ─── 라운드트립 패치 (v3.0) ─────────────────────────

/**
 * 패치 건너뜀 사유 코드. reason 문장은 사람이 읽는 글이라 다듬을 수 있고, 코드는 바뀌지 않는다(쓰는 쪽은 코드로 가른다).
 * 같은 사유의 문장 여럿이 한 코드로 묶인다. 목록과 뜻은 docs/usage.md 「건너뜀 사유 코드」 표와 같다(tests/patch-skip-code.test.ts 가 대조)
 */
export const PATCH_SKIP_CODES = [
  // 편집 값
  "BLOCK_OUT_OF_RANGE", // 블록 번호가 문서 범위 밖
  "CELL_OUT_OF_RANGE", // 칸 좌표가 표 범위 밖
  "DUPLICATE_EDIT", // 같은 블록·칸·문단을 두 번 고침. 먼저 것만 적용
  "EDIT_FORMAT", // 편집 값의 꼴이 틀림(글이 문자열이 아님, 표 블록에 칸 편집이 아님, 편집한 HTML 표를 못 읽음)
  // 원문 자리
  "SOURCE_MAP_MISS", // 문단·블록·구역의 원문 자리를 찾지 못함(머리말·글상자·캡션 영역, 글 불일치)
  "TABLE_MAP_MISS", // 표를 원문 표와 맞대지 못함(표 수·좌표·칸 경계 불일치)
  "CELL_MAP_MISS", // 칸을 원문 칸과 맞대지 못함(좌표·글 불일치)
  "MERGED_CELL", // 병합에 가려진 칸
  "COARSE_ALIGN", // 편집이 많은 큰 문서라 짝이 미덥지 않은 블록
  "VERIFY_MISMATCH", // 고친 뒤 다시 읽은 글이 편집과 달라 되돌림
  // 고칠 수 없는 글·블록
  "UNSUPPORTED_BLOCK", // 고칠 수 없는 종류의 블록(그림·구분선 등)이거나 그 블록에 맞지 않는 편집
  "CAPTION_EDIT", // 표 캡션
  "BLOCK_KIND_CHANGE", // 블록 종류 바꾸기(문단 ↔ 표 등)
  "STYLE_ONLY", // 글은 그대로 두고 서식·제목 수준만 바꾼 편집
  "STYLE_NOT_APPLIED", // 글은 넣었으나 강조·첨자 서식이나 제목·인용 모양을 만들지 못함(부분 적용)
  "MATH_EDIT", // 수식 고치기·넣기·지우기
  "INLINE_OBJECT", // 수식·겹친 글자·양식 개체·누름틀 자리에 걸친 편집
  "CONTROL_CHAR", // 제어 문자(탭·필드 등)가 든 새 글이나 문단
  "RANGE_TAG", // 범위 태그(형광펜·글자 스타일) 문단을 통째로 바꾸는 편집
  "WHITESPACE_UNSTABLE", // 다시 읽으면 다른 글이 되는 글(개체 대체 글 "사각형입니다." 등). 빈칸만 달라지는 글은 쓴 대로 넣음
  "FORCED_LINE_BREAK", // 강제 줄바꿈이 든 문단·칸의 줄 경계를 지킬 수 없음
  "PARA_SPLIT", // 한 문단이 여러 블록으로 나뉜 조각의 부분 수정
  "HEAD_MARKER", // 문단 머리 기호(글머리표·자동 번호·체크 상자)는 문단 모양이라 글만 적용(부분 적용). 체크 상자를 켜거나 끄기만 한 편집은 적용하지 않음
  "HWP_RECORD_UNSAFE", // HWP 5.x 레코드 구성이 예상과 달라 안전하게 고칠 수 없음
  "TEXT_SLOT_MISSING", // 글을 넣을 문단·글 자리를 만들 수 없음(문단 없는 빈 칸 등)
  // 각주
  "FOOTNOTE_MARK", // 각주 표기·참조 부호 지우기. 각주는 두고 본문만 적용
  "FOOTNOTE_TEXT", // 각주 글 편집을 반영하지 못함. 본문만 적용
  // 표 칸
  "CELL_COMPLEX", // 중첩 표·글상자·서식 조각이 든 칸이라 글 자리를 믿을 수 없음
  "CELL_IMAGE", // 칸 안 그림 바꾸기
  "CELL_OBJECT_MOVE", // 칸 안 그림·표의 자리 옮기기. 원래 자리에 둠
  "NESTED_TABLE", // 중첩 표 넣기·지우기, 너무 깊은 중첩
  "CELL_LINE_CHANGE", // 칸 안 줄(문단) 수를 바꾸는 편집을 반영하지 못함
  "CELL_LINE_MERGED", // 칸에 더한 줄을 새 문단 대신 마지막 문단에 합쳐 넣음(부분 적용)
  "CELL_LINE_LEFT_EMPTY", // 칸에서 지운 줄의 문단이 빈 문단으로 남음(부분 적용)
  "NO_EDITABLE_CELL", // 고칠 수 있는 칸이 없는 표(편집 가능성 판정에만 나옴)
  // 표 구조
  "TABLE_STRUCTURE", // 열 수·칸 수·병합 바꾸기
  "TABLE_ROW_CHANGE", // 행 넣기·지우기를 반영하지 못함
  "TABLE_ROW_KEPT", // 1열 표에서 지운 행이 빈 행으로 남음(부분 적용)
  "EMPTY_TABLE", // 내용이 없는 새 표
  "TABLE_BORDER_MISSING", // 새 표의 테두리 정의를 만들 수 없음
  // 블록 넣기·지우기
  "STRUCTURE_OFF_ADD", // structure: false 라 블록 넣기를 건너뜀
  "STRUCTURE_OFF_REMOVE", // structure: false 라 블록 지우기를 건너뜀
  "BLOCK_ADD_UNSUPPORTED", // 이 블록은 넣을 수 없음(종류·자리·본뜰 문단)
  "BLOCK_REMOVE_UNSUPPORTED", // 이 블록은 지울 수 없음(종류·자리·개체가 든 문단)
  "OBJECT_PARA_TEXT_ONLY", // 개체·구역 정의가 든 문단은 두고 글만 비움(부분 적용)
  "NEW_PARA_PLACEMENT", // 새 문단이 편집본과 다른 자리에 들어감(부분 적용)
  "NEW_HEADING_PLAIN", // 본뜰 제목 문단이 없어 새 제목을 본문 모양으로 넣음(부분 적용)
  // 그림·링크
  "IMAGE_SWAP_NOT_FOUND", // 바꿀 원본 그림 자리를 찾지 못함
  "IMAGE_SWAP_SHARED", // 같은 그림을 여러 곳에서 써 한 곳만 바꿀 수 없음
  "IMAGE_SWAP_NO_FILE", // 새 그림 파일을 읽지 못함
  "IMAGE_SWAP_FORMAT", // 바꿀 수 없는 그림 형식
  "IMAGE_SWAP_FAILED", // 그림을 바꾸는 중 오류
  "LINK_AS_TEXT", // 링크를 하이퍼링크로 만들지 못해 글자 그대로 넣음(부분 적용)
] as const

export type PatchSkipCode = typeof PATCH_SKIP_CODES[number]

/** 패치 중 매핑 실패/미지원으로 건너뛴 항목 — silent 실패 금지 */
export interface PatchSkip {
  /** 건너뛴 사유의 안정된 코드 (PATCH_SKIP_CODES). 쓰는 쪽은 reason 문장이 아니라 이 값으로 가른다 */
  reasonCode: PatchSkipCode
  /** 건너뛴 사유 */
  reason: string
  /** 원본 쪽 내용 요약 (최대 80자) */
  before?: string
  /** 편집 쪽 내용 요약 (최대 80자) */
  after?: string
  /**
   * 부분 적용 표시 — 변경이 적용은 됐지만(applied 계상) 편집 원형 그대로는
   * 아님 (예: 셀 내 줄 추가를 마지막 문단에 병합). 완전 미적용 skip과 구분.
   */
  partial?: boolean
}

/** patchHwpx 옵션 */
export interface PatchOptions {
  /** 패치 후 재파싱 자동 검증 (기본 true) */
  verify?: boolean
  /**
   * 문단 추가·삭제 반영 (HWPX, 기본 true) — 추가 문단은 같은 항목 부호(□·○·-·1.·가. …)를 단 원본 문단을 복제해
   * 견본 서식 그대로 쓴다. false 면 추가·삭제를 건너뛰고 skipped 로 보고한다 (HWP 5.x 는 늘 건너뜀)
   */
  structure?: boolean
  /**
   * HWP 5.x: 글이 바뀐 문단의 줄 나눔 정보(PARA_LINE_SEG)를 남긴다 (기본 false — 지워서 한컴이 새 글에 맞게 다시 짜게 한다).
   * 남기면 원본 줄 위치에서 끊겨 줄 앞 빈칸·마침표가 생길 수 있다. HWPX 는 늘 지운다(어긋난 캐시는 한컴 변조 경고)
   */
  keepLineseg?: boolean
  /**
   * 그림 교체용 새 그림 (#271): 편집본에서 그림 경로만 바꾼 곳(본문 그림 줄·표 칸 그림)은 개체 틀을 그대로 두고 그림 데이터만 바꾼다.
   * 마크다운에 쓴 경로 → 바이트, 또는 경로를 받아 바이트를 돌려주는 함수. 없으면 그림 변경은 건너뛴다.
   * 같은 그림을 문서 여러 곳에서 쓰면 바꾸지 않는다. CLI `kordoc patch` 는 편집 마크다운 파일 폴더 기준으로 읽는다
   */
  images?: Record<string, Uint8Array> | ((url: string) => Promise<Uint8Array | undefined> | Uint8Array | undefined)
}

/** patchHwpx / patchBlocks 결과 */
export interface PatchResult {
  success: boolean
  /** 패치된 HWPX (success=true) */
  data?: Uint8Array
  /** 적용된 변경 수 */
  applied: number
  /** 매핑 실패 항목 (이유 포함) */
  skipped: PatchSkip[]
  /**
   * 무손실 검증 (patchHwpx/patchHwp 전용): 패치본 재파싱 vs 편집 마크다운의
   * 잔차 diff — modified/added/removed가 0이어야 의도가 전부 반영된 것.
   * session.patchBlocks는 이 필드를 채우지 않는다 (changes 참조).
   */
  verification?: DiffResult
  /**
   * 변경 가시화 (session.patchBlocks 전용): 패치 전 → 후 문서 diff —
   * 적용된 편집 수만큼 modified가 나오는 것이 정상. verification과 의미가
   * 정반대이므로 혼용 금지.
   */
  changes?: DiffResult
  /** 적용은 됐지만 알아야 할 것 (patchHwp — 변경 추적 문서의 추적 표시를 끈 경우 등) */
  warnings?: string[]
  /** 실패 사유 (success=false) */
  error?: string
}

// ─── 양식 인식 ──────────────────────────────────────

export interface FormField {
  label: string
  value: string
  /** 0-based 소스 행 */
  row: number
  /** 0-based 소스 열 */
  col: number
  /** 매칭된 입력 키(정규화) — 모호 라벨 거부 가드(fillWithUniqueGuard)의 집계 기준 */
  key?: string
  /** 채우기 결과 전용: 값을 쓴 칸 — 표 번호(문서 순서, 중첩표 포함 0-based. 머리말·꼬리말 안 표는 본문 표 뒤)와 그 표의 격자 행·열(0-based).
   *  표 밖 본문·누름틀 채움은 없다. row/col 은 경로에 따라 라벨 칸 좌표라 대상 칸은 이것으로 본다 (#145) */
  target?: { table: number; row: number; col: number }
  /** 매칭 근거. `clickhere`(누름틀 name·`{{변수}}` 이름 정확 일치)는 서식 제작자가 선언한 계약이라
   *  여러 곳에 같은 이름이 있어도 "모호"가 아니다 — 모호 라벨 거부 집계에서 제외된다.
   *  (머리말·본문에 같은 이름의 누름틀을 두는 서식이 실제로 있다) */
  source?: "clickhere"
  /** 채우기 결과 전용: 값으로 바꾸기 전에 그 자리에 있던 글. 빈 자리와 "○○○" 같은 본보기 글자에 적었으면 없다. 이름으로 알아보지 못한 옆 칸 이름을 덮었는지 이것으로 본다 */
  replaced?: string
}

export interface FormResult {
  fields: FormField[]
  /** 양식 확신도 (0-1) */
  confidence: number
}

// ─── OCR 프로바이더 ─────────────────────────────────

/** 사용자 제공 OCR 함수 — 페이지 이미지를 받아 텍스트 반환.
 *  PDF 경로는 항상 "image/png", 이미지 직접 입력 경로는 PNG·JPEG·WebP 면 원본 그대로, 그 밖(TIFF·GIF·AVIF·HEIC·BMP·PCX·DCX)은 해당 페이지를 PNG 로 변환해 전달.
 *  area 는 넘긴 이미지의 범위 — 쪽 전체("page"), 쪽 안의 그림("image"), 글 한 줄("line"). VLM 처럼 범위마다 프롬프트를 바꿀 때 쓴다.
 *  이미지 파일과 HWP·HWPX 에 삽입된 그림은 "page" 로 넘긴다. */
export type OcrProvider = (
  pageImage: Uint8Array,
  pageNumber: number,
  mimeType: "image/png" | "image/jpeg" | "image/webp",
  area?: "page" | "image" | "line"
) => Promise<string>

// ─── Watch 모드 ─────────────────────────────────────

export interface WatchOptions {
  dir: string
  outDir?: string
  webhook?: string
  format?: "markdown" | "json" | "chunks"
  pages?: string
  silent?: boolean
}

// ─── 헤딩 감지 공통 임계값 ──────────────────────────

/** 폰트 크기 비율 → heading level (전 파서 공통) */
export const HEADING_RATIO_H1 = 1.5
export const HEADING_RATIO_H2 = 1.3
export const HEADING_RATIO_H3 = 1.15

// ─── 내부 파서 반환 타입 ─────────────────────────────

export interface NativeChartImage {
  xml: string
  fallback: boolean | "labels"
  width: number
  height: number
  pageNumber: number
  proxyId?: number
}

/** 내부 파서가 index.ts에 반환하는 공통 타입 (HWP5/HWPX/PDF/XLSX/DOCX) */
export interface InternalParseResult {
  markdown: string
  blocks: IRBlock[]
  metadata?: DocumentMetadata
  outline?: OutlineItem[]
  warnings?: ParseWarning[]
  images?: ExtractedImage[]
  /** HWPX·HWP5·DOCX·XLSX·ODT·PPTX·PPT: 메모 (#180) */
  memos?: MemoNote[]
  /** 차트 조판 전용 HWP/HWPX 사본. undefined는 원본 사용, null은 문서 조판 생략. */
  chartRenderBuffer?: ArrayBuffer | null
  nativeChartImages?: NativeChartImage[]
  chartRenderProxyPrefix?: string
  /** 조판에서 확인한 본문 OLE의 원본. 섹션·문단·최상위 컨트롤 순번은 0부터 센다. */
  readChartOle?: (section: number, paragraph: number, control: number, warnings: ParseWarning[], cell?: [number, number]) => Promise<Buffer | undefined>
  completeChartOleRefs?: Map<number, Map<string, number>>
  chartAnchorPages?: Map<number, Map<number, number>>
  /** HWP5 외곽 표 안의 유일한 OLE 쪽: 섹션 → 문단 → 외곽 표 컨트롤 순번 */
  chartTableAnchorPages?: Map<number, Map<number, Map<number, number>>>
  /** HWP5 전용: 섹션 근사로 읽은 문서의 크기(글자, 문단과 표 칸). parse.ts 가 reflowPages 기본 경로 상한에 견준다 */
  probeSize?: { chars: number; units: number }
  /** PDF 전용: 이미지 기반 PDF 여부 */
  isImageBased?: boolean
  /** PDF 전용: 페이지별 품질 신호 */
  pageQuality?: PageQuality[]
  /** PDF 전용: 문서 단위 품질 요약 */
  qualitySummary?: DocumentQualitySummary
  /** PDF 전용: 페이지별 마크다운 — 문서 마크다운과 같은 PDF 마무리(1×1 표 펴기·cleanPdfText)를 쪽마다 적용한 것 */
  pages?: PageMarkdown[]
  /** PDF 전용: ocrLines 옵션일 때 쪽별 OCR 줄 */
  ocrLines?: OcrPageLines[]
  /** PDF 전용: pageImages 옵션일 때 페이지 래스터 */
  pageImages?: PageImage[]
}
