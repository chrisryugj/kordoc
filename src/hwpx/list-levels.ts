/**
 * 마크다운 목록 항목의 단계(0부터). 아웃라인(v5·견본)과 개조식·보도자료(gen-gongmun-fit)가 같이 쓴다.
 * 더 들여 쓴 항목은 앞 항목에 딸리고, 들여 쓰지 않은 원고에서는 부호가 단계를 나눈다: "ㅇ 둘" 다음 줄 "- 셋" 은 한 단계 아래이고
 * "1. 하나" 다음 줄 "- 둘" 도 그 번호에 딸린 항목이다. 들여쓰기만 보면 "- 셋" 이 □ 로 올라가고, "- 둘" 은 "2. 둘" 이 되어
 * 원고의 "2." 가 "3." 으로 밀린다.
 */
import { markerOrdinal, numberClass } from "./hangul-marker.js"
import type { MdBlock } from "./md-runs.js"

/** indent: 부호 항목("ㅇ …"·"가. …")은 원고 들여쓰기를 몰라 -1. until: 이 자리보다 앞에 낀 서술 문단은 항목을 닫지 않는다 */
interface OpenItem { indent: number; kind: string; depth: number; until: number }

export class ListLevels {
  /** 지금 보는 블록 */
  at = 0
  /** 마지막 부호 항목·제목 뒤에 서술 문단이 있었나 */
  afterText = false
  /** 지금 자리를 품은 항목들(바깥 → 안) */
  private open: OpenItem[] = []
  /** 장 안에서 번호 갈래(1. · 1))와 들여쓰기마다 단계: 사이에 □·ㅇ 문단이 끼어도 "2." 는 "1." 과 같은 단계다 */
  private numbers = new Map<string, number>()
  /** 제목 안에서 들여쓰기마다 마지막 글머리의 단계: 서술 문단 뒤에 다시 쓴 "- …" 는 앞의 "- …" 와 같은 단계다 */
  private bullets: number[] = []
  /** 마지막 부호 항목의 글 */
  private markText = ""
  /** 번호마다 같은 제목 안에서 그 목록의 다음 번호가 있는 자리 (없으면 -1) */
  private readonly until: number[]

