/** 마크다운 출력 글 이스케이프·정리(GFM 표지·블록 첫머리·PUA·도형 대체 글). builder.ts 에서 나눔 */

import type { IRBlock } from "../types.js"
import { maskProtected } from "./gfm-protect.js"
import { mapPuaText } from "../shared/pua.js"

const WORD_CHAR = /[\p{L}\p{N}]/u
/** 가림 표지(NUL 번호 NUL) 바로 앞 역슬래시 */
const BEFORE_SPAN = /\\(?=\u0000(\d+)\u0000)/g

/**
 * 목록 항목 글 첫머리의 블록 표지 — 항목 표지 뒤에 다시 목록 표지("1. "·"- "·"+ ")나 인용(">")이 오면 마크다운이 항목 안에
 * 중첩 목록·인용을 연다("- 1. 번호로 시작" 이 번호 목록 안 항목). 글자 그대로 읽히게 그 표지만 이스케이프한다. "# " 는 escapeGfm 몫
 */
export function escapeItemHead(text: string): string {
  return text.replace(/^([-+*])(?=\s|$)/, "\\$1").replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2").replace(/^>/, "\\>")
}

/** GFM 표 셀 안의 URL·링크 주소 — | 를 %7C 로 쓸 범위 */
const CELL_URL = new RegExp(String.raw`(?:(?<![A-Za-z])https?:\/\/|(?<![^\s(])www\.)[^\s<>\\[\]()]+`, "gi")

/**
 * GFM 표 셀 마크다운 — 줄바꿈은 <br>, 파이프는 \| (코드 span 등 escapeGfm 밖의 파이프만, 이중 이스케이프 방지).
 * URL 속 | 는 %7C — 링크 안의 \| 를 remark(micromark)는 풀지 않아 주소에 \ 가 남는다. 라운드트립 GFM 표 재현과 공용
 */
export function gfmCellMarkdown(text: string): string {
  return text.replace(/\r\n|\r|\n/g, "<br>").replace(CELL_URL, u => u.replace(/\|/g, "%7C")).replace(/(?<!\\)\|/g, "\\|")
}

/**
 * escapeGfm·escapeBlockStart 가 앞에 \ 를 넣는 글자 전부. 되돌리는 쪽(unescapeGfm·unescapeGfmCell·inline-edit)이 모두 이 목록을 쓴다:
 * 목록을 자리마다 따로 적어 두면 빠진 글자의 \ 가 패치한 문서에 글자로 들어갔다("\[이름]: 주소"). 줄머리 "\+"·"1\." 는 unescapeItemHead 몫
 */
export const GFM_ESCAPED = "\\~*_`|#<>$=&[]-"
/** GFM_ESCAPED 글자 앞의 \ 를 푼다: replace(GFM_UNESCAPE, "$1") */
export const GFM_UNESCAPE = new RegExp("\\\\([" + GFM_ESCAPED.replace(/[\\\]-]/g, "\\$&") + "])", "g")

/**
 * 표 칸 안 줄바꿈 <br>. 앞에 선 역슬래시가 짝수 개면 글자 역슬래시로 끝난 줄 뒤의 줄바꿈("C:\\<br>D:\\"), 홀수 개면 글자 "<br>"(\<br>) 다.
 * 뒤보기를 "<br" 다음에 두어 역슬래시만 긴 글에서 자리마다 거슬러 읽지 않는다
 */
export const CELL_BR = /<br(?<=(?<!\\)(?:\\\\)*<br)\s*\/?>/gi

