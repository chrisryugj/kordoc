/**
 * 도장 자리 재기: 도장을 오프셋 0 으로 넣은 구역을 미리보기 조판(render/)으로 한 번 짜서, 기준 문구가 그려진 자리와 도장 오프셋의 기준점을
 * 함께 받는다. 도장은 둘의 차이만큼 옮겨 적는다(form/seal.ts).
 *
 * 한글(맥 12.30 화면)은 표 칸에 넣은 글 앞 그림도 쪽 영역 안으로 제한을 끄면(flowWithText 0) 칸이 아니라 표가 든 본문 줄·본문 왼쪽을 기준으로
 * 놓고, 표가 쪽을 넘어가도 그 줄의 쪽에 그린다(render/object-anchor.ts overTextOrigin). 종전엔 세로를 칸 문단 기준으로 적고 가로는 합치지 않은 칸의
 * 폭만 더해, 법정 서식(licbyl) 273건의 도장이 하나도 제자리에 놓이지 않았다(세로 어긋남 중앙값 165mm).
 */

import type JSZip from "jszip"
import { elementOrder, MAX_PROBE_MS, nameOf, ProbeStopped, type ProbedText, type RenderProbe } from "../render/page-probe.js"
import { buildPara, elements, ln, num } from "../render/para-model.js"
import { renderHwpxPartsPages, zipPartReader } from "../render/svg-render.js"
import { puaShownMap } from "../roundtrip/source-map.js"

/** 조판할 구역 XML 크기 합의 상한(글자). 조판은 XML 의 20배 안팎을 메모리에 더 쓴다(16MB 보도자료 +280MB) */
const MAX_LAYOUT_XML = 50_000_000

/** 넣은 도장 하나: 그림 개체 id, 기준 문구, 같은 문단에서 그 앞에 있는 글(표시값) */
export interface SealMark { id: string; anchor: string; before: string }

/** 기준 문구가 그려진 자리. 쪽 안 HWPUNIT, 쪽은 전역 0-based. 문구가 두 줄에 걸치면 뒷줄 것 */
interface AnchorSpot {
  page: number
  left: number
  right: number
  /** 글자 상자의 세로 가운데 */
  mid: number
  /** 문구 오른쪽부터 칸(본문이면 단) 오른쪽 끝까지 */
  room: number
  /** 문단 안 줄 번호(0-based) */
  line: number
}

export interface SealSpot extends AnchorSpot {
  /** 오프셋 0 인 도장이 놓인 자리 */
  origin: { page: number; x: number; y: number }
  /** 도장을 넣은 문단의 저장된 줄마다 글자 위치(textpos). 도장 뒤 줄은 그림 칸만큼 민 값 */
  lines: number[]
}

const noSpace = (s: string): string => s.replace(/\s/g, "")

/** 그린 글에서 기준 문구의 자리. 빈칸은 조판이 빼거나 늘리므로 빈칸 아닌 글자끼리 맞댄다 */
function findAnchor(pieces: ProbedText[], { anchor, before }: SealMark): AnchorSpot | undefined {
  const chars: Array<{ ch: string; x0: number; x1: number; piece: ProbedText }> = []
  for (const piece of pieces) {
    const shown = puaShownMap(piece.text)
    for (let i = 0; i < shown.text.length; i++) {
      if (shown.text[i].trim()) chars.push({ ch: shown.text[i], x0: piece.xs[shown.from[i]], x1: piece.xs[shown.to[i]], piece })
    }
  }
  const drawn = chars.map(c => c.ch).join(""), want = noSpace(anchor), head = noSpace(before)
  if (!want) return undefined
  let start = drawn.startsWith(want, head.length) ? head.length : -1
  if (start < 0) {
    // 누름틀 안내문처럼 그리지 않는 글이 앞에 있으면 글자 차례가 밀린다: 같은 문구의 등장 순번으로 찾는다
    let nth = 0
    for (let i = (head + want).indexOf(want); i >= 0 && i < head.length; i = (head + want).indexOf(want, i + want.length)) nth++
    for (let from = 0; nth >= 0; nth--, from = start + want.length) if ((start = drawn.indexOf(want, from)) < 0) return undefined
  }
  const { piece } = chars[start + want.length - 1]
  const last = chars.slice(start, start + want.length).filter(c => c.piece.line === piece.line)
  const right = Math.max(...last.map(c => c.x1))
  return { page: piece.page, left: Math.min(...last.map(c => c.x0)), right, mid: piece.mid, room: piece.right - right, line: piece.line }
}