  /** markers: 블록마다 원고 부호("1."·"가."·"□"). legal: 법정 체계(1. 가. 1) …)면 "가." 항목도 번호 목록이라 서술 문단에서 끝난다 */
  constructor(private readonly blocks: MdBlock[], private readonly markers: Array<string | undefined>, private readonly legal: boolean) {
    this.until = blocks.map(() => -1)
    const next = new Map<string, number>()
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i].type === "heading") next.clear()
      const ordinal = markerOrdinal(markers[i])
      if (ordinal === undefined) continue
      const key = `${numberClass(markers[i]!)}|${blocks[i].indent ?? ""}`
      this.until[i] = next.get(key) ?? -1
      if (ordinal === 1) next.delete(key)
      else next.set(key, i)
    }
  }

  /** ### 제목 아래는 새 목록. 장이 바뀌면 번호 단계도 새로 센다 */
  reset(chapter: boolean): void {
    this.open = []
    this.bullets = []
    this.markText = ""
    this.afterText = false
    if (chapter) this.numbers.clear()
  }

  /** 서술 문단: 글머리와 끝난 번호 목록, 깊은 부호(ㆍ)를 닫는다. 뒤에 "2." 가 있는 "1." 과 □·ㅇ 는 아래 목록을 계속 품는다 */
  paragraph(): void {
    this.open = this.open.filter(o => o.until > this.at)
    this.afterText = true
  }

  /** depth 단계의 부호 항목. sub = 앞 항목과 같은 단계에 놓는 소제목(개조식 문서의 "가. 기술인력") */
  mark(depth: number, sub = false): void {
    const kind = sub ? "sub" : "mark"
    this.close(o => sub ? o.depth > depth || (o.kind === kind && o.depth === depth) : o.depth >= depth)
    this.afterText = false
    this.markText = this.blocks[this.at].text ?? ""
    const marker = this.markers[this.at] ?? "", numbered = this.legal && markerOrdinal(marker) !== undefined
    // 글자로 적은 "\- 세부"(파서가 이스케이프한 것)·"ㅡ 세부" 는 목록 "- 세부" 와 형제다
    if (/^\\?[-–—―ㅡ]$/.test(marker)) this.open.push({ indent: 0, kind: "", depth, until: -1 })
    else this.open.push({ indent: -1, kind, depth, until: numbered ? this.until[this.at] : depth < 2 ? Infinity : -1 })
  }

  /** 아래 목록을 품은 부호 항목의 단계 (-1 = 없음) */
  get marked(): number { return this.open.filter(o => o.indent < 0).at(-1)?.depth ?? -1 }

  /**
   * 앞 부호 항목에 딸리지 않는 번호인가. 법정 체계의 "1." 은 "가." 보다 위이고, 서술 문단 뒤의 번호와 바로 아래 다시 □·ㅇ(below 단계)가 오는 번호
   * ("ㅇ 목적 … / 1. 추진 배경 / □ 현황")는 새 묶음의 제목이다
   */
  apart(below = Infinity): boolean {
    return !!this.blocks[this.at].ordered && (this.legal || this.afterText || below <= this.marked || this.stray())
  }

  /** 앞에 "1." 목록이 없는 "2.": 굵은 문단("**1. 시설기준**")·"비고 1. …" 의 다음 번호다. 앞 번호가 부호 항목의 글 안에 있으면
   *  ("라. 기 타 : 1) 신ㆍ구조문대비표" 다음 줄 "2) 입법예고") 그 항목에 딸린 번호다 */
  private stray(): boolean {
    const b = this.blocks[this.at], ordinal = markerOrdinal(b.marker) ?? 1
    return ordinal > 1 && !this.numbers.has(this.numberKey(b)) && !this.markText.includes(` ${b.marker!.replace(/\d+/, String(ordinal - 1))} `)
  }

  /** 목록 항목의 단계. first = 부호 항목 바로 아래나 새 목록의 첫 항목일 때의 단계 */
  next(first: number): number {
    const b = this.blocks[this.at], indent = b.indent ?? 0
    const number = b.ordered && b.marker ? numberClass(b.marker) : "", key = this.numberKey(b), until = this.until[this.at]
    this.open = this.open.filter(o => o.indent <= indent)
    const same = this.open.findIndex(o => o.indent === indent && o.kind === number)
    if (same >= 0) {
      this.open.length = same + 1
      this.open[same].until = until
    } else {
      // 부호 항목에 딸린 글머리 다음의 번호("가. / - / 1.")는 글머리가 아니라 그 부호 항목을 보고 정한다
      const [over, top] = [this.open.at(-2), this.open.at(-1)]
      const up = number && top?.kind === "" && top.indent === indent && over?.indent === -1 ? undefined : top
      const again = number ? markerOrdinal(b.marker) === 1 ? undefined : this.numbers.get(key) : up ? undefined : this.bullets[indent]
      const depth = again ?? (!up || up.indent < 0 || (up.indent === indent && number && this.stray()) ? first
        // 글머리 목록 사이의 번호는 형제로 둔다("- 하나 / 1. 둘")
        : up.indent === indent ? up.depth + (up.kind ? 1 : 0) : up.depth + indent - up.indent)
      this.close(o => o.depth > depth)
      this.open.push({ indent, kind: number, depth, until })
    }
    const { depth } = this.open.at(-1)!
    if (number) this.numbers.set(key, depth)
    else this.bullets[indent] = depth
    return depth
  }

  /** "1." 목록이 놓인 단계 */
  get numberDepth(): number { return this.numbers.get("1.|0") ?? 0 }

  private numberKey(b: MdBlock): string { return `${b.ordered && b.marker ? numberClass(b.marker) : ""}|${b.indent ?? 0}` }

  private close(done: (o: OpenItem) => boolean): void {
    while (this.open.length && done(this.open.at(-1)!)) this.open.pop()
  }
}
