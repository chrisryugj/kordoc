/**
 * 변경 추적 문서의 조판 캐시. 한컴은 변경 추적 플래그가 선 HWP 를 ViewText(지운 글·바뀐 이력까지 담은 사본)로 조판하고,
 * 줄 캐시(PARA_LINE_SEG)도 ViewText 에만 온전히 둔다. BodyText 는 줄 캐시가 비었거나 일부만 있어 쪽 판정이 섹션 근사로 떨어졌다
 * (rhwp samples issue5169_viewtext_changetracking: BodyText 줄 2개, ViewText 문단 164개에 줄 723개, 한컴 인쇄 6쪽).
 *
 * ViewText 의 보이는 글은 DocInfo 변경 기록(TRACK_CHANGE)이 숨김으로 표시한 범위(PARA_RANGE_TAG)를 뺀 글이다. 문단 끝(CR)이 숨겨진
 * 문단은 다음 문단과 합쳐 한 문단이 된다(rhwp tracked_viewtext 와 같은 규칙). 그렇게 묶은 문단의 보이는 글이 구역의 모든 BodyText 문단과
 * 차례대로 같을 때만 ViewText 줄 캐시를 BodyText 레코드에 옮겨 심는다. 하나라도 다르면 구역을 건드리지 않는다.
 * - 숨긴 글이 없는 홑 문단: 하위 레코드 구조(표 칸 문단 등)가 같으면 줄 캐시를 모두 옮긴다.
 * - 숨긴 글이 있거나 묶인 문단: 문단 자신의 줄만 옮기고, 줄 시작 위치(원본 축, 숨긴 글 포함)를 보이는 글 축으로 바꾼다.
 */
import { TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE, TAG_PARA_LINE_SEG, TAG_PARA_RANGE_TAG, type HwpRecord } from "./record.js"

/** HWPTAG_TRACK_CHANGE (HWPTAG_BEGIN + 80): 종류 u32(0x10 삽입·0x11 삭제) … 숨김 u32 @22 */
const TAG_TRACK_CHANGE = 0x10 + 80
const ROW = 36

/**
 * 범위 표지 값(상위 8비트 종류·하위 24비트 1부터 센 기록 번호)이 BodyText 에 없는 글인가: 삭제는 숨김 값과 상관없이 BodyText 에서 빠지고
 * (rhwp issue6764 1613000 항공교통관제사 보고서: 숨김 0 인 삭제 기록의 "제1절 "·탭·문단 끝이 BodyText 에 없어 목차 두 줄이 한 문단),
 * 삽입은 숨긴 것만 뺀다(issue5169: 숨김 0 인 삽입 328 범위는 BodyText 에 있다)
 */
export function trackHiddenTags(docInfo: HwpRecord[]): (tag: number) => boolean {
  const hidden: Array<number | null> = []
  for (const r of docInfo) {
    if (r.tagId !== TAG_TRACK_CHANGE) continue
    const kind = r.data.length >= 4 ? r.data.readUInt32LE(0) : 0
    hidden.push(kind === 0x11 || (kind === 0x10 && r.data.length >= 26 && r.data.readUInt32LE(22) === 1) ? kind : null)
  }
  return tag => {
    const kind = hidden[(tag & 0xffffff) - 1]
    return kind != null && kind === tag >>> 24
  }
}

interface Para { start: number; end: number; units: number[]; hidden: boolean[] }

function paragraphs(recs: HwpRecord[], isHidden: (tag: number) => boolean): Para[] {
  const base = recs.find(r => r.tagId === TAG_PARA_HEADER)?.level ?? 0
  const out: Para[] = []
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]
    if (r.tagId === TAG_PARA_HEADER && r.level === base) {
      if (out.length) out[out.length - 1].end = i
      out.push({ start: i, end: recs.length, units: [13], hidden: [false] })
    } else if (out.length && r.level === base + 1) {
      const p = out[out.length - 1]
      if (r.tagId === TAG_PARA_TEXT && r.data.length >= 2) {
        p.units = Array.from({ length: r.data.length >> 1 }, (_, k) => r.data.readUInt16LE(k * 2))
        p.hidden = p.units.map(() => false)
      } else if (r.tagId === TAG_PARA_RANGE_TAG) {
        for (let o = 0; o + 12 <= r.data.length; o += 12) {
          if (!isHidden(r.data.readUInt32LE(o + 8))) continue
          for (let k = r.data.readUInt32LE(o), e = Math.min(r.data.readUInt32LE(o + 4), p.hidden.length); k < e; k++) p.hidden[k] = true
        }
      }
    }
  }
  return out
}

const directSegs = (recs: HwpRecord[], p: Para, level: number): HwpRecord[] =>
  recs.slice(p.start + 1, p.end).filter(r => r.tagId === TAG_PARA_LINE_SEG && r.level === level)

