import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

// #319: 쪽을 여러 번 넘는 어울림(SQUARE) 칸 안 나눔 표 뒤 문단이 표 둘째 쪽 맨 위에 겹쳐 그려지던 것.
// 제보 파일과 같은 꼴: A4 폭·높이 17000 용지, 빈 앵커 문단의 7행 표(행 2202, 바깥 아래 여백 1920), 조판 캐시 없음
const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const face = `<hh:font id="0" face="굴림체" type="TTF"/>`
const edge = (side: string) => `<hh:${side}Border type="SOLID" width="0.12 mm" color="#000000"/>`
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL">${face}</hh:fontface><hh:fontface lang="LATIN">${face}</hh:fontface></hh:fontfaces>` +
  `<hh:borderFills><hh:borderFill id="1">${["left", "right", "top", "bottom"].map(edge).join("")}</hh:borderFill></hh:borderFills>` +
  `<hh:charProperties><hh:charPr id="0" height="1200"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/><hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="BREAK_WORD"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr>` +
  `<hh:paraPr id="1"><hh:align horizontal="CENTER"/><hh:lineSpacing type="PERCENT" value="130"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
const ML = 5669, BODY_W = 59528 - 5669 - 4252

/** 너비 width 인 2열 7행 어울림 표를 빈 앵커 문단에 둔 문서. 표 뒤에 글 한 문단. anchorBreak 면 앵커 문단이 쪽 나누기(표가 둘째 쪽 맨 위부터) */
async function render(width: number, anchorBreak = false): Promise<Map<number, string>> {
  const w0 = Math.floor(width / 2), w1 = width - w0
  const cell = (r: number, c: number) => `<hp:tc borderFillIDRef="1"><hp:subList vertAlign="CENTER"><hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>R${r}C${c}</hp:t></hp:run></hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${c ? w1 : w0}" height="2202"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
  const rows = [...Array(7).keys()].map(r => `<hp:tr>${cell(r, 0)}${cell(r, 1)}</hp:tr>`).join("")
  const tbl = `<hp:tbl id="1001" textWrap="SQUARE" textFlow="BOTH_SIDES" pageBreak="CELL" repeatHeader="0" rowCnt="7" colCnt="2" cellSpacing="0"><hp:sz width="${width}" height="15414"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="1920"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>${rows}</hp:tbl>`
  const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="17000"><hp:margin header="0" footer="0" gutter="0" left="${ML}" right="4252" top="5669" bottom="4252"/></hp:pagePr></hp:secPr>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>Example table</hp:t></hp:run></hp:p>` +
    `<hp:p paraPrIDRef="0"${anchorBreak ? ' pageBreak="1"' : ""}><hp:run charPrIDRef="0">${tbl}</hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>Following paragraph</hp:t></hp:run></hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }), { reflow: true })).pageSvgs
}

