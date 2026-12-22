/**
 * 48차 리뷰 재현: HWP5 문단 글 유실·제곱 시간.
 * - 구역 100개 넘는 문서의 뒤 구역이 경고 없이 빠졌다
 * - 한 문단 하이퍼링크 4만 개 11초, 변경 추적 지움 구간 1만 6천 개 × 글 40만 자 8초(제곱 시간)
 * - 덧말(tdut)의 본말이 컨트롤 데이터에만 있어 빠졌다("앞 뒤")
 * - 9단 중첩표 가장 안쪽 글이 경고 없이 빠졌다
 * - 강제 줄 나눔(0x000a) 바로 뒤 개체 컨트롤(0x000b)이면 줄 나눔을 버렸다("극대이고,$x=b$")
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import type { HwpRecord } from "../src/hwp5/record.js"
import { paraHeader, paraText, charShape, rec, ctrlHeader, tableRec, listHeader, ctrlIdBytes, type TextPart } from "./fixtures/hwp5-records.js"
import { packHwp5 } from "./review48-hwp5.js"
import { budget } from "./time-budget.js"

function timed<T>(f: () => T): [T, number] { const t0 = Date.now(); const r = f(); return [r, Date.now() - t0] }
const para = (parts: TextPart[], ...ctrls: HwpRecord[]): HwpRecord[] => [paraHeader(0), paraText(1, parts), charShape(1, [[0, 0]]), ...ctrls]

describe("HWP5 구역 수 상한", () => {
  const secs = Array.from({ length: 101 }, (_, i) => para([`구역${i + 1}글`]))
  it("구역 101개 문서: 앞 100개를 읽고 PARTIAL_PARSE 경고", () => {
    const r = parseHwp5Document(packHwp5(secs, { compressed: true }))
    assert.ok(r.markdown.includes("구역100글"))
    assert.ok((r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && w.message.includes("100개")), JSON.stringify(r.warnings))
  })
  it("DocInfo 문서 속성의 구역 개수를 경고에 쓴다", () => {
    const props = Buffer.alloc(26)
    props.writeUInt16LE(101, 0)
    const r = parseHwp5Document(packHwp5(secs, { compressed: true, docInfo: [rec(0x10, 0, props)] }))
    assert.ok((r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && w.message.includes("101개")), JSON.stringify(r.warnings))
  })
  it("구역 100개 문서는 경고 없음", () => {
    const r = parseHwp5Document(packHwp5(secs.slice(0, 100), { compressed: true }))
    assert.equal(r.warnings, undefined)
  })
})

function hlkCtrl(url: string): HwpRecord {
  const cmd = Buffer.from(url + ";", "utf16le")
  const b = Buffer.alloc(11 + cmd.length)
  ctrlIdBytes("%hlk").copy(b, 0)
  b.writeUInt16LE(cmd.length / 2, 9)
  cmd.copy(b, 11)
  return rec(0x47, 1, b)
}

describe("HWP5 문단 단위 제곱 시간", () => {
  it("한 문단 하이퍼링크 4만 개: 2초 안, 링크는 모두 [글](주소)", () => {
    const parts: TextPart[] = [], ctrls: HwpRecord[] = []
    const N = 40_000
    for (let i = 0; i < N; i++) { parts.push({ ctrl: "%hlk", ch: 3 }, `링크${i}`, { ctrl: "%hlk", ch: 4 }, " "); ctrls.push(hlkCtrl(`https://a.kr/${i}`)) }
    const buf = packHwp5([para(parts, ...ctrls)], { compressed: true })
    const [r, ms] = timed(() => parseHwp5Document(buf))
    assert.ok(ms < budget(2000), `${ms}ms`)
    assert.ok(r.markdown.includes("[링크0](https://a.kr/0)") && r.markdown.includes(`[링크${N - 1}](https://a.kr/${N - 1})`))
  })

  it("겹친 필드: 뒤에서 시작한 필드가 이기고 앞 필드는 그대로 (종전 규칙)", () => {
    // 바깥 링크 [앞 [안] 뒤] 안에 안쪽 링크: 안쪽만 링크
    const parts: TextPart[] = [{ ctrl: "%hlk", ch: 3 }, "앞 ", { ctrl: "%hlk", ch: 3 }, "안", { ctrl: "%hlk", ch: 4 }, " 뒤", { ctrl: "%hlk", ch: 4 }]
    const r = parseHwp5Document(packHwp5([para(parts, hlkCtrl("https://out.kr"), hlkCtrl("https://in.kr"))], { compressed: true }))
    assert.equal(r.markdown.trim(), "앞 [안](https://in.kr) 뒤")
  })

  /** 변경 추적 문서 한 문단: 글 + 영역 태그(지운 구간 [시작, 끝)) */
  function tracked(text: string, ranges: Array<[number, number]>): Buffer {
    const rt = Buffer.alloc(ranges.length * 12)
    ranges.forEach(([from, to], k) => { rt.writeUInt32LE(from, k * 12); rt.writeUInt32LE(to, k * 12 + 4); rt.writeUInt32LE((0x11 << 24) >>> 0, k * 12 + 8) })
    return packHwp5([para([text], rec(0x46, 1, rt))], { compressed: true, flags: 1 << 14 })
  }

  it("변경 추적 지움 구간 1만 6천 개 × 글 40만 자: 2초 안", () => {
    const nr = 16_000, nc = 400_000
    const ranges: Array<[number, number]> = Array.from({ length: nr }, (_, k) => [nc + 10 + k * 2, nc + 11 + k * 2])
    const [, ms] = timed(() => parseHwp5Document(tracked("가".repeat(nc), ranges)))
    assert.ok(ms < budget(2000), `${ms}ms`)
  })

  it("순서가 뒤섞이고 겹친 지움 구간도 그 글자만 뺀다", () => {
    const r = parseHwp5Document(tracked("가나다라마바사", [[5, 6], [1, 3], [2, 4]]))
    assert.equal(r.markdown.trim(), "가마사")
  })
})