/** 숨긴 글 없는 홑 문단: 줄 캐시를 뺀 하위 구조가 같으면 ViewText 하위 레코드 차례대로, 줄 캐시만 ViewText 것을 쓴다 */
function transplantSubtree(body: HwpRecord[], bp: Para, view: HwpRecord[], vp: Para): HwpRecord[] | null {
  const b = body.slice(bp.start + 1, bp.end).filter(r => r.tagId !== TAG_PARA_LINE_SEG)
  const v = view.slice(vp.start + 1, vp.end)
  const vNoSeg = v.filter(r => r.tagId !== TAG_PARA_LINE_SEG)
  // 칸 안 문단에 숨긴 글이 있으면 글 축이 달라 그 줄을 쓸 수 없다: 하위 문단 글도 같아야 한다
  if (b.length !== vNoSeg.length || b.some((r, k) => r.tagId !== vNoSeg[k].tagId || r.level !== vNoSeg[k].level
    || (r.tagId === TAG_PARA_TEXT && !r.data.equals(vNoSeg[k].data)))) return null
  let k = 0
  return [body[bp.start], ...v.map(r => (r.tagId === TAG_PARA_LINE_SEG ? r : b[k++]))]
}

/**
 * 문단 자신의 줄만: 묶음 문단들의 줄을 차례로 이어 보이는 글 축으로 옮긴다(뒤 문단 줄의 시작 위치는 앞 문단 글 길이만큼 민다). 묶음 첫 문단에
 * 줄이 없으면 옮기지 않는다. 숨기지 않은 삭제로 묶인 문단은 한컴이 저마다 줄을 짰다(issue6764 1613000: 목차 두 문단 61560·64360 줄)
 */
function transplantRows(body: HwpRecord[], bp: Para, view: HwpRecord[], group: Para[], level: number): HwpRecord[] | null {
  if (!directSegs(view, group[0], level).length) return null
  const hidden = group.flatMap(p => p.hidden)
  const visibleBefore: number[] = [0]
  for (const h of hidden) visibleBefore.push(visibleBefore[visibleBefore.length - 1] + (h ? 0 : 1))
  const rows: Buffer[] = []
  let last = -1, base = 0
  for (const p of group) {
    const seg = directSegs(view, p, level)[0]
    for (let o = 0; seg && o + ROW <= seg.data.length; o += ROW) {
      const src = base + seg.data.readUInt32LE(o)
      if (src >= visibleBefore.length) return null
      const at = visibleBefore[src]
      if (at < last) return null
      if (at === last) continue // 숨긴 글만 든 줄
      const row = Buffer.from(seg.data.subarray(o, o + ROW))
      row.writeUInt32LE(at, 0)
      rows.push(row)
      last = at
    }
    base += p.units.length
  }
  if (!rows.length) return null
  const data = Buffer.concat(rows)
  const sub = body.slice(bp.start + 1, bp.end).filter(r => !(r.tagId === TAG_PARA_LINE_SEG && r.level === level))
  // 문단 머리·글·글자 모양 다음(범위 표지·개체 앞)이 줄 캐시 자리
  let at = 0
  while (at < sub.length && sub[at].level === level && (sub[at].tagId === TAG_PARA_TEXT || sub[at].tagId === TAG_CHAR_SHAPE)) at++
  return [body[bp.start], ...sub.slice(0, at), { tagId: TAG_PARA_LINE_SEG, level, size: data.length, data }, ...sub.slice(at)]
}

/**
 * BodyText 구역 레코드에 ViewText 구역의 줄 캐시를 옮겨 심은 레코드. 문단 대응이 하나라도 어긋나면 null(구역을 그대로 둔다).
 * 옮겨 심지 못한 문단은 BodyText 레코드를 그대로 쓴다.
 */
export function withViewTextLineSegs(body: HwpRecord[], view: HwpRecord[], isHidden: (tag: number) => boolean): HwpRecord[] | null {
  const bps = paragraphs(body, isHidden), vps = paragraphs(view, isHidden)
  if (!bps.length || !vps.length || bps[0].start !== 0) return null
  const level = body[0].level + 1
  const groups: Para[][] = []
  for (let i = 0; i < vps.length;) {
    const group = [vps[i++]]
    while (i < vps.length) {
      const p = group[group.length - 1]
      if (!(p.units[p.units.length - 1] === 13 && p.hidden[p.hidden.length - 1])) break
      group.push(vps[i++])
    }
    groups.push(group)
  }
  if (groups.length !== bps.length) return null
  for (let i = 0; i < bps.length; i++) {
    const visible = groups[i].flatMap(p => p.units.filter((_, k) => !p.hidden[k]))
    const units = bps[i].units
    if (visible.length !== units.length || visible.some((u, k) => u !== units[k])) return null
  }
  const out: HwpRecord[] = []
  let moved = 0
  for (let i = 0; i < bps.length; i++) {
    const bp = bps[i], group = groups[i]
    const plain = group.length === 1 && !group[0].hidden.some(Boolean)
    const next = (plain ? transplantSubtree(body, bp, view, group[0]) : null) ?? transplantRows(body, bp, view, group, level)
    if (next) moved++
    out.push(...(next ?? body.slice(bp.start, bp.end)))
  }
  return moved ? out : null
}
