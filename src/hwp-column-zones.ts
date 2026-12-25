/**
 * 구역 중간 단 영역(다단 설정 나누기)의 줄 좌표를 쪽 좌표로 옮긴다. 렌더(render/column-regions.ts)와 HWP·HWPX 쪽 경계(page-boundary.ts)가 함께 쓴다.
 *
 * 구역 첫 문단이 아닌 본문 문단에 단 정의가 있으면 그 문단부터 새 단 영역이다. 한컴은 그 영역 줄의 vertpos 를 영역 위부터 0 으로 다시 적고,
 * 단 안 horzpos 를 단 기준(오른쪽 단도 0)으로 저장한다(한컴 저장본: 제목 1단 뒤 2단 영역 첫 줄 vertpos 0, 단 나누기 뒤 오른쪽 단도 0·0).
 * 그대로 두면 vertpos 가 되돌아갈 때마다 새 쪽으로 읽혀 단마다 쪽이 하나씩 늘었다(한컴 PDF 2쪽 문서가 4쪽).
 * 영역 위 = 앞 영역에서 가장 아래 줄의 바닥(줄 간격은 뺀다) + 구역 정의의 단 사이 간격(spaceColumns, 기본 1134): rhwp shortcut 한컴 2020 PDF 는
 * 간격 2000 문서라 줄 간격이 400·500·600 으로 달라도 높이 1000 줄 다음 영역이 늘 3000 아래다
 * 영역 줄이 이미 쪽 좌표로 저장됐으면(되돌아가지 않음) 그대로 둔다.
 *
 * 배분 다단은 글을 단마다 고르게 나눈다. 단 나누기는 다음 단이 아니라 여기까지를 나누고 그 아래에서 새로 시작하라는 뜻이고, 줄이 하나씩만 가면 단마다
 * 같은 자리(0)로 저장된다(rhwp shortcut 한컴 2020 PDF 3쪽: 두 단 여섯 줄 아래 왼쪽에 "<편집 화면 분할에서>", 오른쪽에 "화면 이동". 다음 쪽으로 읽어
 * 7쪽 문서가 14쪽)
 */

/** 단 수, 첫 단 폭, 배분 다단인가, c 번째 단의 왼쪽 자리 */
export interface ZoneColumns { n: number; w: number; balanced: boolean; left(c: number): number }

export interface ZoneParagraph {
  /** 이 문단에서 시작하는 단 정의(구역 첫 문단 것은 first 로 준다) */
  columns?: ZoneColumns
  pageBreak: boolean
  columnBreak: boolean
  /** 세로·가로 자리와 줄 높이·폭 */
  lines: Array<{ v: number; h: number; vs: number; hs: number }>
}

/** 옮긴 줄 자리. turn: 다음 단으로 넘어간 줄(되돌아갔지만 쪽 나눔이 아니다) */
export interface ZoneLine { v: number; h: number; turn: boolean }

/** 구역 중간에 단 수가 바뀌는 영역이 있으면 문단마다 옮긴 줄, 없으면 null. between = 구역 정의의 단 사이 간격 */
export function placeColumnZones(first: ZoneColumns, paras: ZoneParagraph[], bodyH: number, between: number): ZoneLine[][] | null {
  let zone = first
  if (!paras.some((p, i) => {
    if (i === 0 || !p.columns) return false
    const changed = p.columns.n !== zone.n
    zone = p.columns
    return changed
  })) return null

  zone = first
  /** 지금 영역의 위(쪽 좌표)와 단, 지금 쪽에서 내려온 가장 아래 줄 바닥(모든 단 중) */
  let top = 0, col = 0, pageBottom = 0
  /** 앞 줄 vertpos: 영역 좌표(되돌아감 판정)와 쪽 좌표(영역이 지역 좌표로 저장됐나) */
  let prevV = Number.NEGATIVE_INFINITY, prevRight = 0, prevPageV = Number.NEGATIVE_INFINITY
  return paras.map((p, i) => {
    if (!p.lines.length) return []
    if (i > 0 && (p.columns || (p.columnBreak && zone.balanced && zone.n > 1))) {
      zone = p.columns ?? zone
      col = 0
      const l0 = p.lines[0]
      // 영역 첫 줄이 앞 줄 자리나 그 위로 되돌아갔으면 영역 기준으로 저장된 것: 앞 내용 아래부터, 쪽에 안 들면 다음 쪽 맨 위
      const next = pageBottom > 0 ? pageBottom + between : 0
      top = !p.pageBreak && l0.v <= prevPageV && next + l0.v + l0.vs <= bodyH ? next : 0
      if (top === 0) pageBottom = 0
      // 영역 첫 줄은 단을 넘기지 않는다
      prevV = Number.NEGATIVE_INFINITY
    }
    return p.lines.map((l, k) => {
      let turn = false
      // 쪽 나누기 문단은 앞 줄과 같은 자리(둘 다 0)로 저장돼도 새 쪽이고 남은 단을 건넌다
      if (k === 0 && p.pageBreak) { col = 0; top = 0; pageBottom = 0 }
      // 단 나누기 문단과 배분 다단의 줄은 앞 줄과 같은 높이(둘 다 단 맨 위 0)로 저장돼도 다음 단이다(앞 줄 오른쪽에 나란히 놓인 줄 조각은 아니다)
      else if (l.v < prevV || (l.v === prevV && ((k === 0 && p.columnBreak) || (zone.balanced && l.h < prevRight)))) {
        // 되돌아감: 다단이면 다음 단, 마지막 단 다음(또는 1단)이면 새 쪽
        if (zone.n > 1 && col + 1 < zone.n) { col++; turn = true }
        else { col = 0; top = 0; pageBottom = 0 }
      }
      prevV = l.v
      prevRight = l.h + l.hs
      const v = top + l.v
      prevPageV = v
      pageBottom = Math.max(pageBottom, v + l.vs)
      return { v, h: zone.n > 1 && col > 0 && l.h < zone.w ? l.h + Math.round(zone.left(col)) : l.h, turn }
    })
  })
}
