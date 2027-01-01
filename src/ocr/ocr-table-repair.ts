/**
 * OCR 표 고치기: 검출기가 여러 칸 글을 한 상자로 묶거나 괘선 없는 표의 칸 경계를 못 찾아 뭉친 칸을 푼다. pdf-ocr 가 아래 차례로 부른다.
 * 쌓인 행 가르기 → 이름·값 열 → 연락처 열 → 붙은 열 머리 → 배치 틀 풀기 → 산문 행 꺼내기. 앞의 넷은 표를 제자리에서 고친다.
 * 텍스트층 표는 칸 클립·글줄·글자 자리로 칸이 이미 갈려 이 처리를 타지 않는다(OCR 전용).
 * 받는 표는 검출기가 만든 바른 분할이다: 병합이 겹치거나 표 밖으로 넘치지 않고, 덮인 자리는 빈 1×1 칸이다
 */
import type { IRBlock, IRCell, IRTable } from "../types.js"
import { anchorsOf, type Anchor } from "../pdf/part-join.js"

const bare = (s: string) => s.replace(/\s+/g, "")
const blank = (): IRCell => ({ text: "", colSpan: 1, rowSpan: 1 })

/** 표마다 제자리에서 고친다. 행·열 수가 칸과 맞지 않는 표는 그대로 둔다 */
const eachTable = (fix: (t: IRTable) => void) => (blocks: IRBlock[]): IRBlock[] => {
  for (const { type, table: t } of blocks) if (type === "table" && t && t.rows > 0 && t.cells.length === t.rows && t.cells.every(row => row.length === t.cols)) fix(t)
  return blocks
}

/** 값마다 나온 횟수를 많은 차례로. 횟수가 같으면 xs 에서 먼저 나온 값이 앞이다 */
const tally = <T>(xs: T[]) => [...new Set(xs)].map(x => ({ x, n: xs.filter(y => y === x).length })).sort((a, b) => b.n - a.n)

// ── 쌓인 행 가르기 ──

const isNumeric = (s: string) => /^[-+−△▲▽▼]?[\d.,]+[%p원]?$|^[-–—·∼~]원?$|^\([-+−△▲▽▼]?[\d.,]+%?\)$/.test(bare(s))

/**
 * 행 사이에 괘선 없이 빈 틈만 둔 통계표(통계청 보도자료 "성·연령별 사망률")는 칸 경계가 행을 가르지 못해 여러 행 숫자가 한 칸에 줄바꿈으로
 * 쌓인다("3.1\n0.1\n0.2"). 한 행에서 숫자 꼴 칸 여럿이 같은 줄 수 k(≥2)로 쌓였으면 그 행을 k 행으로 나누고 줄마다 한 행에 넣는다. 한 줄뿐인
 * 칸(행 이름표)은 첫 행에 두고 k 행에 걸친다. 글이 꺾인 칸(줄이 길고 숫자가 아님)이 섞이면 가르지 않는다
 */
