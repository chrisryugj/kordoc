/**
 * 63차: layoutDocument 메모리. 그림 많은 96MB HWP 의 layoutDocument 가 최고 RSS 748MB·끝난 뒤 721MB 였다.
 * (1) HWP 변환본 파트를 ZIP 객체에 넣고 다시 읽어 구역 글·그림을 한 벌씩 더 쥐었다 → 파트를 그대로 읽는다
 * (2) 변환이 쓰지 않을 BinData 까지 모두 풀고, 레이아웃이 그림을 다 풀어 쥐었다 → 그림은 압축된 채로 두고 쪽을 꺼낼 때 푼다
 * (3) 꺼낸 쪽의 그림 data URI(base64)를 다음 쪽을 꺼낼 때까지 쥐었다 → pageSvg 가 끝나면 놓는다
 * 메모리는 자식 프로세스에서 잰다(시험 문서는 압축하면 작은 0 바이트 BMP)
 */
import { after, test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomFillSync } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { hwpxToHwp, layoutDocument, markdownToHwpx } from "../src/index.js"

/** 24비트 BMP(바이트는 0): w × h 화소 */
function bmp(w: number, h: number): Uint8Array {
  const row = Math.ceil((w * 3) / 4) * 4, size = 54 + row * h
  const b = Buffer.alloc(size)
  b.write("BM", 0, "latin1")
  b.writeUInt32LE(size, 2)
  b.writeUInt32LE(54, 10)
  b.writeUInt32LE(40, 14)
  b.writeInt32LE(w, 18)
  b.writeInt32LE(h, 22)
  b.writeUInt16LE(1, 26)
  b.writeUInt16LE(24, 28)
  b.writeUInt32LE(row * h, 34)
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
}

const MB = 1024 * 1024

if (process.env.REVIEW63_LAYOUT_CHILD) {
  void (async () => {
    const file = process.env.REVIEW63_LAYOUT_CHILD!
    const gc = globalThis.gc!
    const settle = async () => { for (let i = 0; i < 3; i++) { gc(); await new Promise(r => setTimeout(r, 20)) } }
    const input = readFileSync(file)
    await settle()
    const rss0 = process.memoryUsage().rss
    const doc = await layoutDocument(input)
    // 프로세스 최고 RSS(킬로바이트) − 시작 RSS: 레이아웃이 한때 더 쥔 양
    const peak = process.resourceUsage().maxRSS * 1024 - rss0
    await settle()
    const ext0 = process.memoryUsage().external
    let svg: string | undefined = doc.pageSvg(1)
    const svgChars = svg?.length ?? 0, image = !!svg?.includes('href="data:image/')
    svg = undefined
    await settle()
    const kept = process.memoryUsage().external - ext0
    process.stdout.write(JSON.stringify({ peak, kept, svgChars, image, warnings: doc.scene.warnings }) + "\n")
    process.exit(0)
  })()
} else {
  const run = (file: string) => {
    const r = spawnSync(process.execPath, ["--expose-gc", "--import", "tsx", fileURLToPath(import.meta.url)], {
      env: { ...process.env, REVIEW63_LAYOUT_CHILD: file }, encoding: "utf8", timeout: 120_000,
    })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout.trim().split("\n").pop()!) as { peak: number; kept: number; svgChars: number; image: boolean; warnings: string[] }
  }
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r63-layout-"))
  after(() => rmSync(dir, { recursive: true, force: true }))

  test("HWP: 레이아웃은 60MB 그림을 풀지 않는다(쪽을 꺼내면 그 그림이 있다)", { timeout: 180_000 }, async () => {
    // 60MB BMP(0 바이트): HWP 안에서는 압축돼 작다
    const hwpx = new Uint8Array(await markdownToHwpx("![큰 그림](big.bmp)\n\n본문\n", { images: { "big.bmp": bmp(5000, 4194) } }))
    const hwp = await hwpxToHwp(hwpx, { warnings: [] })
    const file = join(dir, "big.hwp")
    writeFileSync(file, hwp)
    assert.ok(hwp.length < 4 * MB, `HWP ${hwp.length}`)
    const r = run(file)
    assert.deepEqual(r.warnings.filter(w => /이미지|그림/.test(w)), [])
    assert.ok(r.image, "쪽 SVG 에 그림이 있다")
    // 고치기 전: 변환이 푼 60MB + ZIP 객체에서 다시 읽은 60MB(+ 해제 조각)로 레이아웃 중 RSS 가 240MB 넘게 늘었다
    assert.ok(r.peak < 150 * MB, `레이아웃 중 늘어난 RSS ${Math.round(r.peak / MB)}MB`)
  })

  test("pageSvg 가 끝나면 그 쪽 그림의 data URI 를 쥐고 있지 않는다", { timeout: 120_000 }, async () => {
    // PNG 로 줄지 않는(화소가 난수) 6MB BMP 를 쓰는 쪽: data URI 는 base64 로 8MB
    const noise = bmp(2000, 1000)
    randomFillSync(noise, 54)
    const hwpx = new Uint8Array(await markdownToHwpx("![그림](a.bmp)\n\n본문\n", { images: { "a.bmp": noise } }))
    const file = join(dir, "a.hwpx")
    writeFileSync(file, hwpx)
    const r = run(file)
    assert.ok(r.svgChars > 8_000_000, `쪽 SVG ${r.svgChars}자`)
    // 고치기 전: 마지막으로 꺼낸 쪽 그림의 base64(8MB)를 다음 쪽을 꺼낼 때까지 들고 있었다
    assert.ok(r.kept < 2 * MB, `pageSvg 뒤 남은 외부 메모리 ${Math.round(r.kept / MB)}MB`)
  })

  test("HWP 변환본 렌더: 쪽 SVG 가 같고, 레이아웃 뒤 그림만 남는다", { timeout: 120_000 }, async () => {
    const hwpx = new Uint8Array(await markdownToHwpx("![그림](a.bmp)\n\n본문\n", { images: { "a.bmp": bmp(200, 100) } }))
    const hwp = await hwpxToHwp(hwpx, { warnings: [] })
    const doc = await layoutDocument(hwp)
    assert.equal(doc.scene.format, "hwp")
    const svg = doc.pageSvg(1)!
    assert.ok(svg.includes("data:image/bmp;base64,Qk"), svg.slice(0, 200))
    assert.equal(doc.pageSvg(1), svg, "쪽을 다시 꺼내도 같은 SVG")
  })
}
