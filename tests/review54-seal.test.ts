/**
 * 54차 리뷰: 도장(seal)·메모(memo). 한컴 기호 "(인)" 앵커, 가로 용지·줄 넘김 문단의 도장 자리, 도장 크기 상한, 메모의 HWP 변환 경고
 */
import { describe, it, after } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { placeSealHwpx } from "../src/form/seal.js"
import { addMemoHwpx } from "../src/form/memo.js"
import { registerFormTools } from "../src/mcp/tools-form.js"
import { brokenSecondSectionDoc } from "./review52-h2x.js"
import { assertOnAnchor, stamp } from "./seal-drawn.js"

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64")
const dir = mkdtempSync(join(tmpdir(), "kordoc-r54-seal-"))
after(() => rmSync(dir, { recursive: true, force: true }))

/** 생성 문서 구역 XML 을 고친 HWPX */
async function editSection(hwpx: ArrayBuffer, edit: (xml: string) => string): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(hwpx)
  const xml = await zip.file("Contents/section0.xml")!.async("string")
  const next = edit(xml)
  assert.notEqual(next, xml, "전제: 구역 XML 을 고쳤다")
  zip.file("Contents/section0.xml", next)
  return zip.generateAsync({ type: "arraybuffer" })
}
const section = async (hwpx: ArrayBuffer): Promise<string> => (await JSZip.loadAsync(hwpx)).file("Contents/section0.xml")!.async("string")
const seal = async (doc: ArrayBuffer, extra: Partial<Parameters<typeof placeSealHwpx>[1][number]> = {}) =>
  (await placeSealHwpx(doc, [{ anchor: "(인)", image: PNG, mode: "overlap", ...extra }])).placed[0]

describe("54차 도장: 한컴 기호 (인) 앵커", () => {
  it("별지서식의 PUA 기호(U+F012B)로 적힌 (인)도 기본 앵커로 찾고, 등장 순번은 파싱 출력·메모와 같다", async () => {
    // 첫 문단은 글자 (인), 둘째 문단은 한컴 기호 하나: 파싱 마크다운에는 둘 다 "(인)"
    const doc = await editSection(await markdownToHwpx("신청인 홍길동 (인)\n\n보증인 김보증 표지"), (x) => x.replace("표지", "\u{F012B}"))
    const parsed = await parse(doc)
    assert.ok(parsed.success && parsed.markdown.split("(인)").length - 1 === 2, "전제: 파싱 글에 (인) 두 번")
    await addMemoHwpx(doc, [{ anchor: "(인)", text: "확인", occurrence: 1 }]) // 대조군: 메모는 둘째 등장을 찾는다
    const r = await placeSealHwpx(doc, [{ anchor: "(인)", image: PNG, occurrence: 1 }])
    const xml = await section(r.buffer)
    assert.ok(xml.indexOf("kordoc seal") > xml.indexOf("\u{F012B}"), "도장은 기호 (인) 문단 run 뒤에 들어간다")
    await assert.rejects(placeSealHwpx(doc, [{ anchor: "(인)", image: PNG, occurrence: 2 }]), /본문 내 2회 등장/)
  })
})