/** 그림 참조와 주소가 있는 링크. "[별표 1](제3조 관련)" 은 글이다 */
export const MD_LINK = /!\[[^[\]\n]*\]\([^()\n]*\)|\[[^[\]\n]*\]\((?:https?:|mailto:|tel:|www\.|#)[^()\n]*\)/i
/**
 * HTML 태그·자동 링크(<https://…>). CommonMark 처럼 태그·속성 이름이 로마자로 시작해야 한다: 파서가 글자로 이스케이프하는 것보다 좁아서
 * "<A형>"·"<AI 활용 사례>"·"x<y" 는 글이다. 밑줄·첨자 표지와 <br> 은 뺀다
 */
const TAG = /<(?!br\s*\/?>|\/?(?:u|sup|sub)>)(?:\/?[a-z][a-z0-9-]*(?:\s+[a-z_:][^<>]*)?\s*\/?|https?:[^<>\s]*|[^<>\s@]+@[^<>\s@]+)>/i
/** 글로 실을 수 없는 표기(링크·그림·태그)가 든 마크다운인가 */
export function hasNonTextMarkup(md: string): boolean {
  const bare = md.replace(/\\[\\`*_{}[\]()#+\-.!|<>$~&=]/g, "")
  return MD_LINK.test(bare) || TAG.test(bare)
}

/**
 * 마크다운 GFM 특수문자 이스케이프 — remark-gfm 오해석 방지. 라운드트립(markdown-units)이 표 재현
 * 드리프트 검사에 같은 함수를 쓰는 SSOT. 새 글자를 이스케이프하면 GFM_ESCAPED 에 넣는다(시험: escape-backslash-entity 의 무작위 왕복).
 * label: 글 전체가 링크 글이다(문단 전체 링크의 조각 글). 그 안의 &#91;·&#93; 는 모두 대괄호 표기라 그대로 둔다
 */
export function escapeGfm(text: string, inCell = false, label = false): string {
  // ~ → \~ (GFM strikethrough 방지), * → \* (emphasis/HR·마스킹 별표 "******" 방지),
  // _ → \_ (emphasis 방지, 단어 안 _ 는 그대로), ` → \` (inline code 방지).
  // | → \| — 문단 글의 리터럴 파이프는 GFM 표 구분자와 구별이 안 된다(줄 안 "| 이형식 |").
  //   이미 이스케이프된 \| (평탄화 표 텍스트 convertTableToText) 는 건드리지 않는다.
  // 줄 첫 ATX "# " → \# — 본문 "# arch -k"(유닉스 프롬프트)가 헤딩이 되던 것 (hwp3-sample11).
  // < → \< — 원시 HTML 로 읽히는 모양(< 뒤 영문자·/·!·?)만. 캡션 "<Table 18-4: …>" 가 모든
  //   렌더러에서 <table> 여는 태그가 되고 "<br>" 글이 줄바꿈이 되던 것. kordoc 자신의 밑줄 마커
  //   <u>·</u>(HWP5·PDF 가 block.text 에 넣음)와 첨자 <sup>·<sub>(script-tags)는 제외, "<개정 2012.2.14>"·"<신설>"·"< 요약 >"
  //   같은 한글·숫자·공백 뒤따름은 HTML 이 아니라 그대로 둔다.
  // 단 $...$ / $$...$$ 수식 스팬은 KaTeX 문법이라 이스케이프하면 파스 에러가 나므로 보호한다
  // (스팬을 임시 필러로 가린 뒤 escape → 복원). NUL 필러는 마크다운 본문에 등장하지 않는다.
  // 리터럴 달러는 파서가 \$ 로 담으므로(escapeLiteralDollar) 이스케이프된 $ 에서는 스팬을 열지 않는다.
  // ![image](image_001.png) 이미지 참조 스팬과 링크 URL부 `](스킴...)`(sanitizeHref 허용
  // 스킴 한정 — 우연한 "[라벨](식별자)" 평문은 제외)도 동일 보호 — _ 이스케이프 시 문법 파괴.
  // 보호는 공백·<>"'` 없는 목적지만 (sanitizeHref 가 인코딩해 내는 모양) — 종전 [^)\n]* 는 문서 글
  // "](https://a <img src=x onerror=…>)" 의 날 태그까지 통째 보호해 이스케이프를 비켜 갔다 (v4.14.4 리뷰 재현)
  // 글 속 맨 http(s) 주소도 GFM 이 링크로 잡는 만큼 보호 — 자동 링크 안 \ 는 글자라 "https://a.kr/\~u" 가 주소에 \ 를 넣었다
  const NUL = String.fromCharCode(0) // 가림 표지 필러 (소스에 raw NUL 미기입)
  const spans: string[] = []
  // 원문 NUL 은 가림 표지와 섞여 "가␀0␀나" 가 "가undefined나" 가 됐다(각주처럼 sanitizeText 를 거치지 않는 글). 원문 NUL 하나하나를
  // NUL 한 글자를 담은 스팬 표지로 먼저 바꿔, 남은 NUL 이 모두 표지가 되게 한다. 표지 양 끝이 NUL 이라 아래 규칙이 보는 이웃 글자는 원문 NUL 과 같다
  const src = text.includes(NUL) ? text.replace(/\u0000/g, () => NUL + (spans.push(NUL) - 1) + NUL) : text
  const masked = maskProtected(src, spans, NUL) // 보호 스팬 찾기는 table/gfm-protect.ts (한 번 훑기)
  let ruleLineEnd = -1, ruleLine = false // 아래 _ 묶음이 든 줄의 끝과 그 줄이 밑줄뿐인가
  // 가린 링크 주소 "](…)" 앞의 라벨 구간("[" 다음부터 표지 앞까지). 문자 참조를 볼 때 처음 한 번만 찾고, 왼쪽부터 차례로 견준다
  let labels: Array<[number, number]> | null = null, labelAt = 0
  const inLabel = (s: string, at: number): boolean => {
    if (label) return true
    if (!labels) {
      labels = []
      const linkMarker = new RegExp(NUL + "(\\d+)" + NUL, "g")
      let floor = 0
      for (let m: RegExpExecArray | null; (m = linkMarker.exec(s));) {
        if (!spans[Number(m[1])].startsWith("](")) continue
        // 라벨에는 대괄호·줄바꿈이 없다(escapeLinkLabel). 앞 링크 주소보다 앞으로는 거슬러 가지 않아 글 전체를 한 번만 훑는다
        let k = m.index - 1
        while (k >= floor && s[k] !== "[" && s[k] !== "]" && s[k] !== "\n") k--
        if (k >= floor && s[k] === "[") labels.push([k + 1, m.index])
        floor = linkMarker.lastIndex
      }
    }
    while (labelAt < labels.length && labels[labelAt][1] <= at) labelAt++
    return labelAt < labels.length && labels[labelAt][0] <= at
  }
  const escaped = masked
    // 원문의 리터럴 역슬래시 + ASCII 구두점은 CommonMark 가 이스케이프로 읽어 역슬래시를 지운다("C:\.Pls"·
    // "cd \!*"·"{} \;") → \\ 로. IR 규약 이스케이프 \$(escapeLiteralDollar)·\|(convertTableToText)·태그 모양 원문 글자 \<sub>
    // (script-tags escapeLiteralTags)는 그대로 (v4.14.3, #122)
    // 줄 끝·글 끝 역슬래시도 \\ 로 — 줄 끝 "\" 는 CommonMark 강제 줄바꿈이라 글자가 사라지고, 글 끝 "\" 는 뒤에 붙는
    // 표 칸 줄바꿈 <br>·강조 닫힘 ** 를 이스케이프했다("C:\<br>D:" 가 글자 "<br>" 로 보였다)
    .replace(/\\(?=[!-#%-\/:-@\[-\x60{}~]|[\r\n]|$)(?!<\/?(?:u|sup|sub)>)/g, "\\\\")
    // 가린 링크 주소 "](…)"·그림 참조 "![…](…)" 바로 앞도: "[C:\](주소)" 의 \ 가 ] 를 이스케이프해 링크가 글자로 보였다
    .replace(BEFORE_SPAN, (m, n: string) => /^[\]!]/.test(spans[Number(n)]) ? "\\\\" : m)
    // 원문의 HTML 문자 참조 모양("&lt;"·"&copy;"·"&#65;")은 CommonMark 가 글자로 풀어 "<"·"©"·"A" 가 됐다 → \&
    // 링크 라벨 안의 &#91;·&#93;(utils escapeLinkLabel 이 칸·슬라이드 글에 넣는다)는 kordoc 표기라 그대로. 라벨 밖의 같은 꼴은
    // 원문 글자다: 종전엔 라벨 밖에서도 그대로 두어 원문 "&#91;" 가 렌더러에서 "[" 로 보이고 표기와 가를 수 없었다
    .replace(/&(?=#[0-9]{1,7};|#[xX][0-9a-fA-F]{1,6};|[A-Za-z][A-Za-z0-9]{1,31};)/g, (m: string, at: number, s: string) =>
      s[at + 2] === "9" && (s[at + 3] === "1" || s[at + 3] === "3") && s[at + 4] === ";" && inLabel(s, at) ? m : "\\&")
    .replace(/([~*`])/g, "\\$1")
    // _ 묶음은 양옆이 글자·숫자(단어 안)거나 양옆이 공백·줄 끝(빈칸 선 "성명: ______")이면 CommonMark 에서 강조를 열지도 닫지도
    // 못해 그대로 둔다("snake_case"·"MY_VAR") — 단어 끝에 붙은 "_강조_"·"__init__" 와 밑줄뿐인 줄(가로줄이 된다)은 이스케이프한다
    .replace(/_+/g, (m: string, i: number, s: string) => {
      const before = s[i - 1] ?? "", after = s[i + m.length] ?? ""
      if (WORD_CHAR.test(before) && WORD_CHAR.test(after)) return m
      if (/^\s?$/.test(before) && /^\s?$/.test(after)) {
        // 밑줄뿐인 줄인가는 줄마다 한 번만 잰다. 묶음마다 줄 머리·끝을 다시 찾으면 긴 줄에서 제곱이었다("가_ " 8만 번 5.9초)
        if (i >= ruleLineEnd) {
          const nl = s.indexOf("\n", i)
          ruleLineEnd = nl < 0 ? s.length : nl
          ruleLine = /^[ \t]*(?:_[ \t]*){3,}$/.test(s.slice(s.lastIndexOf("\n", i - 1) + 1, ruleLineEnd))
        }
        if (!ruleLine) return m
      }
      return m.replace(/_/g, "\\_")
    })
    .replace(/(?<!\\)\|/g, "\\|")
    // 줄머리 # 는 ATX 제목이 된다. 표 칸 안(GFM·HTML)에는 제목이 없어 그대로 둔다("# 염색체 수" 머리 칸)
    .replace(inCell ? /(?!)/ : /^([ \t]*)(?=#{1,6}(?:[ \t]|$))/gm, "$1\\")
    .replace(/<(?!\/?(?:u|sup|sub)>)(?=[A-Za-z/!?])/g, "\\<")
    // 링크 문법 — 보호 스팬(안전 스킴 링크·그림 참조)은 가려졌으니 남은 "](" 는 문서 글이다: "[클릭](javascript:…)" 가
    // 살아 있는 링크가 되지 않게 \] 로. 줄머리 "[이름]: 주소" 참조 정의도 같은 이유로 \[
    // (앞 역슬래시가 짝수 개면 그 역슬래시들은 글자라 ] 는 살아 있다 — 원문 "\](" 는 위에서 "\\](" 가 된다)
    // 역슬래시 묶음은 머리에서만 시도한다. 묶음 안 글자마다 다시 세어 역슬래시 10만 자 문단(1.7KB DOCX)이 30초였다
    .replace(/(?<!\\)(\\*)\](?=\()/g, (m, bs: string) => bs.length % 2 ? m : bs + "\\]")
    .replace(/^([ \t]{0,3})\[(?=[^\]\n]*\]:)/gm, "$1\\[")
  // 보호 스팬 안에 든 원문 NUL 표지도 되돌린다(원문 NUL 스팬은 NUL 한 글자라 더 들어가지 않는다)
  const marker = new RegExp(NUL + "(\\d+)" + NUL, "g")
  const unmask = (s: string): string => s.replace(marker, (_, n) => {
    const span = spans[Number(n)]
    return span !== NUL && span.includes(NUL) ? unmask(span) : span
  })
  return unmask(escaped)
}

/**
 * 문단 줄 첫 블록 표지: 줄 첫 ">"(인용문)·하이픈 3개 이상만 든 줄(가로줄 "---")·윗줄 아래 "="·"-" 만 든 줄(setext 밑줄)의
 * 첫 글자를 \ 로. 일반 문단 "> 50% 이상"·"---" 가 렌더·markdownToHwpx 왕복에서 인용문·가로줄이 되어 글자가 사라지던 것 (#212).
 * 홀로 선 "====" 문단은 마크다운에서도 글자라 두고, 표 칸(GFM·HTML)에는 블록 문법이 없어 escapeGfm 에 두지 않고 문단 자리에서만 건다 (escapeGfm 뒤에)
 */
export function escapeBlockStart(md: string): string {
  return md.replace(/^([ \t]*)(?=>|(?:-[ \t]*){3,}$)|(?<=\S[ \t]*\n)([ \t]*)(?=(?:=+|-+)[ \t]*$)/gm,
    (_m, a: string | undefined, b: string | undefined) => (a ?? b ?? "") + "\\")
}

/**
 * IR 글 규약: 원문의 리터럴 `$` 는 `\$` 로 담는다. `$…$`·`$$…$$` 는 파서가 넣은 수식 스팬에만 쓴다
 * (HWPX·HWP5·HWP3). 둘이 같은 글자면 셸 변수 "echo $HOME $PATH" 가 마크다운 렌더러·채점에서
 * 수식으로 읽혔다 (v4.14.3). `\$` 는 CommonMark 백슬래시 이스케이프라 렌더 결과는 `$` 그대로다.
 */
export function escapeLiteralDollar(text: string): string {
  return text.includes("$") ? text.replace(/\$/g, "\\$") : text
}

/** HWP 자동생성 도형/개체 대체텍스트 정규식 — 한컴오피스가 삽입하는 모든 알려진 패턴.
 *  행 전체 일치(^…$m)로 한정 — 무앵커면 "붙임 문서는 표 입니다." 같은 본문 중간을 오삭제한다 */
const HWP_SHAPE_ALT_TEXT_RE = /^(?:모서리가 둥근 |둥근 )?(?:사각형|직사각형|정사각형|원|타원|삼각형|이등변 삼각형|직각 삼각형|선|직선|곡선|화살표|굵은 화살표|이중 화살표|오각형|육각형|팔각형|별|[4-8]점별|십자|십자형|구름|구름형|마름모|도넛|평행사변형|사다리꼴|부채꼴|호|반원|물결|번개|하트|빗금|블록 화살표|수식|표|그림|개체|그리기\s?개체|묶음\s?개체|글상자|수식\s?개체|OLE\s?개체)\s?입니다\.?$/gm

/** 한컴 PUA 축만 정리 — 표시값 치환 후 매핑 안 된 Supplementary PUA 제거.
 *  span 처럼 문단 일부만 다루는 곳은 sanitizeText 의 trim·공백 접합을 쓰면 접합이
 *  깨지므로 이 축만 공유한다 (PPTX 발표자 노트도 — 목록 들여쓰기를 지켜야 해서). */
export function sanitizePua(text: string): string {
  // 한컴 PUA → 표준 유니코드 매핑 (rhwp 검증 테이블) — 제거 regex보다 먼저 적용
  return mapPuaText(text)
    // Supplementary Private Use Area (U+F0000-U+FFFFD) — HWP 전용 기호 (매핑 안 된 잔여분)
    .replace(/[\u{F0000}-\u{FFFFD}]/gu, "")
    // 소프트 하이픈 U+00AD — 한컴은 보이는 붙임표로 그린다(글머리 "­ 3D 프린터로…", 증감 칸 "­7,445" = −7,445; 한컴 PDF 도 폭 있는
    // 붙임표 글리프). 글자 사이(낱말 안 꺾임 표시 "infor­mation")만 두고 "-" 로
    .replace(/(?<!\p{L})\u00ad|\u00ad(?!\p{L})/gu, "-")
}

const isHangulSyllable = (t: string): boolean => t.length === 1 && /[\uAC00-\uD7AF\u3131-\u318E]/.test(t)

/**
 * 빈칸을 한 칸으로 줄인 글이 균등배분("현 장 대 응 단 장")인가: 30자 이하이고, 띄운 줄마다 토큰의 70% 이상이 한글 한 글자이며, 토큰이 모두 셋 이상.
 * 줄마다 본다: 빈칸만으로 나누면 "줄 끝 강제\n다음 줄" 의 "강제\n다음" 이 토큰 하나라 비율이 3/4 로 부풀어 보통 두 줄 글이 "줄끝강제\n다음줄" 이 되고,
 * 두 글자 이름표를 줄마다 띄운 칸 "학 생\n인 적\n사 항" 은 거꾸로 접히지 않았다. 글 전체의 비율로 보면 "무엇이 더 부\n족" 처럼 꺾인 문장이 붙는다
 */
export function isEvenlySpaced(text: string): boolean {
  if (text.length > 30 || !text.includes(" ")) return false
  const lines = text.split("\n").map(line => line.split(" ").filter(Boolean))
  const tokens = lines.flat()
  // 한글 1글자 토큰만 카운트 — ASCII 특수문자(< > & 등)는 균등배분이 아님.
  // 여러 줄 칸의 괄호로 싼 토큰("(지명)"·"(한자)")은 이름표에 덧붙인 풀이라 비율에서 뺀다: "입 찰 공 고\n(지명) 번 호" 의 둘째 줄이 2/3 으로 떨어져 칸 전체를 접지 않았다.
  // 줄 하나인 글은 종전대로 센다: 빼면 "연구책임자 차 우 규 (인)" 이 3/4 로 올라 "연구책임자차우규(인)" 이 된다
  const multiLine = lines.length > 1
  return tokens.length >= 3 && lines.every(line => {
    const words = multiLine ? line.filter(t => !/^\(.*\)$/.test(t)) : line
    return words.length < 2 || words.filter(isHangulSyllable).length / words.length >= 0.7
  })
    // 법령 별지서식의 기입 빈칸("년   월   일", "시   분")은 균등배분이 아니라 날짜·시각
    // 단위 사이를 비워 둔 것 — 한 글자 토큰이 전부 단위 글자면 붙이지 않는다 (v4.12.1). 번호 빈칸 "제   호" 도 같다
    && !tokens.every(t => !isHangulSyllable(t) || /[년월일시분초제호]/.test(t))
}

/**
 * 기입 빈칸 줄("제   호", "년   월   일", "시   분"): 한 글자 토큰이 모두 날짜·시각·번호 단위 글자인 줄. 균등배분 칸 안에서도 이 줄은 띄운 채 둔다
 * (출입검사원증 칸 "제 호\n출입검사원증\n소 속" 의 이름표만 접는다). "일 시" 만인 줄은 기입 빈칸이 아니라 이름표 "일시" 라 접는다
 */
export function isBlankUnitLine(line: string): boolean {
  const singles = line.split(" ").filter(isHangulSyllable)
  return singles.length > 0 && singles.every(t => /[년월일시분초제호]/.test(t)) && !singles.every(t => /[일시]/.test(t))
}

/**
 * 균등배분을 접을 때 남길 공백: 괄호로 싼 토큰("(1)"·"(인)"·"(section)")과 옆 토큰 사이. 괄호 토큰은 균등배분 글자가 아니라 번호·풀이라
 * 다 지우면 "(1) 주\n단 위" 가 "(1)주\n단위" 가 됐다. text 의 i 자리 공백 기준(이어진 공백은 건너 본다), 줄 앞뒤 공백은 남기지 않는다
 */
export function isParenGap(text: string, i: number): boolean {
  const before = text.slice(0, i).match(/(\S*) *$/)![1]
  const after = text.slice(i).match(/^ *(\S*)/)![1]
  return before !== "" && after !== "" && (/^\(.*\)$/.test(before) || /^\(.*\)$/.test(after))
}

/** 균등배분 접기: 괄호 토큰 옆(isParenGap) 밖의 공백을 지운다 */
const squeezeSpaces = (line: string): string => line.replace(/ /g, (_: string, i: number) => isParenGap(line, i) ? " " : "")

/** HWP PUA 특수문자 및 도형 대체텍스트 제거 — 모든 포맷 공통 (roundtrip 재현도 이 함수를 쓴다) */
export function sanitizeText(text: string): string {
  // NUL 은 글이 아니다 — 일부 PDF 글꼴이 글리프를 U+0000 에 매겨 마크다운·JSON 소비자가 끊기고 escapeGfm 의 NUL 필러와 겹친다
  let result = sanitizePua(text.replace(/\u0000/g, ""))
    // HWP 도형/개체 자동생성 대체텍스트 제거
    .replace(HWP_SHAPE_ALT_TEXT_RE, "")
    .replace(/  +/g, " ")
    .trim()
  // 균등배분 스페이스 정리 ("현 장 대 응 단 장" → "현장대응단장")
  if (isEvenlySpaced(result)) result = result.split("\n").map(line => isBlankUnitLine(line) ? line : squeezeSpaces(line)).join("\n")
  return result
}

/** 칸 글을 공백 하나로 이은 문단(틀을 푼 글 행, layout-frames textRow) → 이은 칸 글. 공개 IR 에 안 나가는 곁정보 */
export const JOINED_CELL_TEXTS = new WeakMap<IRBlock, string[]>()

/**
 * 블록 글 정리(sanitizeText). 칸 글을 이은 문단은 균등배분 접기를 문단 통째로 판정하되 칸 사이 공백은 남긴다: 접기가 칸 경계까지
 * 지워 칸 "상"·"중"·"하" 가 "상중하" 가 됐다(53차 리뷰). 칸마다 정리한 글을 이은 것이 통째로 접은 글과 같을 때만 칸 경계를 되살린다
 */
export function sanitizeBlockText(b: IRBlock, text: string): string {
  const out = sanitizeText(text)
  const parts = JOINED_CELL_TEXTS.get(b)
  // 접은 글에 괄호 토큰 옆 밖의 공백이 남았으면 접지 않은 글이다. 칸 경계 공백이 괄호 토큰 옆이라 남은 글("(가) 상중하")도 칸마다 다시 띄운다
  if (!parts || squeezeSpaces(out) !== out || parts.join(" ") !== text) return out
  const cells = parts.map(p => squeezeSpaces(sanitizeText(p)))
  return cells.join("").replace(/ /g, "") === out.replace(/ /g, "") ? cells.filter(Boolean).join(" ") : out
}
