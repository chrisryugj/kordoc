/**
 * reflowPages 쪽 세기(ParseOptions.reflowPages): 렌더러가 문서를 그리는 동안 문단 줄·개체를 그린 쪽을 모은다.
 * 조판 캐시로 쪽을 세지 못한 구역은 파서가 이 기록으로 쪽을 정한다(hwpx/page-reflow-fallback.ts·hwp5/page-reflow-fallback.ts).
 *
 * 구역은 렌더러가 XML 을 읽은 직후(조판으로 바뀌기 전) 요소를 문서 차례(앞 순회)로 번호 매겨 두고, 기록은 그 번호로 든다(렌더러 DOM 을
 * 붙잡지 않는다). 파서는 같은 XML 을 읽은 자기 DOM 을 같은 차례로 짝짓는다. 쪽은 구역 안 0부터다. 같은 문단을 두 번 그리면(되풀이 머리 행)
 * 처음 그린 쪽만 쓴다.
 */

/** 그린 글 조각: 글, 글자(코드 유닛)마다 왼쪽 x 와 마지막 글자의 오른쪽 끝 xs, 글자 상자의 세로 가운데 mid, 문단이 든 칸(본문이면 단)의 오른쪽 끝 right,
 *  문단 안 줄 번호, 전역 0-based 쪽. 자리는 쪽 안 HWPUNIT */
export interface ProbedText { text: string; xs: number[]; mid: number; right: number; line: number; page: number }

/** 렌더러가 부르는 자리(svg-render renderHwpxParts·renderSectionRoots, hwp5-scene, svg-section, svg-content drawPara·drawObject) */
export interface RenderProbe {
  /** 구역 XML 을 DOM 으로 짓기 직전(key: 구역 파트 이름): 크기를 이미 아는 구역은 여기서 크기 상한을 본다 */
  sized?(key: string): void
  /** 구역 XML 을 읽은 직후의 뿌리(key: 구역 파트 이름) */
  section(key: string, root: Element): void
  /** 한 구역을 나눠 그리는 조각 뿌리(구역 중간 구역 정의) */
  alias(part: Element, key: string): void
  /** 조각 하나를 그렸다: 전역 0-based 첫 쪽과 쪽 수 */
  placed(root: Element, from: number, pages: number): void
  /** 조각 하나의 쪽을 나눴다(그리기 전): 전역 쪽 수 누계. 조각을 조판하는 동안에도 문단마다 앞 조각까지의 누계로 부른다(시간 상한) */
  paged(total: number): void
  /** 문단 p 의 li 번째 줄을 전역 0-based 쪽에 그렸다 */
  line(p: Element, page: number, li: number): void
  /** 개체를 전역 0-based 쪽의 (x, y) 에 그렸다 */
  obj(el: Element, page: number, x: number, y: number): void
  /** 문단 p 의 글 조각 하나를 그렸다(form/seal-spot.ts 가 도장 기준 문구의 자리를 찾는다) */
  text?(p: Element, piece: ProbedText): void
}

/** 구역 하나의 기록: 읽은 직후 요소 차례의 이름(names)과, 그 차례 번호로 찾는 구역 안 0-based 쪽 */
export interface ProbedSection {
  names: string[]
  /** 읽은 직후 사본(keepCopy): names 와 같은 차례. 파서 DOM 이 없는 HWP 가 구조를 읽는다 */
  copy?: Element
  pages: number
  line(i: number): number[] | undefined
  obj(i: number): number | undefined
}

/**
 * 다시 짜 그릴 쪽 상한: 넘으면 그리기를 멈춘다(stopped). 렌더러는 쪽마다 수 MB 를 써(칸 나눔 표 162쪽 HWP 830MB) 큰 문서가 워커 메모리를 넘지 않게 한다.
 * 쪽 수는 문서 전체를 조판한 뒤 보니 상한이 아껴 주는 몫은 쪽 그리기뿐이다(rhwp issue8481 mode4 431쪽 HWP 최대 RSS: 1쪽에서 멈춤 817MB, 400쪽 914MB,
 * 다 그림 987MB). 431쪽 보고서가 다 그려지게 500쪽으로 둔다
 * 조판하는 동안에는 시간 상한만 본다: 넘긴 쪽을 어림해 멈추면 2단이나 쪽보다 큰 행에서 실제보다 많이 잡혀 261쪽 문서도 멈췄다
 */
export const MAX_PROBE_PAGES = 500

/** 다시 짜 그리기 시간 상한(밀리초): 넘으면 그리기를 멈춘다(stopped "time"). reflowPages 는 기본으로 켜지니 parse 가 렌더 한 번에 묶이지 않게 한다 */
export const MAX_PROBE_MS = 15000

/** 쪽 상한에 닿아 그리기를 멈출 때 던진다 */
export class ProbeStopped extends Error {}

/** 요소 이름(접두어 뺀 것): hwpx/page-dom.ts localName 과 같다 */
export const nameOf = (el: Element): string => {
  const n = el.nodeName, i = n.indexOf(":")
  return i >= 0 ? n.slice(i + 1) : n
}

/** 문서 차례(앞 순회) 요소 목록 */
export function elementOrder(root: Element): Element[] {
  const out: Element[] = []
  const stack: Element[] = [root]
  while (stack.length) {
    const el = stack.pop()!
    out.push(el)
    const kids = el.childNodes
    for (let i = (kids?.length ?? 0) - 1; i >= 0; i--) if (kids[i].nodeType === 1) stack.push(kids[i] as Element)
  }
  return out
}

interface Sec { names: string[]; copy?: Element; start: number; pages: number; lines: Array<number[] | undefined>; objs: Array<number | undefined> }

