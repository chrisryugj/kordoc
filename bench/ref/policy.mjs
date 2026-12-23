// 채점 정책 — 모수 포함/제외 규칙 + 화이트리스트(의도적 드롭) + 블랙리스트(오염 검출).
// 모든 "의도적 드롭"은 이 파일 한 곳에 선언하고 리포트에 항목 수를 노출한다 (pitfall #6).

// ─── 모수 제외: 요소 단위 (서브트리 전체 제외) ───────────
// XML에 존재하지만 출력에 없는 것이 정답인 요소들 (pitfall #2, #4)
export const EXCLUDE_SUBTREES = new Set([
  "hiddencomment",     // 숨은설명
  "shapecomment",      // 도형 대체텍스트 컨테이너
  "parameters", "stringparam", "integerparam", "boolparam", "floatparam", "listparam", // 필드 파라미터
  "fieldbegin", "fieldend",  // 필드 마커 (가시 텍스트는 일반 run에 있음)
  "autonum", "newnum", "pagenum", "pagenumctrl", "pagehiding", // 리터럴 없는 자동 필드
  "bookmark", "indexmark",   // 비가시 마커
  "secpr", "colpr",          // 섹션/다단 속성
  "linesegarray", "lineseg", // 레이아웃 정보
  "deletebegin", "deleteend", // 변경추적 삭제분 (출력에 있으면 phantom으로 검출)
  "dummy", "metatag",
])

// 별도 카테고리로 라우팅되는 ctrl 내부 요소 (recall 모수에서 분리, pitfall #3)
export const CATEGORY_ELEMENTS = {
  header: "header",     // 머리말 — 0/1회 출력 정책 채점
  footer: "footer",     // 꼬리말
  footnote: "footnote", // 각주 — recall 모수 포함 + presence 채점 병기
  endnote: "endnote",   // 미주
}