describe("HWP5 덧말", () => {
  const str = (s: string) => { const b = Buffer.alloc(2 + s.length * 2); b.writeUInt16LE(s.length); b.write(s, 2, "utf16le"); return b }
  it("덧말 컨트롤의 본말을 그 자리에 내고 빈칸 뒤 덧말을 낸다 (HWPX 와 같게)", () => {
    const tdut = rec(0x47, 1, Buffer.concat([ctrlIdBytes("tdut"), str("본말글"), str("덧말글"), Buffer.alloc(20)]))
    const md = parseHwp5Document(packHwp5([para(["앞 ", { ctrl: "tdut", ch: 0x17 }, " 뒤"], tdut)], { compressed: true })).markdown
    assert.equal(md.trim(), "앞 본말글 덧말글 뒤")
  })
  it("본말의 $ 는 수식이 아니라 글자", () => {
    const tdut = rec(0x47, 1, Buffer.concat([ctrlIdBytes("tdut"), str("$5"), str("달러"), Buffer.alloc(20)]))
    const md = parseHwp5Document(packHwp5([para(["값 ", { ctrl: "tdut", ch: 0x17 }], tdut)], { compressed: true })).markdown
    assert.equal(md.trim(), "값 \\$5 달러")
  })
})

describe("HWP5 중첩 표 깊이", () => {
  /** level L 문단 하나에 1×1 표, 칸 문단 글 + (n>1 이면) 그 칸 둘째 문단에 다음 단 표 */
  function nested(L: number, n: number, k = 1): HwpRecord[] {
    const out: HwpRecord[] = [paraHeader(L), paraText(L + 1, [{ ctrl: "tbl " }]), charShape(L + 1, [[0, 0]]),
      ctrlHeader(L + 1, "tbl ", { tac: true, w: 5000, h: 1000 }), tableRec(L + 2, 1, 1),
      listHeader(L + 2, { col: 0, row: 0, w: 5000, h: 1000 }), paraHeader(L + 2), paraText(L + 3, [`단${k}글`]), charShape(L + 3, [[0, 0]])]
    if (n > 1) out.push(...nested(L + 2, n - 1, k + 1))
    return out
  }
  it("9단·12단 중첩표 가장 안쪽 글도 남는다", () => {
    for (const depth of [9, 12]) {
      const md = parseHwp5Document(packHwp5([nested(0, depth)], { compressed: true })).markdown
      for (let k = 1; k <= depth; k++) assert.ok(md.includes(`단${k}글`), `${depth}단: 단${k}글 없음`)
    }
  })
})

describe("HWP5 강제 줄 나눔 뒤 개체", () => {
  it("강제 줄 나눔(0x000a) 바로 뒤 수식 컨트롤이어도 줄 나눔을 낸다", () => {
    const script = Buffer.from("x=b", "utf16le")
    const eq = Buffer.alloc(6 + script.length)
    eq.writeUInt16LE(script.length / 2, 4)
    script.copy(eq, 6)
    const recs = para(["극대이고,", "\n", { ctrl: "eqed" }, "에서 극소"], ctrlHeader(1, "eqed", { tac: true }), rec(0x58, 2, eq))
    const md = parseHwp5Document(packHwp5([recs], { compressed: true })).markdown
    assert.match(md, /극대이고,\s*\n\s*\$x=b\$에서 극소/)
  })

  const pair = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus", "rhwp", "3-11월_실전_통합_2022.hwp")
  it("코퍼스 rhwp/3-11월_실전_통합_2022: 한글 HWPX 짝처럼 \"극대이고,\" 뒤 줄바꿈", { skip: !existsSync(pair) }, () => {
    const md = parseHwp5Document(readFileSync(pair)).markdown
    assert.match(md, /\$x=1\$에서 극대이고, *\n\$x=b\$에서 극소이다/)
  })
})