/** 문서 크기: 글자(hp:t) 수, 문단(빈 문단·칸 안 포함)과 표 칸을 더한 수 */
export interface ProbeSize { chars: number; units: number }
export const oversize = (s: ProbeSize, max: ProbeSize): boolean => s.chars > max.chars || s.units > max.units

/** 구역 뿌리의 크기. 요소 목록을 만들지 않고 센다(파서도 제 DOM 으로 같은 값을 구해 PageProbe 에 미리 알린다) */
export function sectionProbeSize(root: Element): ProbeSize {
  const size: ProbeSize = { chars: 0, units: 0 }
  const stack: Element[] = [root], depth = [0] // depth: 그 요소를 품은 hp:t 의 수. 글은 품은 hp:t 마다 한 번씩 센다
  while (stack.length) {
    const el = stack.pop()!, n = nameOf(el), texts = depth.pop()! + (n === "t" ? 1 : 0)
    if (n === "p" || n === "tc") size.units++
    const kids = el.childNodes
    for (let i = (kids?.length ?? 0) - 1; i >= 0; i--) {
      if (kids[i].nodeType === 1) { stack.push(kids[i] as Element); depth.push(texts) }
      else if (texts && (kids[i].nodeType === 3 || kids[i].nodeType === 4)) size.chars += kids[i].nodeValue!.length * texts
    }
  }
  return size
}

export class PageProbe implements RenderProbe {
  /** 상한에 닿아 멈췄다: "pages" 쪽 수(MAX_PROBE_PAGES), "time" 시간(deadline), "size" 문서 크기(maxSize). 기록을 쓰지 않는다 */
  stopped: false | "pages" | "time" | "size" = false
  /** HWP 를 레코드 어댑터로 그렸다(HWPX 변환본 길이 아니다) */
  viaAdapter = false
  private readonly secs = new Map<string, Sec>()
  private readonly at = new WeakMap<Element, { sec: Sec; i: number }>()
  private readonly owner = new WeakMap<Element, Sec>()
  private readonly closed = new WeakSet<Element>()
  private readonly size: ProbeSize = { chars: 0, units: 0 }

  /** sized 가 이미 크기를 더한 구역 */
  private readonly presized = new Set<string>()

  /** deadline: 이 시각(performance.now 기준)을 넘으면 멈춘다. maxSize: 읽은 구역들의 크기 합이 넘으면 조판하기 전에 멈춘다.
   *  knownSizes: 파서가 같은 구역 XML 을 읽어 미리 센 크기(파트 이름 → sectionProbeSize). 그 구역은 렌더러가 DOM 을 짓기 전에 상한을 본다 */
  constructor(private readonly keepCopy = false, private readonly deadline = Number.POSITIVE_INFINITY, private readonly maxSize?: ProbeSize, private readonly knownSizes?: ReadonlyMap<string, ProbeSize>) {}

  private stop(why: "pages" | "time" | "size"): never {
    this.stopped = why
    throw new ProbeStopped()
  }

  private grow(s: ProbeSize): void {
    this.size.chars += s.chars
    this.size.units += s.units
    if (oversize(this.size, this.maxSize!)) this.stop("size")
  }

  sized(key: string): void {
    const known = this.maxSize && !this.presized.has(key) ? this.knownSizes?.get(key) : undefined
    if (!known) return
    this.presized.add(key)
    this.grow(known)
  }

  section(key: string, root: Element): void {
    if (this.maxSize && !this.presized.has(key)) this.grow(sectionProbeSize(root))
    const order = elementOrder(root), names = order.map(nameOf)
    const sec: Sec = { names, ...(this.keepCopy ? { copy: root.cloneNode(true) as Element } : {}), start: -1, pages: 0, lines: [], objs: [] }
    order.forEach((el, i) => this.at.set(el, { sec, i }))
    this.secs.set(key.toLowerCase(), sec)
    this.owner.set(root, sec)
  }

  alias(part: Element, key: string): void {
    const sec = this.secs.get(key.toLowerCase())
    if (sec) this.owner.set(part, sec)
  }

  placed(root: Element, from: number, pages: number): void {
    const s = this.owner.get(root)
    if (!s) return
    if (s.start < 0) s.start = from
    s.pages += pages
  }

  paged(total: number): void {
    if (total > MAX_PROBE_PAGES) this.stop("pages")
    if (performance.now() > this.deadline) this.stop("time")
  }

  line(p: Element, page: number, li: number): void {
    if (page >= MAX_PROBE_PAGES) this.stop("pages")
    if (performance.now() > this.deadline) this.stop("time")
    const a = this.at.get(p)
    if (!a || this.closed.has(p)) return
    let l = a.sec.lines[a.i]
    if (l && li === 0) { this.closed.add(p); return }
    if (!l) a.sec.lines[a.i] = l = []
    l[li] = page
  }

  obj(el: Element, page: number): void {
    if (performance.now() > this.deadline) this.stop("time")
    const a = this.at.get(el)
    if (a && a.sec.objs[a.i] === undefined) a.sec.objs[a.i] = page
  }

  /** 구역 기록(쪽은 구역 안 0-based). 렌더러가 그리지 않은 구역(문서 끝 빈 구역)은 쪽 0 */
  get(key: string): ProbedSection | null {
    const s = this.secs.get(key.toLowerCase())
    if (!s) return null
    const start = Math.max(0, s.start)
    return {
      names: s.names, ...(s.copy ? { copy: s.copy } : {}), pages: s.pages,
      line: i => s.lines[i]?.map(g => g - start),
      obj: i => { const g = s.objs[i]; return g === undefined ? undefined : g - start },
    }
  }
}