// ─── 화이트리스트: 파서의 의도적 드롭/변형 (모수 제외 또는 참조에 동일 적용) ───
// 항목 수가 비대해지면 그 자체가 품질 적신호 — 리포트에 노출
export const WHITELIST = [
  { id: "shape-alt-strip", desc: "도형/OLE 대체텍스트 패턴 제거 ('사각형입니다.', '그림입니다. 원본 그림의 이름…') — 참조에 동일 적용" },
  { id: "equation-presence", desc: "수식 hp:script ↔ LaTeX 문자 비교 불가 — presence 채점 분리" },
  { id: "trailing-col-trim", desc: "후행 빈 열 제거(builder trimAndReturn) — 참조 그리드에 동일 적용" },
  { id: "nested-in-cell", desc: "중첩표는 부모 IRCell.blocks에 IRBlock(table)로 구조 보존(파서 v3.0) — IR 그리드를 셀 재귀로 수집해 ref XML 중첩 tbl과 같은 경계로 비교 (이중 카운트 금지)" },
  { id: "img-inline", desc: "셀 내 이미지 인라인 — HTML 표 <img src=… alt=…> / GFM ![image](…) 는 의도적 아티팩트, mdToPlain에서 제거 (phantom 제외). 이미지 보유 셀은 trim 판정 시 비어있지 않음(builder trimAndReturn 미러)" },
  { id: "image-placeholder", desc: "'[이미지: ref]' 플레이스홀더 — phantom 제외" },
  { id: "header-policy", desc: "머리말/꼬리말은 0회 또는 1회 출력 허용 — recall 모수 제외, 정책 위반(2회+)만 검사" },
  { id: "pdf-nounicode-glyph", desc: "한컴 PDF 가 ToUnicode 없는 글리프(자동 글머리·번호·일부 괄호·칸 채움)를 전부 U+F000 으로 낸다 — 파서는 모양이 분명한 기호(▸·□·《·》·↓·►·➡)를 글꼴 윤곽으로 되살리고 나머지는 지운다. 정규화는 양쪽에서 U+F000 을 지우고(lib/normalize.mjs normText), 텍스트층 커버리지 합의는 그 자리를 건너뛴 3-gram 을 모수에서 뺀다(ref/pdf-consensus.mjs, 2026-10-10)" },
  { id: "pua-map", desc: "한컴 PUA 글머리표 → 표준 유니코드 매핑(rhwp 검증 테이블 + 심볼 PUA U+F021~F0FF 는 Wingdings 코드표 + 번호 글리프: 원·네모 숫자는 원 숫자, 이어진 두 자리 번호 조각은 한 번호) — 정규화 대칭을 위해 참조에도 동일 적용 (lib/normalize.mjs mapPua)" },
  // v4.14.3 (rhwp 코퍼스 편입) — 한컴이 그리지만 hp:t 에 없는 글을 참조가 XML 속성으로 재구성 (파서와 독립 구현)
  { id: "note-marks", desc: "각주·미주 본문 참조 부호(개체 number·prefixChar·suffixChar·userChar + 구역 footNotePr/endNotePr 번호 모양)와 주석·캡션 머리 hp:autoNum(FOOTNOTE·ENDNOTE·PICTURE·TABLE·EQUATION) 번호를 참조 글에 넣는다 — 한컴 PDF 실렌더(footnote-01 '액체1)와'·'1) 플라스틱 액체란', 3-09월 '문1）', ta-pic '<그림 1>'). 쪽번호 PAGE 는 종전대로 제외" },
  // 2026-10-17 채점 기준 변경 — 글자 겹치기 글도 note-marks 처럼 XML 속성으로 재구성 (종전엔 통째로 뺐다)
  { id: "compose-text", desc: "글자 겹치기(hp:compose)는 한컴이 composeText 속성의 글을 겹쳐 그린다 — 참조가 속성으로 글을 재구성하고, 둘러싼 도형(원·사각형 …) 안 1~2자리 숫자는 원 숫자로(파서와 같은 표면). PDF 커버리지 합의에서는 글 순서로 떨어진 짝 없는 일의 자리 번호 조각을 자리표시로 뺀다(pdf-consensus)" },
  { id: "note-presence-host", desc: "fnPresence 모수 = 비어 있지 않은 주석을 가진 문단 수 — 파서는 한 문단의 주석을 '(주: 1) …; 2) …)' 하나로 담는다(IRBlock.footnoteText 단일 문자열, HWP5 동일). 주석 글 자체는 recall(주석 유닛)이 채점" },
  { id: "page-text-parts", desc: "머리말·꼬리말은 조각(문단 글·표 셀·글상자, 문서 순서) 단위로 이어 찾는다 — 파서가 머리말 표를 ' / '·줄바꿈으로 평탄화. 전 머리말을 1회씩 소비한 뒤 재등장만 위반. 본문 문자 6자 미만은 문서 첫머리(머리말)·끝(꼬리말) 구간에서만 소비" },
  { id: "clickhere-placeholder", desc: "미기입 누름틀(CLICK_HERE·dirty≠1)의 값 자리 글이 안내문(Direction) 그대로면 한컴이 화면에만 흐리게 보이고 인쇄하지 않는다 — 파서는 IR 글에 placeholder span 으로 표시하고 마크다운에서 뺀다, 참조도 모수 제외(표 채점은 placeholder span 을 뺀 칸 글). rhwp form-01·form-02·issue1893 (v4.14.3). 명령이 'Clickhere:' 로 시작하지 않는 옛 꼴 '안내문;메모;' 도 같다: 검찰사건사무규칙 별지·rhwp issue1893 한컴 PDF 에 안내문이 없다" },
  { id: "autonum-forms", desc: "자동번호 phantom 관용·셀 장식 관용에 한컴 번호 서식 전 계열 — 자모(ㄱ.)·괄호형((1)·(가))·로마자(I.) 추가, OUTLINE(개요) 문단도 자동부호 문단 (한컴 2020 PDF '1. 3. 단계별…')" },
  // v4.17.0 채점 기준 변경 — 정답 표 = 원본 한글 문서에서 눈에 보이는 표 (ref/visible-tables.mjs 정의, 파서와 독립 구현)
  { id: "visible-tables", desc: "표 채점 정답은 hp:tbl 이 아니라 보이는 표 — 칸 테두리(borderFill)가 그리는 행 띠만 표, 선이 안 보이는 틀 행은 글(칸 글은 재현율 유닛 그대로, 표 번호 없음). 보이는 변 밖 빈 들여쓰기 칸은 버리고 유령 격자선은 접는다. 칸 안 틀 표에서 풀린 글은 부모 칸 글. 법령 별표 272건 중 103건이 본문 전체를 틀 표에 담는다" },
  { id: "cell-fraction", desc: "칸 두 개와 가로선으로 조립한 분수(할부거래법 시행령 [별표 1] 'A=P×r×(1+r)n/((1+r)n-1)') — 두 칸 글은 수식: 글 재현율 유닛에서 빼고 수식 존재(eqPresence) 모수에 1개로. 파서 출력 $\\frac{…}{…}$ 는 mdToPlain 이 세고 걷는다" },
]

// ─── 블랙리스트: 출력 마크다운에 있으면 안 되는 문자열 (phantom 보조, pitfall #7) ───
export const BLACKLIST = [
  { id: "shape-alt", re: /(?:모서리가 둥근 |둥근 )?(?:사각형|직사각형|정사각형|타원|글상자|그리기 개체|묶음 개체|OLE 개체)\s?입니다/ },
  { id: "ole-alt", re: /그림입니다\.?\s*원본\s*그림의\s*(?:이름|크기)/ },
  { id: "multiline-leak", re: /MULTILINE/ },
  { id: "clickhere-leak", re: /이곳을 마우스로 누르고/ }, // 누름틀 안내문구
]

