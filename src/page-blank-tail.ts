/** 새 쪽 맨 위로 볼 저장 자리의 상한(HWPUNIT). page-boundary.ts 의 MIDPAGE_V 와 같은 값 */
const TAIL_TOP = 2000

/**
 * 구역 끝에 빈 문단만 넘어간 쪽은 찍지 않는다. HWP·HWPX 쪽 경계(page-boundary.ts)가 줄마다 적어 넣고 끝 쪽을 묻는다. 렌더 section-prep.ts
 * trimTrailingBlankPages 의 쪽 나누기 아닌 갈래와 같은 판정이고, 쪽 나누기로 시작한 빈 끝 쪽은 page-trail-break.ts 가 정한다.
 * 한컴은 빈 문단을 새 쪽 맨 위 0 에 저장해 두고도 앞 쪽에 자리가 남았으면 그 쪽을 찍지 않는다(rhwp table-ipc 한컴 2020 PDF 10쪽: 용지 기준 표만 든
 * 구역 다섯이 빈 문단 0 · 0 으로 저장돼 구역마다 2쪽으로 셌다)
 */
export class BlankTail {
  /** 글·컨트롤이 있는 마지막 쪽(없으면 첫 쪽) */
  private page = 0
  /** 그 쪽 줄 끝, 글 줄이 모두 본문 안에 드는가, 본문보다 큰 글자처럼 놓은 그림이 있는가, 온전히 든 문단의 각주 높이 */
  private end = 0
  private fits = true
  private big = false
  private notes: number[] = []
  /** 글·컨트롤이 있는 문단이 끝난 가장 뒤 쪽(쪽을 넘는 표) */
  private reached = 0
  /** 그 뒤 쪽에 처음 놓인 빈 문단의 자리와 글 높이, 그 빈 문단들에 쪽·단 나누기가 있는가 */
  private tail: { v: number; h: number; broke: boolean } | undefined

  constructor(private body: number) {}

  /** 줄 하나. v: 쪽 위에서 잰 자리, h: 글 높이, sp: 줄 간격. blank: 글도 컨트롤도 없는 문단, broke: 쪽·단 나누기 문단, big: 본문보다 큰 글자처럼 놓은 그림이 든 문단 */
  line(page: number, v: number, h: number, sp: number, blank: boolean, broke: boolean, big = false): void {
    if (page > this.page && !blank) { this.page = page; this.end = 0; this.fits = true; this.big = false; this.notes = []; this.tail = undefined }
    if (page > this.page) { (this.tail ??= { v, h, broke: false }).broke ||= broke; return }
    this.end = Math.max(this.end, v + h + sp)
    this.fits &&= blank || v + h <= this.body
    this.big ||= big
  }

  /** 글·컨트롤이 있는 문단이 끝났다. notes: 그 문단이 한 쪽에 온전히 들 때 각주 높이 */
  closed(page: number, notes: number[] = []): void {
    this.reached = Math.max(this.reached, page)
    if (page === this.page) this.notes.push(...notes)
  }

  /** 끝 쪽 cur 에서 빈 문단만 든 쪽을 뺀 끝 쪽. tables: 표 행·개체가 놓인 가장 뒤 쪽, area: 각주 영역의 구분선 위·아래 간격 합과 각주 사이 간격 */
  last(cur: number, tables: number, area: { line: number; between: number }): number {
    const t = this.tail, to = Math.max(this.page, this.reached, tables)
    // 첫 빈 줄이 쪽 맨 위보다 한참 아래에 저장됐으면 그 위에 앞 문단의 표 조각이 있다(rhwp issue6111 규제영향분석서 한컴 2020 PDF 21쪽: 저장 높이로는
    // 20쪽에 다 드는 표의 끝 글줄 하나만 21쪽에 찍히고 뒤 빈 문단들은 3610 부터다)
    if (!t || t.broke || t.v >= TAIL_TOP || cur <= to) return cur
    if (to > this.page) return to
    const notes = this.notes.length ? area.line + this.notes.reduce((a, b) => a + b, 0) + area.between * (this.notes.length - 1) : 0
    return this.big || (this.fits && this.end + t.h > this.body - notes) ? cur : to
  }
}

/** 표 행·칸·개체가 놓인 가장 뒤 쪽(없으면 -1) */
export const maxPage = (maps: Array<Map<unknown, number> | Map<unknown, number[]>>, cells: Map<unknown, Array<{ page: number }>>): number => {
  let m = -1
  for (const map of maps) for (const v of map.values()) for (const n of Array.isArray(v) ? v : [v]) m = Math.max(m, n)
  for (const list of cells.values()) for (const c of list) m = Math.max(m, c.page)
  return m
}