export const splitStackedOcrRows = eachTable(t => {
  const anchors = anchorsOf(t)
  t.cells = t.cells.flatMap((row, r) => {
    // 아래로 걸친 글 이름표("2024년\n(구성비)", 6행 걸침)는 한 덩이로 본다 — 첫 행에 두고 늘어난 행만큼 더 걸친다
    const lines = row.map(({ text, rowSpan }) => {
      const ls = text.split("\n").map(s => s.trim()).filter(Boolean)
      return rowSpan > 1 && ls.length > 1 && !ls.some(isNumeric) ? [ls.join("\n")] : ls
    })
    // 같은 수면 줄이 많은 쪽 — 두 단 "○ 항목 | 금액" 묶음은 한쪽이 한 줄 짧다(관보 자금조달 4줄 · 자금운용 5줄)
    const k = tally(lines.map(ls => ls.length).filter(n => n > 1).sort((a, b) => b - a))[0]?.x
    // 세로로 쌓은 이름표 글자("저/위" → "z / 위")는 값 줄보다 적으면 한 덩이다 — 줄 수가 안 맞아 묶음 세 행이 한 행에 남았다(시도별 합계출산율 저위)
    lines.forEach((ls, c) => { if (ls.length > 1 && ls.length < k && ls.every(l => /^[가-힣A-Za-z]$/.test(l))) lines[c] = [ls.join("")] })
    const stacked = lines.filter(ls => ls.length > 1), flat = stacked.flat()
    // "○ 항목" 칸과 금액 칸이 짝으로 쌓인 묶음(관보 자금조달·운용 "○ 자체수입 | 3,819,793,000,000 원")도 쌓인 행이다 — 쌓인 칸마다
    // 숫자 칸(줄 80% 이상 숫자)이거나 항목 칸(12자 이하 글 줄, "○" 글머리 하나 이상 — OCR 이 몇 줄의 ○ 를 놓친다)이고 숫자 칸이 하나 이상
    const isValues = (ls: string[]) => ls.filter(isNumeric).length >= ls.length * 0.8
    const isItems = (ls: string[]) => ls.some(l => /^[○◦]/.test(l)) && ls.every(l => !isNumeric(l) && bare(l).length <= 12)
    if (!(stacked.filter(ls => ls.length === k).length > 1 &&
      // 이웃 열 숫자가 한 검출 상자로 붙은 칸은 줄이 한둘 모자란다 — 다수 줄 수의 80% 이상이면 같은 쌓임으로 보고 모자란 줄은 아래를 비운다.
      // 아래로 걸친 칸(행 합침)은 한 줄 이하일 때만 — 늘어난 행만큼 더 걸친다
      row.every((cell, c) => lines[c].length < 2 || cell.rowSpan === 1 && lines[c].length <= k && lines[c].length >= k * 0.8) &&
      // 값 아래 괄호 친 구성비("539,940 / (17.3)")만 쌓인 칸은 절반이 못 돼도 쌓인 행이다 — 구성비 없는 열은 한 줄로 두 행에 걸친다
      (stacked.length * 2 >= lines.filter(ls => ls.length).length || k === 2 && stacked.every(([value, share]) => isNumeric(value) && /^\(.*\)$/.test(share))) &&
      (flat.filter(isNumeric).length / flat.length >= 0.6 || stacked.some(isValues) && stacked.every(ls => isValues(ls) || isItems(ls))) &&
      // 예산서 한 칸의 항목 + 산출 내역(이름표 둘째 줄부터 금액을 적은 줄 "○전기요금 / -취수정 경정 80,000,000원")과 재원 내역
      // ("526,657 / 균 395,010")은 원본 한 칸이다 — 펼치면 자체 OCR 예산서 표 일치가 2/2 → 0/2 였다(부천·괴산). 금액 없는 갈래 이름
      // ("○사업비 / -사회보험성 / -사업성", 관보 기금 운용)은 행으로 펼친다
      !lines.some(ls => ls.some((l, i) => /^[국도균시군구]\s*[\d,]+$/.test(l) || i > 0 && !isNumeric(ls[0]) && !isNumeric(l) && /\d\s*원/.test(l))))) return [row]
    // 안쪽 표가 든 칸은 줄로 가르면 그 표가 행마다 되풀이된다 — 한 덩이로 걸친다
    row.forEach((cell, c) => { if (cell.blocks?.length) lines[c] = [] })
    if (lines.every(ls => ls.length < 2)) return [row]
    // 한 줄뿐인 칸과 위에서 내려와 이 행을 덮는 칸(첫 열 "연도" 등)은 늘어난 행만큼 더 걸친다
    for (const a of anchors) if (a.r <= r && r < a.r + a.rs && lines[a.c].length < 2) a.cell.rowSpan += k - 1
    return Array.from({ length: k }, (_, i) => row.map((cell, c) => lines[c].length > 1 ? { ...cell, text: lines[c][i] ?? "" } : i ? blank() : cell))
  })
  t.rows = t.cells.length
})

// ── 이름·값 열, 연락처 열 가르기 ──

/** 한 칸에 붙은 값들. 가를 수 없는 글이면 null */
type Parts = string[] | null

/** 가를 열: 한 열짜리 글 칸 가운데 parts 로 갈리는 첫 칸부터 아래로 min 칸 이상·80% 이상이 갈리는 열과 그 첫 행, 갈린 값들 */
const splitTargets = (t: IRTable, min: number, parts: (text: string) => Parts, anchors = anchorsOf(t)) => t.cells[0].flatMap((_, c) => {
  const cells = anchors.filter(a => a.c === c && a.cs === 1 && !a.cell.blocks?.length && a.cell.text.trim())
  const read = cells.map(a => parts(a.cell.text)), hits = read.filter(p => p !== null), from = read.indexOf(hits[0])
  return hits.length >= min && hits.length >= (read.length - from) * 0.8 ? [{ c, first: cells[from].r, hits }] : []
})