// ─── 게이트 (명세 §6) ───────────────────────────────
// 2026-07-17 전 지표 만점 잠금: 꼬리 결함 전량 수리(페이지번호 꼬리말·수식 whitelist
// 대칭·중첩표 캡션 순서·하이퍼링크 extent·href 괄호 인코딩)로 HWPX 347건 전 지표 1.0,
// HWP5쌍 유사도/커버 1.0 도달 — 새 플로어가 기준 (회귀 절대 불가).
// 2026-09-30 v4.17.0 채점 기준 변경: 표 정답이 원본에서 보이는 표(visible-tables.mjs)로 바뀌어 표 4지표를 새 정답 실측으로 다시 잠근다
// (원본 hp:tbl 13,041 → 보이는 표 9,865, 파서 9,829 일치). 남은 36표(21문서)는 서식의 1칸 상자·칸 테두리로 그린 도식처럼 정답 정의와
// 파서 구현이 가장자리에서 갈리는 경우다. 글·순서·수식 지표는 그대로 1
export const GATES = {
  hwpx: {
    recallMicro: 1, recallDoc: 1, missRun: 20,
    phantom: 0, blacklistHits: 0,
    tableExact: 0.9963, cellF1: 0.9976, contentNED: 0.9995, cellExact: 0.9995,
    orderDoc: 1, orderAvg: 1,
    eqPresence: 1, footnotePresence: 1, headerViolations: 0,
  },
  // PDF 커버리지 재기준 0.9955 (2026-08-02): 구 코퍼스 실측 0.99914에 0.999로 잠갔으나,
  // OCR 정확도 벤치용 신규 pdf 41문서(예산서·성과계획서 등 밀집 표 문서) 편입으로 모수가
  // 바뀌어 micro 0.99593 실측 — 코드 회귀 아님(파서 무변경 상태에서 확인, 하락분 전원이
  // 신규 문서). 새 모수의 실측치 바로 아래로 다시 잠근다(래칫 유지). 잔여는 종전과 같은
  // 구조 해석 충돌 영역 + 신규 문서의 각주 별표·성과지표 표(eval-perf 목표치/측정산식 열).
  // v4.15.0: 보강 코퍼스 실측 .99769 (기존 .99760 무후퇴), 실측 바로 아래로 상향.
  pdf: { coverage: 0.9976 },
  // HWP5 2차 트랙 (같은 newsId의 hwp↔hwpx 쌍 상호 정렬) — v3.0에서 정식 게이트 승격.
  // 표 구조(pairTable*)는 HWPX IR 표를 GT 로 HWP5 IR 표의 셀 좌표·병합·내용을 대조 (v4.14.3)
  hwp: { pairSimilarity: 1, pairCoverage: 1, pairTableExact: 1, pairCellF1: 1, pairCellExact: 1, pairContentNED: 1 },
}

/** 정책 드롭 카운터 생성 — 문서별 리포트용 */
export function newPolicyCounters() {
  return {
    shapeAltChars: 0,     // 대체텍스트 패턴으로 제거된 문자수
    excludedElements: {}, // 제외 요소 태그별 카운트
    nestedTables: 0,      // 보이는 표 칸 안에 든 보이는 표 수 (v3.0: 부모 IRCell.blocks에 보존 — 전부 비교 대상)
    hwpxTables: 0,        // 원본 hp:tbl 수 (v4.17.0 — 보이는 표로 나누기 전)
    visibleTables: 0,     // 보이는 표 수 (= 표 채점 모수)
    trimmedCols: 0,       // 후행 빈 열 트림된 표 수
    autoNumHeadingParas: 0, // NUMBER/BULLET heading paraPr 사용 문단 수 — phantom 자동번호 관용 게이트

  }
}

// 파서(builder.ts / hwpx parser.ts)의 대체텍스트 제거와 동일한 패턴 — 참조에 대칭 적용.
// 파서처럼 줄 전체 일치(^…$m)로 한정 — 무앵커면 본문 "전선입니다."의 "선입니다."까지 지워
// 참조가 파서 출력보다 짧아진다 (exam_kor phantom "선입니다.", v4.14.3)
export const SHAPE_ALT_RE = /^[ \t]*(?:모서리가 둥근 |둥근 )?(?:사각형|직사각형|정사각형|원|타원|삼각형|이등변 삼각형|직각 삼각형|선|직선|곡선|화살표|굵은 화살표|이중 화살표|오각형|육각형|팔각형|별|[4-8]점별|십자|십자형|구름|구름형|마름모|도넛|평행사변형|사다리꼴|부채꼴|호|반원|물결|번개|하트|빗금|블록 화살표|수식|표|그림|개체|그리기\s?개체|묶음\s?개체|글상자|수식\s?개체|OLE\s?개체)\s?입니다\.?[ \t]*$/gm
export const OLE_ALT_HEAD_RE = /^그림입니다\.?\s*원본\s*그림의\s*(이름|크기)/
export const OLE_ALT_INLINE_RE = /그림입니다\.?\s*원본\s*그림의\s*(이름|크기)[^\n]*(\n[^\n]*원본\s*그림의\s*(이름|크기)[^\n]*)*/g

/** 파서와 동일한 대체텍스트 정리 — 참조 텍스트에 적용, 제거 문자수 반환 */
export function applyAltTextPolicy(text, counters) {
  let t = text
  if (OLE_ALT_HEAD_RE.test(t.trim())) t = ""
  else t = t.replace(OLE_ALT_INLINE_RE, "")
  t = t.replace(SHAPE_ALT_RE, "")
  if (counters) counters.shapeAltChars += Math.max(0, text.length - t.length)
  return t
}
