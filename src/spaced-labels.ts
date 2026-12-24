/**
 * 띄어 친 이름표 붙이기(`joinSpacedLabels` 옵션): 칸 폭을 맞추려고 한 글자씩 빈칸을 친 이름표("성 명", "○ 사 업 비 : 3억원")를 마크다운에서 붙인다.
 * 원문에 실제로 든 빈칸이라 기본 출력은 그대로 두고(HWPX·HWP·PDF 가 같은 글을 낸다), 검색·요약·표 뽑기처럼 낱말이 필요한 호출자만 켠다.
 * 형식마다 따로 붙이면 같은 문서의 HWPX 글과 PDF 글이 어긋나므로(PDF 만 붙였더니 글 정답 대조의 어절 F1 이 내려갔다) 마크다운 한 곳에서 한다.
 *
 * 붙이는 자리는 둘뿐이다. 코퍼스 HWPX 2,446건의 한 글자 띄운 한글 무리 15,590곳을 자리별로 센 결과(지금 띄운 채 나오는 수):
 *   - 칸(칸 안 줄) 전부 4,538곳: "과 장"·"구 분"·"성 명" → 붙인다
 *   - 줄 머리(글머리표·번호 뒤) + 쌍점 925곳: "장 소 :"·"사 업 명 :" → 붙인다
 *   - 글 가운데 6,332곳·줄 끝 330곳: "할 수"·"일 때"·"할 것" 은 한 글자 낱말이다 → 그대로
 *   - 줄 머리 + 바로 글 741곳: "일 때"·"그 외" 와 "신 설" 이 섞여 자리로 못 가른다 → 그대로
 *   - 날짜·번호 기입 빈칸 405곳("년 월 일"·"제 호") → 그대로(isBlankUnitLine)
 */

import { isBlankUnitLine } from "./table/md-escape.js"

/** 글자 사이 빈칸: 보통 빈칸, 묶음 빈칸(U+00A0), 폭이 정해진 빈칸, 전각 빈칸 */
const GAP = "[ \\u00a0\\u2000-\\u200a\\u3000]"
/** 한 글자씩 띄운 한글 2~6자. 세 글자 이름표와 폭을 맞춘 두 글자 이름표는 빈칸이 넷인 것이 많다("주    제 :") */
const RUN = `[가-힣](?:${GAP}{1,8}[가-힣]){1,5}`
/** 강조 표기(굵게·기울임·밑줄·취소선)의 여닫는 표지. HWPX·HWP 는 굵은 이름표를 "**일 시** :" 로 내고 PDF 는 표기 없이 낸다: 둘 다 붙인다 */
const MARK = "(?:\\*{1,3}|<\\/?u>|~~){0,3}"
const WHOLE_RUN = new RegExp(`^(${MARK})(${RUN})(${MARK})$`)
/** 줄 머리의 글머리표·번호 하나(뒤 빈칸 포함). 글머리표는 문서마다 달라(○·￭·🙶·▸) 글자·숫자가 아닌 기호 하나면 된다. 마크다운이 목록으로 읽히지 않게 넣은
 *  역슬래시("- 2\) 사 업 명 :"·"\* 장 소 :")는 넘는다 */
const MARKER = "(?:\\\\?[^\\p{L}\\p{N}\\s\\\\<]|[ㅇㆍ]|\\(?\\d{1,2}\\\\?[.)]|\\(?[가-하][.)]|[\\p{No}\\p{Nl}]+\\.?) *"
/** 줄 머리(마크다운 목록·인용 표지, 글머리표·번호) + 띄운 무리 + 쌍점. 표지 사이 빈칸을 두 자리에서 셀 수 있게 적으면 "-  -  -  … 자 르 는 선"
 *  같은 줄에서 표지 수만큼 갈래가 두 배씩 늘어난다: 빈칸은 표지 뒤에서만 센다 */
const HEAD_LABEL = new RegExp(`^(\\s*(?:(?:[-*+]|\\d+\\.|>|#{1,6}) +)*${MARK}(?:${MARKER})?${MARK})(${RUN})(?=${MARK}${GAP}{0,3}[:：])`, "u")

/** 기입 빈칸("년 월 일")과 띄어 쓰는 것이 맞는 말("그 외"·"그 밖")은 그대로 */
const squeeze = (run: string): string => isBlankUnitLine(run.replace(/\s+/g, " ")) || /^그\s+[외밖]$/.test(run) ? run : run.replace(/\s/g, "")

/** 줄(칸 안 줄) 하나: 전부가 띄운 무리면(wholeToo) 붙이고, 줄 머리 + 쌍점 꼴이면 그 무리만 붙인다 */
function joinPiece(piece: string, wholeToo: boolean): string {
  const body = piece.trim(), whole = wholeToo ? WHOLE_RUN.exec(body) : null
  if (whole) return piece.replace(body, () => whole[1] + squeeze(whole[2]) + whole[3])
  return piece.replace(HEAD_LABEL, (_m, head: string, run: string) => head + squeeze(run))
}

/** 칸 글: `<br>` 로 나뉜 줄마다 */
const joinCell = (cell: string): string => SPACED.test(cell) ? cell.split(/(<br\s*\/?>)/i).map((p, i) => i % 2 ? p : joinPiece(p, true)).join("") : cell

/** GFM 표 행: 이스케이프하지 않은 `|` 로 나눈 칸마다 */
function joinPipeRow(line: string): string {
  let out = "", cell = ""
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === "\\" && i + 1 < line.length) { cell += ch + line[++i]; continue }
    if (ch === "|") { out += joinCell(cell) + "|"; cell = "" } else cell += ch
  }
  return out + joinCell(cell)
}

const SPACED = new RegExp(`[가-힣]${GAP}{1,8}[가-힣]`)
/** HTML 표 줄에서 칸 글의 줄이 바뀌는 자리: 칸의 여닫는 태그와 `<br>`. 칸에 든 밑줄·그림·표의 태그는 글에 남는다. 태그 안은 다음 "<" 앞까지만 본다
 *  (닫지 않은 "<td" 6만 개가 22초였다) */
const CELL_EDGE = /(<\/?t[dh]\b[^<>]*>|<br\s*\/?>)/i

/** HTML 표 줄: 앞뒤가 모두 칸의 끝이나 `<br>` 인 글마다 */
const joinHtmlRow = (line: string): string => line.split(CELL_EDGE).map((p, i, all) =>
  i % 2 || !/^<[^/]/.test(all[i - 1] ?? "") || !/^<(?:\/|br)/i.test(all[i + 1] ?? "") ? p : joinPiece(p, true)).join("")

/** 마크다운에서 띄어 친 이름표를 붙인다. 붙일 것이 없으면 받은 글 그대로 */
export function joinSpacedLabels(markdown: string): string {
  if (!SPACED.test(markdown)) return markdown
  let fenced = false
  return markdown.split("\n").map(line => {
    if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; return line }
    if (fenced || !SPACED.test(line)) return line
    if (/^\s*\|/.test(line)) return joinPipeRow(line)
    return /<\/?t[dh]\b/i.test(line) ? joinHtmlRow(line) : joinPiece(line, false)
  }).join("\n")
}