interface Txt { page: number; x: number; y: number; w: number; t: string }
function texts(pages: Map<number, string>): Txt[] {
  const out: Txt[] = []
  // 줄 폭(textLength)이 없는 글(한 글자 줄)은 반각 6pt 씩으로 잰다. textLength 는 끝 글자 뒤 자간까지 든 값이라 그 몫을 뺀다
  for (const [page, svg] of pages) for (const m of svg.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)"([^>]*)>([^<]*)<\/text>/g)) {
    const w = m[3].match(/textLength="([\d.]+)"/), ls = m[3].match(/letter-spacing="([\d.]+)"/)
    out.push({ page, x: +m[1], y: +m[2], w: w ? +w[1] - (ls ? +ls[1] : 0) : m[4].length * 6, t: m[4] })
  }
  return out
}
/** 쪽마다 표 영역(그 쪽에 그은 표 선의 상자) */
function tableBoxes(pages: Map<number, string>): Map<number, { x0: number; x1: number; y0: number; y1: number }> {
  const out = new Map<number, { x0: number; x1: number; y0: number; y1: number }>()
  for (const [page, svg] of pages) {
    const ls = [...svg.matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"/g)].map(m => m.slice(1, 5).map(Number))
    if (!ls.length) continue
    out.set(page, { x0: Math.min(...ls.flatMap(l => [l[0], l[2]])), x1: Math.max(...ls.flatMap(l => [l[0], l[2]])), y0: Math.min(...ls.flatMap(l => [l[1], l[3]])), y1: Math.max(...ls.flatMap(l => [l[1], l[3]])) })
  }
  return out
}
/** 표 뒤 문단 조각: 표 칸 글(R·C)과 첫 문단을 뺀 글 */
const follower = (ts: Txt[]) => ts.filter(t => !/^R\dC\d$/.test(t.t) && t.t !== "Example table")
/** 뒤 문단 조각이 그 쪽 표 상자와 겹치지 않는다. 조각 상자는 기준선 위 글자 크기 12pt */
function assertNoOverlap(pages: Map<number, string>): void {
  const boxes = tableBoxes(pages)
  for (const f of follower(texts(pages))) {
    const b = boxes.get(f.page)
    if (!b) continue
    const hit = f.x < b.x1 - 0.5 && f.x + f.w > b.x0 + 0.5 && f.y > b.y0 + 0.5 && f.y - 12 < b.y1 - 0.5
    assert.ok(!hit, `${f.page}쪽 "${f.t}"(${f.x}, ${f.y})가 표(${b.x0}~${b.x1}, ${b.y0}~${b.y1})와 겹친다`)
  }
}
function assertAllCells(pages: Map<number, string>): void {
  const cells = texts(pages).filter(t => /^R\dC\d$/.test(t.t)).map(t => t.t).sort()
  assert.deepEqual(cells, [...Array(7).keys()].flatMap(r => [`R${r}C0`, `R${r}C1`]).sort())
}

describe("#319 쪽을 여러 번 넘는 어울림 표 뒤 문단", () => {
  it("옆 틈(1801)이 1440 이상이면 뒤 문단은 표 옆 틈에 흐르고 표와 겹치지 않는다", async () => {
    const pages = await render(47806)
    assertAllCells(pages)
    assertNoOverlap(pages)
    // 표는 넷째 쪽에서 끝난다(첫 쪽 머리 행, 둘째·셋째·넷째 쪽 두 행씩)
    assert.equal(pages.size, 4)
    const fs = follower(texts(pages))
    assert.equal(fs.map(f => f.t).join("").replace(/\s/g, ""), "Followingparagraph")
    // 표가 이어지는 쪽에서는 표 오른쪽 틈 안(본문 오른쪽 끝까지)
    const right = (ML + 47806) / 100
    for (const f of fs) assert.ok(f.x >= right - 0.5 && f.x + f.w <= (ML + BODY_W) / 100 + 0.5, `"${f.t}" x=${f.x}`)
    assert.equal(fs[0].page, 1)
  })

  it("옆 틈(1200)이 1440 보다 좁으면 뒤 문단은 표가 끝난 뒤(넷째 쪽 표 아래에 안 들어 다섯째 쪽 맨 위)", async () => {
    const pages = await render(BODY_W - 1200)
    assertAllCells(pages)
    assertNoOverlap(pages)
    assert.equal(pages.size, 5)
    const fs = follower(texts(pages))
    assert.deepEqual(fs.map(f => [f.page, f.t]), [[5, "Following paragraph"]])
    assert.equal(fs[0].x, ML / 100)
  })

  it("쪽 나누기 앵커 문단(표가 둘째 쪽 맨 위부터 다섯째 쪽까지)도 뒤 문단은 가운데 쪽까지 표 옆 틈에 흐른다", async () => {
    const pages = await render(47806, true)
    assertAllCells(pages)
    assertNoOverlap(pages)
    // 둘째 쪽 세 행, 셋째·넷째 쪽 두 행씩: 둘째 쪽부터 다섯째 쪽
    assert.equal(pages.size, 5)
    const fs = follower(texts(pages))
    assert.equal(fs.map(f => f.t).join("").replace(/\s/g, ""), "Followingparagraph")
    for (const f of fs) assert.ok(f.x >= (ML + 47806) / 100 - 0.5, `${f.page}쪽 "${f.t}" x=${f.x}`)
    assert.equal(fs[0].page, 2)
  })

  it("좁은 표(폭 20000)는 뒤 문단이 표 옆 넓은 자리에 한 줄로 흐른다", async () => {
    const pages = await render(20000)
    assertAllCells(pages)
    assertNoOverlap(pages)
    assert.equal(pages.size, 4)
    const fs = follower(texts(pages))
    assert.deepEqual(fs.map(f => [f.page, f.t]), [[1, "Following paragraph"]])
    assert.ok(fs[0].x >= (ML + 20000) / 100 - 0.5)
  })
})
