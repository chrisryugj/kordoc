/**
 * 본문 차트(hp:chart)를 그림 틀로 그리도록 준비한다. 한글은 차트를 hp:switch 에 넣어 새 갈래(hp:case)에 hp:chart 를, 옛 갈래(hp:default)에 같은 자리·크기의
 * hp:ole 을 적고, 한글이 그린 차트 그림은 그 OLE 개체에 들어 있다(image/ole-picture). 갈래를 풀어 hp:chart 만 남기고 OLE 참조를 옮겨 적는다.
 * 그림 든 OLE 이 없는 차트(kordoc 이 만든 문서)와 차트 파트만 고친 문서(개체 그림이 옛것)는 차트 자료로 그린 그림을 단다(chart-data-svg)
 */
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { oleChartXml } from "../hwp5/ole-chart.js"
import { isOle, olePicture } from "../image/ole-picture.js"
import { plainImage, readWithin } from "../image/packed.js"
import { parseChartXml } from "../shared/chart-xml.js"
import { chartDataSvg } from "./chart-data-svg.js"
import { MAX_IMAGE_BYTES } from "./page-images.js"
import { elements, ln, num } from "./para-model.js"
import type { RenderImage } from "./svg-content.js"
import type { WmfBudget } from "./wmf-svg.js"

/** 문서 하나에서 차트 자료로 그리는 동안 읽는 XML 과 만드는 SVG 의 글자 수 합 상한. 같은 파트를 크기만 바꿔 수만 번 가리킨 문서가 그만큼 그리지 않게 한다 */
const MAX_CHART_CHARS = 32 * 1024 * 1024

/**
 * 차트가 든 hp:switch 를 새 갈래(hp:case)의 내용으로 바꾸고, 옛 갈래에 적힌 hp:ole 을 돌려준다. 갈래에는 변경 추적의 삭제 표시가 함께 들 수 있어 통째로 옮긴다.
 * 고르지 않은 갈래에 든 차트는 null
 */
function unwrap(chart: Element): Element | null | undefined {
  const branch = chart.parentNode as Element | null, wrap = branch?.parentNode as Element | null
  if (!branch || !wrap || ln(wrap) !== "switch") return undefined
  const host = wrap.parentNode as Element | null
  if (!host || ln(branch) !== "case") return null
  const ole = elements(wrap).flatMap(elements).find(e => ln(e) === "ole")
  // 묶음 안 자리·크기 행렬(hp:renderingInfo)은 hp:chart 에 없고 hp:ole 에만 적는다. 행렬 없는 개체가 있으면 묶음 전체의 배율을 잃는다
  if (ole && ln(host) === "container") for (const c of elements(ole)) if (!findChildByLocalName(chart, ln(c))) chart.appendChild(c)
  while (branch.firstChild) host.insertBefore(branch.firstChild, wrap)
  host.removeChild(wrap)
  return ole
}

/** 문서 하나의 차트를 준비하는 동안 함께 쓰는 것 */
export class ChartPictures {
  private left = MAX_CHART_CHARS
  /** 차트 파트와 견주려고 푸는 OLE 바이트의 남은 몫 */
  private unpack = { left: MAX_IMAGE_BYTES }
  private stale = new Map<string, boolean>()
  private parts = new Map<string, string | undefined>()
  private data = new Map<string, string>()
  /** 그리지 못해 경고한 차트 파트 */
  private failed = new Set<string>()

  /** part: 차트 파트의 XML 을 읽는다(없으면 빈 글) */
  constructor(private images: Map<string, RenderImage>, private wmf: WmfBudget, private warnings: string[], private part: (name: string) => Promise<string | undefined>) {}

  async prepare(root: Element): Promise<void> {
    for (const el of Array.from(root.getElementsByTagName("*") as unknown as Element[])) {
      if (ln(el) !== "chart") continue
      const ole = unwrap(el)
      if (ole === null) continue
      const name = el.getAttribute("chartIDRef") ?? "", ref = ole?.getAttribute("binaryItemIDRef")
      if (!this.parts.has(name)) this.parts.set(name, await this.part(name))
      const xml = this.parts.get(name)
      if (ref && this.images.has(ref) && !this.isStale(ref, name, xml)) el.setAttribute("binaryItemIDRef", ref)
      else this.drawFromData(el, name, xml)
    }
  }

  /** OLE 개체의 그림 대신 차트 자료로 그려야 하나. 같은 개체·같은 파트는 한 번만 견준다 */
  private isStale(ref: string, name: string, xml: string | undefined): boolean {
    const key = `${ref}|${name}`
    let stale = this.stale.get(key)
    if (stale === undefined) this.stale.set(key, stale = !!xml && this.differs(ref, name, xml))
    return stale
  }

  /** 개체에 그림이 없거나, 차트 파트의 자료가 개체에 든 사본과 다른가(파트만 고친 문서다). 한글이 저장한 두 벌은 줄바꿈만 다를 때가 있어 자료로 견준다 */
  private differs(ref: string, name: string, xml: string): boolean {
    const bytes = readWithin(this.images.get(ref)!, this.unpack)
    if (!(bytes instanceof Uint8Array)) return false
    if (isOle(bytes) && !olePicture(bytes)) return true
    const own = oleChartXml(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))?.toString("utf8")
    if (!own || own === xml) return false
    if (!this.data.has(name)) this.data.set(name, JSON.stringify(parseChartXml(xml)))
    return JSON.stringify(parseChartXml(own)) !== this.data.get(name)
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
        if (!this.failed.has(name)) this.warnings.push(`차트 ${name}: 그릴 수 없어 생략`)
        this.failed.add(name)
        return
      }
      this.left -= svg.length
      this.images.set(key, { ...plainImage(Buffer.from(svg, "utf8")), name, mime: "image/svg+xml", wmf: this.wmf })
    }
    chart.setAttribute("binaryItemIDRef", key)
  }
}
