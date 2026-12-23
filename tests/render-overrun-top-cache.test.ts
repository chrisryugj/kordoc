import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"

describe("render: 쪽으로 되돌아가지 않는 최상위 줄 캐시", () => {
  it("본문 높이를 크게 넘는 자리까지 이어진 캐시는 버리고 다시 조판해 쪽을 나눈다", async () => {
    const md = Array.from({ length: 80 }, (_, i) => `문단 ${i + 1}`).join("\n\n")
    const zip = await JSZip.loadAsync(await markdownToHwpx(md))
    const name = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(name)!.async("string")
    // 한컴이 아닌 도구가 쓴 캐시 — 문단마다 1600 씩 늘기만 하고 쪽마다 0 으로 되돌아가지 않는다
    let i = 0
    sec = sec.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/<\/hp:run><\/hp:p>/g, () =>
      `</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${1600 * i++}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="40000" flags="393216"/></hp:linesegarray></hp:p>`)
    zip.file(name, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    assert.ok(r.pageSvgs.size >= 2, `쪽 ${r.pageSvgs.size}`)
    for (const svg of r.pageSvgs.values()) for (const m of svg.matchAll(/<text x="[-\d.]+" y="([-\d.]+)"/g)) assert.ok(Number(m[1]) < 842, `쪽 밖 글 y ${m[1]}`)
  })
})