/** 열 c 를 extra 열 늘린다: 갈리는 칸은 값마다 한 칸, 꼴이 아닌 칸과 왼쪽·위에서 걸친 칸은 늘어난 열까지 걸친다 */
function splitColumn(t: IRTable, c: number, extra: number, parts: (a: Anchor) => Parts): void {
  const added = t.cells.map(() => Array.from({ length: extra }, blank))
  for (const a of anchorsOf(t)) {
    if (a.c > c || a.c + a.cs <= c) continue
    const texts = a.cs === 1 && !a.cell.blocks?.length && parts(a)
    if (!texts) { a.cell.colSpan += extra; continue }
    a.cell.text = texts[0]
    // 아래로 걸친 칸은 짝(값 칸)도 같이 걸쳐 덮인 자리엔 빈 칸만 끼운다
    added[a.r] = texts.slice(1).map(text => ({ ...a.cell, text }))
  }
  t.cells.forEach((row, r) => row.splice(c + 1, 0, ...added[r]))
  t.cols += extra
}

/** 이름 + 수 하나. 이름은 여러 줄로 꺾일 수 있고 수 뒤에 같은 줄 군글자 둘까지, 다음 줄에 이름 나머지가 온다. 이름은 글자 2자 이상 */
function nameValue(text: string): Parts {
  const m = /^([^\d]*?)\s*(\d[\d,.]*\d|\d)([^\d\n]{0,2})(?:\n([^\d]*))?$/.exec(text.trim())
  const name = m ? `${m[1]} ${m[4] ?? ""}`.replace(/\s+/g, " ").trim() : ""
  // 여는 괄호가 남은 이름은 괄호 안의 수다: "본인(개정2015.4.29)"
  return m && /[가-힣A-Za-z].*[가-힣A-Za-z]/.test(name) && !/\([^)]*$/.test(name) ? [name, (m[2] + m[3]).trim()] : null
}

/**
 * 순위표(국적별 입국자 상위 10개국)는 연도 묶음마다 "국적 | 입국자" 두 열을 세로선 없이 빈칸으로만 가른다. 검출 상자가 이름과 값을 한 상자로
 * 읽어 칸 하나에 "중 국155,252" 가 붙고, 꺾인 이름은 "인도네 7,827\n시아" 로 값 뒤에 온다. 이름과 수 하나로 된 칸이 다섯 이상·80% 이상인 열을
 * 이름 열과 값 열로 나눈다. 바로 위 머리 칸("국 적입국자")은 같은 행 다른 머리 칸이 공백으로 보여 준 갈림("국적 입국자")을 따라 가르고,
 * 못 가르면 두 열에 걸친다
 */
export const splitOcrNameValueColumns = eachTable(t => {
  // 쉼표 묶음·소수 값이 둘 이상 — "제 3" 같은 번호 열과 날짜 열은 값 열이 아니다
  const targets = splitTargets(t, 5, nameValue).filter(({ hits }) => hits.filter(([, value]) => /,\d{2}|\.\d/.test(value) && !/^\d{4}\.\d{1,2}\.\d/.test(value)).length > 1)
  // 첫 이름·값 행은 열들의 최빈 시작 행 — 첫 칸 오독("중 국19,36")으로 한 열만 늦게 시작해도 머리 행은 같다
  const [start] = tally(targets.map(tg => tg.first).sort((a, b) => a - b))
  for (const tg of targets) tg.first = Math.min(tg.first, start.x)
  // 바로 위 머리 칸 갈림 — 같은 행 머리 칸들의 공백 갈림 가운데 가장 흔한 것(동률이면 가르지 않는다). 한 글자 쪽은 글자 띄운 머리("국 적")의 틈이라 뺀다
  const isHead = (a: Anchor) => a.cs === 1 && a.rs === 1 && targets.some(tg => tg.c === a.c && tg.first - 1 === a.r)
  const [best, second] = tally(anchorsOf(t).filter(isHead).flatMap(a => a.cell.text.split(/\s+/).map((_, i, words) => `${words.slice(0, i).join("")} ${words.slice(i).join("")}`))
    .filter(cut => /^\S{2,} \S{2,}$/.test(cut)))
  const cut = best?.n > (second?.n ?? 0) ? best.x : undefined
  // 오른쪽 열부터 끼워 넣어 왼쪽 열 번호가 흔들리지 않게 한다
  for (const { c, first } of targets.reverse()) splitColumn(t, c, 1, a => {
    const text = a.cell.text.trim()
    // 이름 없이 수만 든 칸은 값 열로
    if (a.r >= first) return nameValue(text) ?? (/^[\d,.\s%()+-]+$/.test(text) ? ["", text] : null)
    if (!isHead(a) || bare(text) !== cut?.replace(" ", "")) return null
    let n = 0
    while (bare(text.slice(0, n)) !== cut.split(" ")[0]) n++
    return [text.slice(0, n), text.slice(n).trim()]
  })
})