describe("54차 도장: 자리", () => {
  const right = "# 제목\n\n본문\n\n<right>신청인 홍길동 (인)</right>"
  const official = { preset: "official" } as never

  it("가로 용지(landscape NARROWLY)의 오른쪽 정렬 도장은 본문 폭 차이(297-210mm)만큼 오른쪽에 (종전엔 세로 용지와 같은 자리)", async () => {
    const portrait = await seal(await markdownToHwpx(right, { gongmun: official }))
    const landscape = await seal(await markdownToHwpx(right, { gongmun: official, page: { orientation: "landscape" } }))
    assert.ok(Math.abs(landscape.posXMm - portrait.posXMm - 87) < 1, `세로 ${portrait.posXMm}mm · 가로 ${landscape.posXMm}mm`)
  })

  it("저장 폭이 높이보다 큰 NARROWLY 용지도 폭·높이를 바꾼 용지다(rhwp issues/2809 주보 한컴 2020 PDF: 59528 × 42236 이 세로 쪽)", async () => {
    // 가로(NARROWLY) A4 를 폭 84188 · 높이 59528 로 적으면 한컴은 폭 59528 세로 용지로 연다 = 세로 A4 의 도장 자리
    const portrait = await markdownToHwpx(right, { gongmun: official })
    const zip = await JSZip.loadAsync(portrait)
    const name = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    const xml = await zip.file(name)!.async("string")
    const w = /<hp:pagePr\b[^>]*\bwidth="(\d+)"/.exec(xml)![1], h = /<hp:pagePr\b[^>]*\bheight="(\d+)"/.exec(xml)![1]
    zip.file(name, xml.replace(/<hp:pagePr\b[^>]*>/, t => t.replace(/landscape="\w+"/, 'landscape="NARROWLY"').replace(`width="${w}"`, `width="${h}"`).replace(`height="${h}"`, `height="${w}"`)))
    const swapped = await seal(await zip.generateAsync({ type: "arraybuffer" }) as never)
    assert.ok(Math.abs(swapped.posXMm - (await seal(portrait)).posXMm) < 1, `${swapped.posXMm}mm`)
  })

  it("줄이 넘어가는 120자 문단 끝 도장은 용지 안·셋째 줄이고 경고를 단다 (종전 posX 425mm, 경고 없음)", async () => {
    const r = await stamp(await markdownToHwpx("가".repeat(120) + " (인)")), p = r.placed[0]
    assertOnAnchor(r)
    assert.ok(p.posXMm >= 0 && p.posXMm + p.sizeMm <= 175, `posX ${p.posXMm}mm (A4 본문 폭 175mm)`)
    assert.ok(p.warnings?.some((w) => /3번째 줄/.test(w)), JSON.stringify(p.warnings))
    const one = await stamp(await markdownToHwpx("가 (인)"))
    assert.ok(r.seals[0].y - one.seals[0].y > 28, `셋째 줄은 첫 줄보다 아래(pt): ${one.seals[0].y} → ${r.seals[0].y}`)
  })

  it("한글이 남긴 줄 배치 캐시가 있으면 줄 수와 세로 위치는 캐시대로", async () => {
    const doc = await markdownToHwpx(`앞\n\n${"가".repeat(120)} (인)`)
    const seg = (textpos: number, v: number) => `<hp:lineseg textpos="${textpos}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="49604" flags="393216"/>`
    const withSegs = (lines: number[][]) => editSection(doc, (x) => x.replace("(인)</hp:t></hp:run></hp:p>", `(인)</hp:t></hp:run><hp:linesegarray>${lines.map(([at, v]) => seg(at, v)).join("")}</hp:linesegarray></hp:p>`))
    const plain = await stamp(doc)
    const cached = await stamp(await withSegs([[0, 1600], [49, 3600], [98, 5600]]))
    assertOnAnchor(cached)
    assert.ok(Math.abs(cached.seals[0].y - plain.seals[0].y - 8) < 0.1, `셋째 줄이 새로 짜면 4800, 캐시는 5600: ${plain.seals[0].y} → ${cached.seals[0].y}`)
    // 캐시가 한 줄이면 줄 나눔을 흉내 내지 않는다: 줄 폭에 눌러 그린 첫 줄의 문구 위
    const single = await stamp(await withSegs([[0, 1600]]))
    assertOnAnchor(single)
    assert.ok(Math.abs(plain.seals[0].y - single.seals[0].y - 32) < 0.1, `첫 줄: ${single.seals[0].y}`)
    assert.equal(single.placed[0].warnings, undefined)
  })

  it("도장 크기 300mm·dx·dy 1000mm 를 넘거나 숫자가 아니면 거절한다 (종전 1e12mm 가 hp:sz width=\"283464566929134\")", async () => {
    const doc = await markdownToHwpx("신청인 (인)")
    await assert.rejects(placeSealHwpx(doc, [{ anchor: "(인)", image: PNG, sizeMm: 1e12 }]), /300mm 이하/)
    await assert.rejects(placeSealHwpx(doc, [{ anchor: "(인)", image: PNG, dxMm: Number.NaN }]), /dxMm/)
    await assert.rejects(placeSealHwpx(doc, [{ anchor: "(인)", image: PNG, dyMm: 2000 }]), /dyMm/)
    const ok = await placeSealHwpx(doc, [{ anchor: "(인)", image: PNG, sizeMm: 30, dxMm: -5, dyMm: 5 }])
    assert.equal(ok.placed[0].sizeMm, 30)
  })
})

describe("54차 메모: HWP 변환 경고", () => {
  const src = join(dir, "확인서.hwp")
  writeFileSync(src, brokenSecondSectionDoc("신청인 (인)"))
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))

  it("CLI memo 는 구역을 잃은 변환을 경고로 알린다 (종전엔 경고 없이 메모 단 HWPX)", () => {
    const r = spawnSync(process.execPath, ["--import", "tsx", cli, "memo", src, "--anchor", "신청인", "--text", "확인", "-o", join(dir, "메모.hwpx")], { encoding: "utf8", timeout: 60_000 })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /⚠️ 섹션 2 파싱 실패/)
  })

  it("MCP add_memo 결과 글에 변환 경고가 든다", async () => {
    const previousRoot = process.env.KORDOC_ROOT
    process.env.KORDOC_ROOT = dir
    try {
      let memo: any
      registerFormTools({ tool(name: string, ...args: any[]) { if (name === "add_memo") memo = args.at(-1) } } as any)
      const r = await memo({ file_path: src, anchor: "신청인", text: "확인", output_path: join(dir, "mcp-메모.hwpx") })
      assert.ok(!r.isError, r.content[0].text)
      assert.match(r.content[0].text, /⚠️ 섹션 2 파싱 실패/)
    } finally {
      if (previousRoot === undefined) delete process.env.KORDOC_ROOT
      else process.env.KORDOC_ROOT = previousRoot
    }
  })
})