describe("render: 본문 아래 끝을 넘어 누적 저장된 줄", () => {
  it("한 쪽 몫 안에서 넘친 누적 줄은 저장 간격 그대로 다음 쪽 맨 위부터 잇는다", async () => {
    // rhwp issue3798 page_end_trailing_spill 한컴 2020 PDF: 본문 70018 아래 71400 ~ 83400 에 저장된 줄이 저장 간격 2400 그대로 2쪽 맨 위부터
    // 여기서는 본문 65762, 줄 간격 2000(저장) — 문단 34(66000) 부터 2쪽. 다시 짜면 간격 1600 으로 한 쪽에 다 든다
    // 저장 줄 폭은 지금 본문 폭 49604(옛 본문 폭으로 저장된 줄은 다시 짠다: staleWidthStart)
    const md = Array.from({ length: 40 }, (_, i) => `문단 ${i + 1}`).join("\n\n")
    const zip = await JSZip.loadAsync(await markdownToHwpx(md))
    const name = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(name)!.async("string")
    let i = 0
    sec = sec.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/<\/hp:run><\/hp:p>/g, () =>
      `</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${2000 * i++}" vertsize="1000" textheight="1000" baseline="850" spacing="1000" horzpos="0" horzsize="49604" flags="393216"/></hp:linesegarray></hp:p>`)
    zip.file(name, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    assert.equal(r.pageSvgs.size, 2)
    const yOf = (page: number, t: string) => Number(new RegExp(`<text x="[-\\d.]+" y="([-\\d.]+)"[^>]*>${t}<`).exec(r.pageSvgs.get(page) ?? "")?.[1])
    assert.ok(yOf(1, "문단 33") > 700, String(yOf(1, "문단 33")))
    // 2쪽 첫 줄은 본문 위(위 여백 8504 + 머리말 2835 = 113.4pt) 기준선, 다음 줄은 20pt 아래
    assert.ok(Math.abs(yOf(2, "문단 34") - (113.39 + 8.5)) < 1, String(yOf(2, "문단 34")))
    assert.ok(Math.abs(yOf(2, "문단 35") - yOf(2, "문단 34") - 20) < 0.1)
  })

  it("다음 문단 첫 줄이 같은 자리를 되풀이하면(한컴 쪽 나눔 표지) 그 앞 줄은 넘기지 않는다", async () => {
    // rhwp issue5870 empty_host_float_flow_advance(한컴 저장본, rhwp 시험 63쪽): 본문 70014 아래 70840 의 "⑤ …" 줄 뒤 "제9조 …" 첫 줄도 70840,
    // 다음 줄 3220. 쪽 나눔은 "⑤" 뒤다. "⑤" 를 넘기면 그 줄 혼자 한 쪽이 되어 64쪽이었다
    const zip = await JSZip.loadAsync(await markdownToHwpx("앞 문단\n\n끝 줄\n\n다음 문단"))
    const name = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(name)!.async("string")
    const segs = [[0], [66000], [66000, 3000]]
    let i = 0
    sec = sec.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/<\/hp:run><\/hp:p>/g, () =>
      `</hp:run><hp:linesegarray>${segs[i++].map(v => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="40000" flags="393216"/>`).join("")}</hp:linesegarray></hp:p>`)
    zip.file(name, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    assert.deepEqual([...r.pageSvgs.entries()].map(([pg, s]) => [pg, ["앞 문단", "끝 줄", "다음 문단"].filter(t => s.includes(t))]),
      [[1, ["앞 문단", "끝 줄"]], [2, ["다음 문단"]]])
  })
})

describe("render: 본문 아래 끝을 조금 넘친 구역 끝 줄", () => {
  it("뒤 줄이 없는 글 줄은 바닥이 본문을 넘으면 다음 쪽 맨 위", async () => {
    // rhwp issue9698 top_caption_picture_next_page 한컴 2020 PDF 6쪽: 본문 65767 에 89 넘친 끝 줄이 6쪽 맨 위
    // 여기서는 본문 65762 — 끝 줄 64800 + 1000 = 65800 (38 넘침). 넘치지 않으면 그 쪽에 남는다
    const pages = async (last: number) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("앞 문단\n\n끝 문단"))
      const name = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      let sec = await zip.file(name)!.async("string")
      let i = 0
      sec = sec.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/<\/hp:run><\/hp:p>/g, () =>
        `</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${i++ === 0 ? 0 : last}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="40000" flags="393216"/></hp:linesegarray></hp:p>`)
      zip.file(name, sec)
      const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
      return [...r.pageSvgs.entries()].map(([pg, s]) => [pg, ["앞 문단", "끝 문단"].filter(t => s.includes(t))])
    }
    assert.deepEqual(await pages(64800), [[1, ["앞 문단"]], [2, ["끝 문단"]]])
    assert.deepEqual(await pages(64700), [[1, ["앞 문단", "끝 문단"]]])
  })
})

describe("render: 본문 높이가 0 이하인 쪽", () => {
  it("줄마다 새 쪽 — 줄은 쪽마다 본문 위", async () => {
    // rhwp issue9807 same-page-shapes·paper-shapes 한컴 2024 PDF: 59528 × 9000 용지에 위아래 여백 합 10504, 쪽마다 한 줄씩 49·12쪽
    const zip = await JSZip.loadAsync(await markdownToHwpx("첫째\n\n둘째\n\n셋째"))
    const name = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(name)!.async("string")
    let i = 0
    sec = sec.replace(/<hp:pagePr ([^>]*)height="\d+"/, '<hp:pagePr $1height="9000"').replace(/<hp:margin [^>]*\/>/, '<hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="1000" bottom="1000"/>')
      .replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/<\/hp:run><\/hp:p>/g, () =>
        `</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${1600 * i++}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="40000" flags="393216"/></hp:linesegarray></hp:p>`)
    zip.file(name, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    const at = (t: string) => [...r.pageSvgs].flatMap(([n, svg]) => { const m = new RegExp(`<text x="[-\\d.]+" y="([-\\d.]+)"[^>]*>${t}<`).exec(svg); return m ? [`${n}:${m[1]}`] : [] })
    // 줄마다 쪽 본문 위(위 여백 1000 + 머리말 4252 + 기준선 850)
    assert.deepEqual([...at("첫째"), ...at("둘째"), ...at("셋째")], ["1:61.02", "2:61.02", "3:61.02"])
    assert.equal(r.pageSvgs.size, 3)
  })

  it("용지 높이가 32비트 부호 범위를 넘어 음수로 읽힌 입력은 줄마다 넘기지 않는다", async () => {
    // rhwp issue10093 pagepr_height_beyond_signed: 높이 3000000000 이 음수로 읽혀 본문이 0 아래. 한컴 PDF 근거가 없어 종전(저장 줄 그대로)대로
    // (줄마다 넘기면 9쪽 문서가 333쪽이었다)
    const zip = await JSZip.loadAsync(await markdownToHwpx("첫째\n\n둘째\n\n셋째"))
    const name = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(name)!.async("string")
    let i = 0
    sec = sec.replace(/<hp:pagePr ([^>]*)height="\d+"/, '<hp:pagePr $1height="3000000000"')
      .replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/<\/hp:run><\/hp:p>/g, () =>
        `</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${1600 * i++}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="40000" flags="393216"/></hp:linesegarray></hp:p>`)
    zip.file(name, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    assert.equal(r.pageSvgs.size, 1)
  })
})

describe("render: 본문 아래 끝 너머에 저장된 끝 빈 문단", () => {
  it("첫 빈 줄 감추기를 켠 구역의 글 없는 빈 줄은 다음 쪽으로 넘기지 않는다", async () => {
    // 코리아 보도자료 156782384 한컴 PDF 4쪽: 본문 72850 아래 72986 에 저장된 끝 빈 문단으로 쪽이 늘지 않는다(그 구역은 hideFirstEmptyLine 1)
    const zip = await JSZip.loadAsync(await markdownToHwpx("앞 문단\n\n끝"))
    const name = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(name)!.async("string")
    let i = 0
    sec = sec.replace('hideFirstEmptyLine="0"', 'hideFirstEmptyLine="1"').replace("<hp:t>끝</hp:t>", "").replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/<\/hp:run><\/hp:p>/g, () =>
      i++ === 0 ? `</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="65000" textheight="65000" baseline="55250" spacing="600" horzpos="0" horzsize="40000" flags="393216"/></hp:linesegarray></hp:p>`
        : `</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="66000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="40000" flags="393216"/></hp:linesegarray></hp:p>`)
    zip.file(name, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    // 앞 줄이 본문 바닥 가까이(65000)까지 차 끝 빈 문단이 그 쪽에 안 드는 꼴 — 넘기면 빈 둘째 쪽이 남았다
    assert.equal(r.pageSvgs.size, 1)
  })

  /** 빈 문단 n 개를 pitch 씩 쌓아 저장한(쪽마다 0 으로 되돌아가지 않는) 구역 */
  const blankStack = async (n: number, pitch: number, hide: boolean): Promise<number> => {
    const zip = await JSZip.loadAsync(await markdownToHwpx(Array.from({ length: n }, (_, k) => `문단 ${k + 1}`).join("\n\n")))
    const name = Object.keys(zip.files).find(f => /section0\.xml$/.test(f))!
    let sec = await zip.file(name)!.async("string")
    let i = 0
    sec = sec.replace('hideFirstEmptyLine="0"', `hideFirstEmptyLine="${hide ? 1 : 0}"`).replace(/<hp:t>[^<]*<\/hp:t>/g, "<hp:t></hp:t>")
      .replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/<\/hp:run><\/hp:p>/g, () =>
        `</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${pitch * i++}" vertsize="1000" textheight="1000" baseline="850" spacing="${pitch - 1000}" horzpos="0" horzsize="49604" flags="393216"/></hp:linesegarray></hp:p>`)
    zip.file(name, sec)
    return (await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))).pageSvgs.size
  }

  it("첫 빈 줄 감추기를 끈 구역은 빈 줄도 다음 쪽으로 넘기고 그 쪽을 찍는다", async () => {
    // rhwp issue7486 pr7487 한컴 2020 PDF: 빈 문단만 쌓아 저장한 구역(본문 65762): 줄 간격 100% 91개 2쪽·200% 34개 2쪽·300% 23개 2쪽. 모두 1쪽이었다
    // 여기서는 2000 씩 40개: 34번째(66000)부터 2쪽
    assert.equal(await blankStack(40, 2000, false), 2)
    // 본문 안에 다 드는 빈 문단은 한 쪽
    assert.equal(await blankStack(30, 2000, false), 1)
    // 감추기를 켠 구역은 종전대로 넘기지 않는다
    assert.equal(await blankStack(40, 2000, true), 1)
  })

  it("빈 문단뿐인 구역을 다시 짜 여러 쪽이 되면 그 쪽들을 찍는다", async () => {
    // rhwp issue7486 pr7487 한컴 2020 PDF: 빈 문단 91개를 3000 씩 쌓은 구역(끝 줄 270000, 본문 두 배를 넘어 다시 짠다)이 5쪽. 내용 문단이 없다고
    // 첫 쪽만 남겨 1쪽이었다. 여기서는 91개를 다시 짠 쪽 수(줄 간격은 생성기 바탕글)라 한 쪽에 다 들지 않는 것만 본다
    assert.ok(await blankStack(91, 3000, false) >= 2)
  })
})
