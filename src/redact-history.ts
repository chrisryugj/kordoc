/**
 * HWP 5.x 문서 이력(DocHistory/HistoryLastDoc·VersionLog*) 가리기. 한글의 문서 이력 관리를 쓴 파일은 지난 판과의 차이와 마지막 판 전체를
 * HWPML 글(UTF-16)로 담는다. 태그째 문자열 조각으로만 훑으면 글자 모양이 바뀌는 자리마다 <TEXT><CHAR> 가 갈린 번호를 못 찾고,
 * 이름·주소 규칙은 바이너리 조각에서 빠져 지난 판의 이름·주소와 작성자가 그대로 남았다(잔존·미검사 보고도 없었다).
 * 문단(<P>)·표 행(<ROW>) 단위로 태그를 걷은 글에서 모든 규칙을 돌려 같은 길이로 가린다.
 *
 * 스트림은 레코드(종류 1바이트 + 길이 u32 + 자료)의 나열이다: 0x22 작성자, 0x23 설명, 0x30 지난 판과의 차이, 0x31 마지막 판. 그 밖의 종류(0x10·
 * 0x11·0x20·0x21)는 16바이트 이하의 값이다(코퍼스의 이력 문서 1건).
 */
import { crossCellPii, brokenPii, type RowCell } from "./redact-cells.js"
import { headingTracker, type GridCell } from "./redact-table.js"
import { findPii, type RedactFileHit, type RedactWhere, type ScrubCtx } from "./redact-scrub.js"
import type { RedactHit } from "./redact.js"

type Report = (rule: RedactFileHit["rule"], masked: string, where: RedactWhere) => void

const REC_WRITER = 0x22, REC_TEXT = 0x23
/** 태그로 시작하지 않는 레코드가 이보다 길면 글을 담았을 수 있다 */
const REC_VALUE_MAX = 64

/** 글과 글자마다의 바이트 자리 (-1: 탭·줄바꿈·문단 사이 같은 가상 공백) */
interface Unit { text: string; pos: number[]; gaps: number[] }
const unit = (): Unit => ({ text: "", pos: [], gaps: [] })
const gap = (u: Unit): void => { u.gaps.push(u.text.length); u.text += " "; u.pos.push(-1) }

const ENTITY: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }
/** 원문 xml[a, b) 를 엔티티 풀어 붙인다. 엔티티는 첫 글자 자리만 갖는다(가릴 글자가 엔티티인 일은 없다) */
function append(u: Unit, xml: string, a: number, b: number, base: number): void {
  for (let i = a; i < b; i++) {
    const m = xml[i] === "&" ? /^&(lt|gt|amp|quot|apos);/.exec(xml.slice(i, i + 6)) : null
    u.text += m ? ENTITY[m[1]] : xml[i]
    u.pos.push(base + i * 2)
    if (m) i += m[0].length - 1
  }
}

/** 낱말을 끊는 HWPML 글자 요소 */
const GAP_TAGS = new Set(["TAB", "LINEBREAK", "NBSPACE", "FWSPACE"])
const isMasked = (s: string, ctx: ScrubCtx): boolean => [...s].every((c) => c === ctx.maskChar || "*●○◯×#".includes(c))

/**
 * 문서 이력 스트림(해제본) 하나. buf 제자리 수정, known: 이력 글을 알아보고 검사했는가 (아니면 호출자가 미검사로 알린다)
 */