/** 직급(한글 5자 안) · 이름(한글 2~4자) · 전화나 메일. OCR 이 메일("gil dong@example.go.kr")과 이름("홍길 동") 안에 넣은 공백은 지운다 */
function contactParts(text: string): Parts {
  const m = /^([가-힣](?:\s*[가-힣]){0,4})\s+([가-힣]{2,4})\s*([^가-힣\s][^가-힣]{5,48})$/.exec(text.trim()) ??
    /^([가-힣]{2,5})\s+([가-힣](?:\s?[가-힣]){1,3})\s*([^가-힣\s][^가-힣]{5,48})$/.exec(text.trim())
  const contact = m?.[3].includes("@") ? bare(m[3]) : m?.[3] ?? ""
  return m && /^\(?(?:0\d{1,3}\)?[-\s]?\d{3,4}-\d{4}|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)\)?$/.test(contact) ? [m[1], bare(m[2]), contact] : null
}

/**
 * 보도자료 끝 "담당 부서" 표는 직급·이름·전화를 보이지 않는 칸으로 가른다("책임자 | 과 장 | 임혜영 | (044-215-2810)"). 선이 없어 OCR 격자에선
 * "과장 임혜영 (044-215-2810)" 이 한 칸이 된다(텍스트층 한컴 PDF 는 칸 클립으로 이미 갈린다). 그런 칸이 둘 이상·첫 그런 칸부터 80% 이상이면 세 열로
 * 나눈다. 첫 연락처 칸부터 세는 것은 보도자료 표지 때문이다: 위에 "보도일시 | … | 배포일시 | …" 행이 같은 격자에 붙는다(담당 두 행)
 */
export const splitOcrContactColumns = eachTable(t => {
  for (const { c } of splitTargets(t, 2, contactParts).reverse()) splitColumn(t, c, 2, a => contactParts(a.cell.text))
})

// ── 붙은 열 머리 가르기 ──

const NUMBER = /^[-+−△▲▽▼]?[\d.,]+[%p]?$|^[-–—]$|^\([-+−△▲▽▼]?[\d.,]+%?\)$/

/**
 * 열마다 따로인 머리 칸("도심 | 도시클러스터")을 검출기가 한 상자로 읽어 두 열에 걸친 칸 하나가 된다. 바로 아래가 숫자 값 행인 머리 행에서, k 열에
 * 걸친 칸의 글이 낱말(한글 2자+) 정확히 k 개이고 그 열들의 아래 칸 대부분(80%+)이 숫자면 낱말마다 한 칸으로 나눈다. 묶음 머리("전년대비")는 아래에
 * 하위 머리 행이 있어 마지막 머리 행이 아니다. 하위 머리가 연도뿐인 행("2021 | 2022 | 2023")도 값 행이 아니다: 세 열에 걸친 "출생기준 한국인 부모" 가
 * 세 칸이 됐다. 두 줄로 쌓인 글("행위자 / 비율")은 옆으로 나란한 두 머리가 아니라 한 머리라 가르지 않는다
 */
export const splitOcrJoinedHeaders = eachTable(t => {
  const anchors = anchorsOf(t)
  const mostlyNumbers = (share: number, inside: (a: Anchor) => boolean) => {
    const texts = anchors.filter(inside).map(a => bare(a.cell.text)).filter(Boolean)
    return texts.length > 1 && texts.filter(s => NUMBER.test(s)).length >= texts.length * share && !texts.every(s => /^(?:19|20)\d{2}$/.test(s))
  }
  // 첫 숫자 행 바로 위가 마지막 머리 행
  const first = t.cells.findIndex((_, r) => mostlyNumbers(0.5, a => a.r <= r && r < a.r + a.rs))
  for (const { r, c, rs, cs, cell } of anchors) {
    if (r !== first - 1 || rs > 1 || cs < 2 || cell.blocks?.length || cell.text.trim().includes("\n")) continue
    const words = cell.text.trim().split(/\s+/)
    if (words.length === cs && words.every((w, i) => /[가-힣].*[가-힣]/.test(w) && mostlyNumbers(0.8, a => a.c <= c + i && c + i < a.c + a.cs && a.r + a.rs > first)))
      t.cells[r].splice(c, cs, ...words.map(text => ({ ...cell, text, colSpan: 1 })))
  }
})

// ── 배치 틀 표 풀기 ──