/** 도장 그림(8칸) 뒤 줄의 저장된 글자 위치를 그만큼 민다: 그대로 두면 뒤 줄 글이 여덟 글자씩 당겨진다 */
function shiftLines(host: Element, seal: Element): number[] {
  const m = buildPara(host), at = m.objs.find(o => o.el === seal)?.index ?? Infinity
  const segs = elements(host).filter(e => ln(e) === "linesegarray").flatMap(e => elements(e).filter(s => ln(s) === "lineseg"))
  return segs.map((seg, k) => {
    const pos = num(seg, "textpos") + (k > 0 && m.segs[k].textpos >= at ? 8 : 0)
    seg.setAttribute("textpos", String(pos))
    return pos
  })
}

/**
 * sections: 도장을 오프셋 0 으로 넣은 구역 XML(파트 이름별, 모든 구역). 도장을 모두 그리면 바로 멈추고, 크기(MAX_LAYOUT_XML)·시간(MAX_PROBE_MS)
 * 상한에 닿거나 그리지 못하면 그때까지 잰 것만 준다. 결과에 없는 도장은 부르는 쪽이 어림한 자리를 쓴다
 */
export async function findSealSpots(zip: JSZip, sections: ReadonlyMap<string, string>, marks: SealMark[]): Promise<Map<string, SealSpot>> {
  const spots = new Map<string, SealSpot>()
  if ([...sections.values()].reduce((n, xml) => n + xml.length, 0) > MAX_LAYOUT_XML) return spots
  const ids = new Set(marks.map(m => m.id)), deadline = performance.now() + MAX_PROBE_MS
  const seals = new Map<Element, string>(), texts = new Map<Element, ProbedText[]>()
  const hosts = new Map<string, Element>(), origins = new Map<string, SealSpot["origin"]>(), lines = new Map<Element, number[]>()
  const onTime = (): void => { if (performance.now() > deadline) throw new ProbeStopped() }
  const probe: RenderProbe = {
    section(_key, root) {
      for (const el of elementOrder(root)) {
        const id = nameOf(el) === "pic" ? el.getAttribute("id") : null, host = el.parentNode?.parentNode as Element | null
        if (!id || !ids.has(id) || !host) continue
        seals.set(el, id)
        hosts.set(id, host)
        texts.set(host, [])
        lines.set(host, shiftLines(host, el))
      }
    },
    alias() {}, placed() {}, paged: onTime, line: onTime,
    text(p, piece) { texts.get(p)?.push(piece) },
    obj(el, page, x, y) {
      const id = seals.get(el)
      if (!id || origins.has(id)) return
      origins.set(id, { page, x, y })
      if (origins.size === ids.size) throw new ProbeStopped()
    },
  }
  const parts = zipPartReader(zip)
  try {
    await renderHwpxPartsPages({ ...parts, text: name => sections.has(name) ? Promise.resolve(sections.get(name)!) : parts.text(name) }, { reflow: true, probe }, () => new Set())
  } catch { /* 도장을 다 그려 멈췄거나 그릴 수 없는 문서: 잰 것만 쓴다 */ }
  for (const mark of marks) {
    const origin = origins.get(mark.id), host = hosts.get(mark.id)
    const found = host && findAnchor(texts.get(host)!, mark)
    if (origin && found) spots.set(mark.id, { ...found, origin, lines: lines.get(host)! })
  }
  return spots
}