export function scrubDocHistory(buf: Buffer, ctx: ScrubCtx, mode: "mask" | "check", report: Report): { changed: boolean; known: boolean } {
  let changed = false
  const mc = ctx.maskChar.charCodeAt(0)
  const named = ctx.rules.includes("name")
  /** 가린 글자의 바이트 자리: 같은 글을 행 단위로 다시 볼 때 두 번 세지 않게. 글(u)은 가리기 전 그대로 둔다(줄이 갈린 값은 이은 글로 찾는다) */
  const done = new Set<number>()
  const apply = (u: Unit, hits: readonly RedactHit[], where: RedactWhere): void => {
    for (const h of hits) {
      let fresh = false
      for (let k = 0; k < h.length; k++) {
        const p = u.pos[h.index + k]
        if (p < 0 || h.masked[k] === u.text[h.index + k] || done.has(p)) continue
        done.add(p)
        fresh = true
        if (mode === "mask") { buf.writeUInt16LE(mc, p); changed = true }
      }
      if (fresh) report(h.rule, h.masked, where)
    }
  }
  const whole = (u: Unit): void => {
    if (!u.text.trim() || isMasked(u.text, ctx)) return
    apply(u, [{ rule: "name", masked: ctx.maskChar.repeat(u.text.length), index: 0, length: u.text.length }], "metadata")
  }
  const plain = (a: number, b: number): Unit => {
    const u = unit()
    for (let o = a; o + 1 < b; o += 2) { const c = buf.readUInt16LE(o); if (c === 0) break; u.text += String.fromCharCode(c); u.pos.push(o) }
    return u
  }

  const hwpml = (a: number, b: number): void => {
    const xml = buf.toString("utf16le", a, b - ((b - a) & 1))
    const paras: Unit[] = []
    const tables: Array<ReturnType<typeof headingTracker>> = []
    const rows: Array<Array<{ u: Unit; grid: GridCell }>> = []
    let author: Unit | null = null
    let inChar = false // 수식·개체 설명처럼 문단 안이지만 본문 글이 아닌 글은 따로 본다
    for (const m of xml.matchAll(/<(\/?)([A-Za-z]+)([^>]*)>|[^<]+/g)) {
      const at = m.index
      const tag = m[2]
      if (tag === undefined) {
        const u = author ?? (inChar ? paras[paras.length - 1] : undefined)
        if (u) append(u, xml, at, at + m[0].length, a)
        else if (m[0].length >= 2) { const own = unit(); append(own, xml, at, at + m[0].length, a); apply(own, findPii(own.text, ctx), "other") } // 문단 밖 글: 문서 정보·글자만 바뀐 차이
        continue
      }
      const open = m[1] === "", empty = m[3].endsWith("/")
      // 차이 기록은 바뀌기 전 글을 OLD 속성에 둔다
      const old = open ? /\bOLD="([^"]{2,})"/.exec(m[3]) : null
      if (old) { const u = unit(); const s = at + 1 + tag.length + old.index + 5; append(u, xml, s, s + old[1].length, a); apply(u, findPii(u.text, ctx), "other") }
      if (empty) { if (GAP_TAGS.has(tag) && paras.length) gap(paras[paras.length - 1]); continue }
      if (tag === "CHAR") inChar = open
      else if (tag === "AUTHOR") { if (open) author = unit(); else if (author) { if (named) whole(author); else apply(author, findPii(author.text, ctx), "metadata"); author = null } }
      else if (tag === "TABLE") { if (open) tables.push(headingTracker()); else tables.pop() }
      else if (tag === "ROW") {
        if (open) { rows.push([]); continue }
        const row = rows.pop()
        const heads = row && tables.length ? tables[tables.length - 1](row.map((c) => ({ ...c.grid, text: c.u.text }))) : []
        if (!row) continue
        const joined = unit()
        const cells = row.map((c, i): RowCell => ({ text: c.u.text, gaps: c.u.gaps, header: heads[i] }))
        cells.forEach((c, i) => apply(row[i].u, brokenPii(c, cells[i - 1]?.text ?? "", ctx), "table"))
        row.forEach((c, i) => { if (i) gap(joined); joined.text += c.u.text; for (const p of c.u.pos) joined.pos.push(p) })
        apply(joined, crossCellPii(row.map((c, i) => ({ text: c.u.text, header: heads[i] })), ctx), "table")
      } else if (tag === "CELL") {
        const num = (name: string): number => Number(new RegExp(`\\b${name}="(\\d+)"`).exec(m[3])?.[1] ?? 0)
        if (open && rows.length) rows[rows.length - 1].push({ u: unit(), grid: { col: num("ColAddr"), span: num("ColSpan") || 1, down: num("RowSpan") || 1, text: "" } })
      } else if (tag === "P") {
        if (open) { paras.push(unit()); continue }
        const u = paras.pop()
        if (!u) continue
        apply(u, findPii(u.text, ctx), "other")
        const cell = rows[rows.length - 1]?.at(-1)?.u
        if (!cell) { if (u.gaps.length) apply(u, brokenPii(u, "", ctx), "other"); continue }
        if (cell.text) gap(cell)
        for (const g of u.gaps) cell.gaps.push(g + cell.text.length)
        cell.text += u.text
        for (const p of u.pos) cell.pos.push(p)
      }
    }
  }

  // 레코드 나열. 길이가 스트림 끝에 맞아떨어지지 않으면 레코드가 아니다
  const recs: Array<[number, number, number]> = []
  let o = 0
  while (o + 5 <= buf.length) {
    const len = buf.readUInt32LE(o + 1)
    if (o + 5 + len > buf.length) break
    recs.push([buf[o], o + 5, o + 5 + len])
    o += 5 + len
  }
  if (o === buf.length) { // 빈 스트림도
    let known = true
    for (const [type, a, b] of recs) {
      if (type === REC_WRITER) { const u = plain(a, b); if (named) whole(u); else apply(u, findPii(u.text, ctx), "metadata") }
      else if (type === REC_TEXT) { const u = plain(a, b); apply(u, findPii(u.text, ctx), "metadata") }
      else if (/^[\uFEFF\s]*</.test(buf.toString("utf16le", a, Math.min(b, a + 32)))) hwpml(a, b)
      else if (b - a > REC_VALUE_MAX) known = false
    }
    return { changed, known }
  }
  const start = ["<HWPML", "<HMLDIFF"].map((t) => buf.indexOf(Buffer.from(t, "utf16le"))).filter((i) => i >= 0)
  if (start.length === 0) return { changed, known: false }
  hwpml(Math.min(...start), buf.length)
  return { changed, known: true }
}