/**
 * 시험지는 문항 상자·단 구분선이 격자가 되어 쪽 전체가 큰 표로 읽힌다(수능 한국사 1쪽 13×3: 왼쪽 문항과 오른쪽 문항이 행마다 섞임). 쪽 높이 절반
 * 넘는 표 가운데 열이 넷 이하이고 채운 칸 글이 대부분 긴 글(숫자 칸 30% 미만, 평균 15자 이상)이고 번호 붙은 문항과 선택지 부호(①~⑤)가 든 칸이
 * 둘 이상이면 칸 글을 열 우선(왼쪽 단 위→아래, 다음 단)으로 문단으로 푼다. 칸 안 중첩 표는 그 자리에 둔다. 선택지 부호 없는 긴 글 칸은 서식이다
 * (대리인선임허가신청서 안내문 칸 — 표로 남아야 한다). 문항이 없으면 ①~⑤ 는 조문의 항이나 고르는 항목이다: 단체협약 신구 대조표와 직무기술서가
 * 열마다 낱줄로 풀렸고(#497), ①~⑤ 가 많은 340쪽에서 문항 없이 풀린 표 30여 개가 모두 진짜 표였다
 */
const QUESTION = /^(?:문\s*\d{1,2}\s*[.)]|\d{1,2}\s*[.)][^\n]*(?:\n[^\n]*)?\?)/m
export function unframeOcrLayoutTables(blocks: IRBlock[], pageHeight: number): IRBlock[] {
  return blocks.flatMap(b => {
    const { table: t, bbox } = b
    if (b.type !== "table" || !t || !bbox || bbox.height < pageHeight * 0.5 || t.cols > 4) return [b]
    const cells = anchorsOf(t).sort((x, y) => x.c - y.c).map(a => a.cell), texts = cells.map(cell => cell.text.trim()).filter(Boolean)
    if (texts.filter(isNumeric).length >= texts.length * 0.3 || texts.join("").length < texts.length * 15 || texts.filter(s => /[①-⑤]/.test(s)).length < 2 || !texts.some(s => QUESTION.test(s))) return [b]
    return cells.flatMap((cell): IRBlock[] => {
      const text = cell.text.trim()
      return cell.blocks?.length ? cell.blocks : text ? [{ type: "paragraph", text, pageNumber: b.pageNumber, bbox }] : []
    })
  })
}

// ── 산문 행 꺼내기 ──

/**
 * 스캔 강의 자료처럼 도표 그림과 그 아래 문단이 한 쪽에 섞이면 군집 표 검출이 그림 조각부터 문단 줄까지 한 표로 묶어 문장 줄("특정상황에 적합한 리더
 * 유형을 결정하기 위해서는 …")이 표 폭 전체를 덮는 칸 하나짜리 행이 된다. 그런 행이 이어진 묶음에 긴 문장(25자 이상·한글 12자 이상·띄어쓰기 있음)이
 * 하나라도 있으면 그 묶음 행들을 문단으로 꺼내고 위·아래 행은 따로 표로 둔다
 */
export function splitOcrProseRows(blocks: IRBlock[]): IRBlock[] {
  return blocks.flatMap(b => {
    const t = b.table
    if (b.type !== "table" || !t || t.rows < 3 || t.cols < 2 || t.cells.length !== t.rows) return [b]
    // 행마다 꺼낼 글: 표 폭을 덮는 칸 하나짜리 행의 글이고, 아니면 빈 값
    const prose = t.cells.map(([cell]) => cell.colSpan >= t.cols && cell.rowSpan === 1 && !cell.blocks?.length ? cell.text.trim() : "")
    for (let r = 0, end = 0; r < t.rows; r = end + 1) {
      for (end = r; prose[end];) end++
      const run = prose.slice(r, end)
      // 표 맨 끝 "※"·"*" 각주 행 묶음은 원본 표의 마지막 병합 칸(시험 조건 안내, 신분증 표 "* 단, 체류자격 변경 …")이다 — 표에 둔다
      if (!run.some(s => s.length >= 25 && /\s/.test(s) && s.replace(/[^가-힣]/g, "").length >= 12) || end === t.rows && run.every(s => /^(?:※|\*{1,3}(?!\*))/.test(s))) prose.fill("", r, end)
    }
    if (!prose.some(Boolean)) return [b]
    const out: IRBlock[] = []
    let part: IRTable | undefined
    t.cells.forEach((row, r) => {
      if (prose[r]) { part = undefined; out.push({ type: "paragraph", text: prose[r], pageNumber: b.pageNumber, ...(b.bbox && { bbox: b.bbox }) }) }
      else if (part) { part.cells.push(row); part.rows++ }
      else out.push({ ...b, table: part = { ...t, rows: 1, cells: [row] } })
    })
    return out
  })
}
