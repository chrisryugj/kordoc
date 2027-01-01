/**
 * 도장이 기준 문구 위에 그려지는가. 좌표 숫자가 아니라 찍은 문서를 미리보기로 그려 도장과 문구 사이 거리를 잰다(seal-drawn.ts).
 * 종전엔 표 칸 도장의 세로를 칸 문단 기준으로 적어, 한글이 표를 담은 본문 줄 기준으로 놓으면서 법정 서식의 도장이 모두 표 맨 위에 찍혔다
 */
import { describe, it, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { placeSealHwpx } from "../src/form/seal.js"
import { assertOnAnchor, drawn, SEAL_PNG, stamp } from "./seal-drawn.js"

const table = (rows: number, at: number, cell = "신청인 (인)"): string =>
  `<table>${Array.from({ length: rows }, (_, i) => `<tr><td>${i + 1}행</td><td>${i === at ? cell : `내용 ${i + 1}`}</td></tr>`).join("")}</table>`
const sectionOf = async (hwpx: ArrayBuffer): Promise<string> => (await JSZip.loadAsync(hwpx)).file("Contents/section0.xml")!.async("string")
const sealTag = (xml: string, tag: string): string => new RegExp(`<hp:${tag}\\b[^>]*>`).exec(xml.slice(xml.lastIndexOf("<hp:pic ", xml.indexOf("kordoc seal"))))![0]

describe("도장은 기준 문구 위에 그려진다", () => {
  for (const [id, anchor] of [["18269889", "(서명 또는 인)"], ["18380135", "(서명 또는 인)"]]) {
    it(`법정 서식 ${id}: 긴 표 아래쪽 칸의 ${anchor}`, async () => {
      const f = readFileSync(new URL(`./fixtures/forms/licbyl-${id}.hwpx`, import.meta.url))
      const r = await stamp(f.buffer.slice(f.byteOffset, f.byteOffset + f.length) as ArrayBuffer, [{}], anchor)
      assertOnAnchor(r)
      assert.equal(r.placed[0].warnings, undefined)
    })
  }

  for (const [name, md] of [
    ["표 첫 행", `앞 문단\n\n${table(8, 0)}`],
    ["표 마지막 행", `앞 문단\n\n${table(8, 7)}`],
    ["두 쪽 표의 첫 쪽", `앞 문단\n\n${table(60, 20)}`],
    ["중첩표 칸", "<table><tr><td>바깥<table><tr><td>서명 (인)</td></tr></table></td></tr></table>"],
    ["세로 병합 표", "<table><tr><td rowspan=\"3\">갑</td><td>성명</td></tr><tr><td>주소</td></tr><tr><td>서명 (인)</td></tr></table>"],
    ["제목(문단 위 간격)", "앞 문단\n\n## 확인자 (인)\n\n뒤 문단"],
    ["오른쪽 정렬", "본문\n\n<right>신청인 홍길동 (인)</right>"],
    ["여러 줄 문단의 끝", `앞 문단\n\n${"가".repeat(120)} (인)`],
    ["여러 줄 문단의 가운데", `앞 문단\n\n${"가".repeat(70)}갑(인)${"나".repeat(90)}`],
  ]) {
    it(name, async () => assertOnAnchor(await stamp(await markdownToHwpx(md)), name))
  }

  it("한 문단에 도장 둘: 앞 도장이 뒤 줄의 글을 밀지 않는다", async () => {
    const md = `${"라".repeat(20)}정(인)${"마".repeat(60)}무(인)${"바".repeat(50)}`
    const r = await stamp(await markdownToHwpx(md), [{}, { occurrence: 1 }])
    assertOnAnchor(r)
    assert.ok(r.seals[1].y > r.seals[0].y + 10, "둘째 도장은 다음 줄")
    const parsed = await parse(r.buffer)
    assert.ok(parsed.success && parsed.markdown.includes(md), "글은 그대로다")
  })

  it("큰 도장·작은 도장도 가운데가 문구에 맞는다", async () => {
    for (const sizeMm of [3, 25]) assertOnAnchor(await stamp(await markdownToHwpx(table(12, 9)), [{ sizeMm }]), `${sizeMm}mm`)
  })

  it("auto 는 칸 오른쪽에 자리가 있으면 문구 오른쪽 2mm 옆, 없으면 문구 위에 놓는다", async () => {
    const wide = await stamp(await markdownToHwpx(table(8, 6)), [{ mode: "auto", sizeMm: 10 }])
    assert.equal(wide.placed[0].mode, "right")
    // (인) 가운데에서 문구 반 폭(10pt 글꼴로 3~3.5mm) + 2mm + 도장 반 폭 5mm
    assert.ok(wide.off[0].x > 9.5 && wide.off[0].x < 11 && Math.abs(wide.off[0].y) < 0.5, `가로 ${wide.off[0].x}mm`)
    const full = await stamp(await markdownToHwpx(table(8, 6, `${"가".repeat(32)} (인)`)), [{ mode: "auto", sizeMm: 30 }])
    assert.equal(full.placed[0].mode, "overlap")
    assertOnAnchor(full)
  })

  it("오른쪽 옆 자리가 용지를 넘으면 용지 안으로 당기고 알린다", async () => {
    const r = await stamp(await markdownToHwpx("본문\n\n<right>신청인 홍길동 (인)</right>"), [{ mode: "right", sizeMm: 30 }])
    assert.ok(Math.abs(r.seals[0].x + 15 / 25.4 * 72 - 595.3) < 0.5, `도장 가운데 ${r.seals[0].x}pt (A4 폭 595.3pt)`)
    assert.match(r.placed[0].warnings!.join(), /용지 오른쪽 끝을 넘어/)
  })

  it("dx·dy 는 잰 자리에서 그만큼 옮긴다", async () => {
    const r = await stamp(await markdownToHwpx(table(8, 5)), [{ dxMm: -12, dyMm: 9 }])
    assertOnAnchor({ off: r.off.map(o => ({ ...o, x: o.x + 12, y: o.y - 9 })) })
  })
})

describe("쪽을 넘는 표의 뒤쪽 칸 도장", () => {
  it("칸 안에 둬야 그 쪽에 그려진다: 문구 쪽에 놓고 경고한다", async () => {
    const r = await stamp(await markdownToHwpx(`앞 문단\n\n${table(60, 55)}`))
    const [o] = r.off
    assert.equal(r.seals[0].page, 2)
    assert.equal(o.page, 0, "문구와 같은 쪽")
    assert.ok(Math.abs(o.x) < 1 && o.y >= 0 && o.y < 3, `가로 ${o.x.toFixed(2)}mm 세로 ${o.y.toFixed(2)}mm`)
    assert.match(sealTag(await sectionOf(r.buffer), "pos"), /flowWithText="1"/)
    assert.match(r.placed[0].warnings!.join(), /여러 쪽에 걸쳐/)
  })
})

describe("조판하지 못한 문서의 도장", () => {
  // 시계가 부를 때마다 1분씩 가면 조판은 첫 문단에서 시간 상한(15초)에 닿는다
  const timedOut = async (t: TestContext, md: string): Promise<Awaited<ReturnType<typeof placeSealHwpx>>> => {
    const doc = await markdownToHwpx(md)
    let now = 0
    const clock = t.mock.method(performance, "now", () => (now += 60_000))
    const r = await placeSealHwpx(doc, [{ anchor: "(인)", image: SEAL_PNG, mode: "overlap" }])
    clock.mock.restore()
    return r
  }
  it("어림한 자리에 놓고 알린다: 표 칸은 칸 안에 두어 표 맨 위로 가지 않는다", async (t) => {
    for (const [name, md, flow] of [["본문", "앞 문단\n\n신청인 홍길동 (인)", 0], ["표 칸", `앞 문단\n\n${table(8, 7)}`, 1]] as const) {
      const r = await timedOut(t, md)
      assert.match(r.placed[0].warnings!.join(), /조판해 보지 못해/, name)
      assert.match(sealTag(await sectionOf(r.buffer), "pos"), new RegExp(`flowWithText="${flow}"`), name)
      const { seals: [s], texts: [a] } = await drawn(r.buffer, "(인)")
      assert.ok(s.page === a.page && Math.abs(s.x - a.x) < 9 && Math.abs(s.y - a.y) < 9, `${name}: 도장 ${s.x}, ${s.y} 문구 ${a.x}, ${a.y} (pt)`)
    }
  })
})

describe("도장을 적는 꼴", () => {
  it("음수 오프셋은 부호 없는 32비트로 적는다(한글은 -500 을 0 으로 읽는다)", async () => {
    const r = await placeSealHwpx(await markdownToHwpx("신청인 홍길동 (인)"), [{ anchor: "(인)", image: SEAL_PNG, mode: "overlap", dxMm: -200 }])
    const pos = sealTag(await sectionOf(r.buffer), "pos")
    assert.ok(r.placed[0].posXMm < 0 && r.placed[0].posYMm < 0, "전제: 둘 다 음수")
    for (const [name, mm] of [["horzOffset", r.placed[0].posXMm], ["vertOffset", r.placed[0].posYMm]] as const) {
      const v = Number(new RegExp(`${name}="(\\d+)"`).exec(pos)?.[1])
      assert.ok(Math.abs((v | 0) - mm / 25.4 * 7200) < 3, `${name} ${v}`)
    }
  })

  it("앵커 뒤에 글이 이어지면 앵커 바로 뒤에 넣고 글은 그대로 둔다", async () => {
    const r = await placeSealHwpx(await markdownToHwpx("신청인 (인) 귀하"), [{ anchor: "(인)", image: SEAL_PNG }])
    const xml = await sectionOf(r.buffer)
    assert.match(xml, /신청인 \(인\)<\/hp:t><hp:pic /)
    assert.match(xml, /<\/hp:pic><hp:t> 귀하<\/hp:t>/)
    const parsed = await parse(r.buffer)
    assert.ok(parsed.success && parsed.markdown.includes("신청인 (인) 귀하"))
  })

  it("형광펜 표지가 든 글은 나누지 않고 run 뒤에 넣는다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("신청인 (인) 귀하"))
    const xml = await zip.file("Contents/section0.xml")!.async("string")
    zip.file("Contents/section0.xml", xml.replace("신청인 (인) 귀하", '신청인 <hp:markpenBegin color="#FFFF00"/>(인)<hp:markpenEnd/> 귀하'))
    const out = await sectionOf((await placeSealHwpx(await zip.generateAsync({ type: "arraybuffer" }), [{ anchor: "(인)", image: SEAL_PNG }])).buffer)
    assert.match(out, /<hp:markpenBegin color="#FFFF00"\/>\(인\)<hp:markpenEnd\/> 귀하<\/hp:t><\/hp:run><hp:run [^>]*><hp:pic /)
  })

  it("저장된 줄 배치가 있으면 도장 뒤 줄의 글자 위치를 그림만큼 민다", async () => {
    // 글 130자를 49·49·32자로 저장한 둘째 문단. 첫 줄 (인) 뒤에 그림(글자 위치 8칸)이 들어가면 뒤 두 줄이 8칸 뒤에서 시작한다
    const md = `앞 문단\n\n${"가".repeat(20)}(인)${"나".repeat(107)}`, zip = await JSZip.loadAsync(await markdownToHwpx(md))
    const xml = await zip.file("Contents/section0.xml")!.async("string")
    const seg = (textpos: number, v: number): string => `<hp:lineseg textpos="${textpos}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="49604" flags="393216"/>`
    const saved = xml.replace(/(나<\/hp:t><\/hp:run>)(<\/hp:p>)/, `$1<hp:linesegarray>${seg(0, 1600)}${seg(49, 3200)}${seg(98, 4800)}</hp:linesegarray>$2`)
    assert.notEqual(saved, xml, "전제: 줄 배치를 넣었다")
    zip.file("Contents/section0.xml", saved)
    const r = await stamp(await zip.generateAsync({ type: "arraybuffer" }))
    assert.deepEqual([...(await sectionOf(r.buffer)).matchAll(/<hp:lineseg textpos="(\d+)"/g)].map(m => Number(m[1])), [0, 57, 106])
    assertOnAnchor(r)
  })
})
