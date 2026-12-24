/**
 * 본문 차트(hp:chart)를 그림 틀로 그리도록 준비한다. 한글은 차트를 hp:switch 에 넣어 새 갈래(hp:case)에 hp:chart 를, 옛 갈래(hp:default)에 같은 자리·크기의
 * hp:ole 을 적고, 한글이 그린 차트 그림은 그 OLE 개체에 들어 있다(image/ole-picture). 갈래를 풀어 hp:chart 만 남기고 OLE 참조를 옮겨 적는다.
 * OLE 이 없는 차트(kordoc 이 만든 문서)와 차트 파트만 고친 문서(개체 그림이 옛것)는 차트 자료로 그린 그림을 단다(chart-data-svg)
 */
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { oleChartXml } from "../hwp5/ole-chart.js"
import { plainImage, readWithin } from "../image/packed.js"
import { parseChartXml } from "../shared/chart-xml.js"
import { chartDataSvg } from "./chart-data-svg.js"
import { MAX_IMAGE_BYTES } from "./page-images.js"
import { elements, ln, num } from "./para-model.js"
import type { RenderImage } from "./svg-content.js"
import type { WmfBudget } from "./wmf-svg.js"

/** 문서 하나에서 차트 자료로 그리는 동안 읽는 XML 과 만드는 SVG 의 글자 수 합 상한. 같은 파트를 크기만 바꿔 수만 번 가리킨 문서가 그만큼 그리지 않게 한다 */
const MAX_CHART_CHARS = 32 * 1024 * 1024

/** 차트가 든 hp:switch 를 새 갈래(hp:case)의 내용으로 바꾸고, 옛 갈래에 적힌 OLE 참조를 돌려준다. 갈래에는 변경 추적의 삭제 표시가 함께 들 수 있어 통째로 옮긴다 */
function unwrap(chart: Element): string | undefined {
  let ref: string | undefined
  for (;;) {
    const branch = chart.parentNode as Element | null, wrap = branch?.parentNode as Element | null
    if (!branch || !wrap || ln(branch) !== "case" || ln(wrap) !== "switch") return ref
    ref ??= elements(wrap).flatMap(elements).find(e => ln(e) === "ole")?.getAttribute("binaryItemIDRef") ?? undefined
    while (branch.firstChild) wrap.parentNode!.insertBefore(branch.firstChild, wrap)
    wrap.parentNode!.removeChild(wrap)
  }
}

/** 문서 하나의 차트를 준비하는 동안 함께 쓰는 것 */
export class ChartPictures {
  private left = MAX_CHART_CHARS
  /** 차트 파트와 견주려고 푸는 OLE 바이트의 남은 몫 */
  private unpack = { left: MAX_IMAGE_BYTES }
  private stale = new Map<string, boolean>()
  private parts = new Map<string, string | undefined>()
  private data = new Map<string, string>()

  /** part: 차트 파트의 XML 을 읽는다(없으면 빈 글) */
  constructor(private images: Map<string, RenderImage>, private wmf: WmfBudget, private warnings: string[], private part: (name: string) => Promise<string | undefined>) {}

  async prepare(root: Element): Promise<void> {
    for (const el of Array.from(root.getElementsByTagName("*") as unknown as Element[])) {
      if (ln(el) !== "chart") continue
      const name = el.getAttribute("chartIDRef") ?? "", ref = unwrap(el)
      if (!this.parts.has(name)) this.parts.set(name, await this.part(name))
      const xml = this.parts.get(name)
      if (ref && this.images.has(ref) && !this.isStale(ref, name, xml)) el.setAttribute("binaryItemIDRef", ref)
      else this.drawFromData(el, name, xml)
    }
  }

  /** 차트 파트의 자료가 OLE 개체에 든 사본과 다른가: 파트만 고친 문서다. 한글이 저장한 두 벌은 줄바꿈만 다를 때가 있어 자료로 견준다 */
  private isStale(ref: string, name: string, xml: string | undefined): boolean {
    const key = `${ref}|${name}`
    let stale = this.stale.get(key)
    if (stale === undefined) {
      const bytes = xml ? readWithin(this.images.get(ref)!, this.unpack) : null
      const own = bytes instanceof Uint8Array ? oleChartXml(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))?.toString("utf8") : undefined
      if ((stale = !!own && own !== xml)) {
        if (!this.data.has(name)) this.data.set(name, JSON.stringify(parseChartXml(xml!)))
        stale = JSON.stringify(parseChartXml(own!)) !== this.data.get(name)
      }
      this.stale.set(key, stale)
    }
    return stale
  }

  /** 차트 자료로 그린 그림을 문서 그림으로 올리고 그 참조를 적는다. 같은 파트·같은 크기는 한 번만 그린다 */
  private drawFromData(chart: Element, name: string, xml: string | undefined): void {
    const sz = findChildByLocalName(chart, "sz"), w = num(sz, "width"), h = num(sz, "height"), key = `${name}|${w}|${h}`
    if (!this.images.has(key)) {
      let svg: string | undefined
      if (xml && (this.left -= xml.length) > 0) try {
        svg = chartDataSvg(xml, w / 75, h / 75) // HWPUNIT 75 = 96 dpi 한 점
      } catch { /* 깨진 차트 자료 */ }
      if (!svg) {
        const warning = `차트 ${name}: 그릴 수 없어 생략`
        if (!this.warnings.includes(warning)) this.warnings.push(warning)
        return
      }
      this.left -= svg.length
      this.images.set(key, { ...plainImage(Buffer.from(svg, "utf8")), name, mime: "image/svg+xml", wmf: this.wmf })
    }
    chart.setAttribute("binaryItemIDRef", key)
  }
}
