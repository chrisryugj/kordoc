/**
 * 렌더의 그림 상한. 종전엔 조판 전에 문서가 참조하는 그림을 모두 풀어 들고 한 장 40MB·합계 128MB·256장을 넘으면 뒤 그림을 회색 상자로 뺐다:
 * 압축 안 된 BMP 가 많은 실제 문서(rhwp issue8842 HWP 20MB 의 168쪽부터 스캔 60여 장, 보도자료 156775765 의 69MB 사진)에서 그림이 빠졌고,
 * 쪽을 하나만 골라 그려도 문서 전체 그림으로 상한을 쟀다. 이제 그림은 압축된 채로 두고 쪽 SVG 를 조립할 때 그 쪽이 쓰는 그림만 푼다.
 * 상한은 한 번에 내보내는 양과 푸는 양에 걸고, 작은 파일이 큰 그림을 수백 장 가졌거나 크기를 속였어도 메모리·시간이 묶인다
 */
import { after, describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createRequire, syncBuiltinESMExports } from "node:module"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateRawSync } from "node:zlib"
import JSZip from "jszip"
import { assertSvgFilesSize, layoutDocument, renderDocument, renderDocumentToScene } from "../src/render/index.js"
import { renderHwpxToSvg } from "../src/render/svg-render.js"
import { hwpToHwpxParts } from "../src/hwp5/to-hwpx/index.js"
import { zipHwpxParts } from "../src/hwp5/to-hwpx/zip-out.js"
import { packedZipEntry } from "../src/hwpx/parser-shared.js"
import { HEAD, bigPng, fakePng, pagePara, pic, section } from "./review50-render.js"
import { docInfo, pack, para, rec, u16, u32, wstr, type Piece } from "./review65-hwp5.js"
import { budget } from "./time-budget.js"

const MB = 1024 * 1024

if (process.env.RENDER_IMAGE_BUDGET_CHILD) {
  void (async () => {
    const [mode, file] = process.env.RENDER_IMAGE_BUDGET_CHILD!.split("|")
    const input = readFileSync(file)
    const rss0 = process.memoryUsage().rss, t0 = performance.now()
    let images = 0, boxes = 0
    const count = (svg: string) => { images += svg.split('href="data:image/').length - 1; boxes += svg.split('fill="#eee"').length - 1 }
    const done = (warnings: string[], after?: () => void) => {
      const ms = Math.round(performance.now() - t0), grownMB = Math.round((process.resourceUsage().maxRSS * 1024 - rss0) / MB)
      after?.()
      writeSync(1, JSON.stringify({ ms, grownMB, images, boxes, warnings }) + "\n")
    }
    if (mode === "svg") {
      const { scene, assets } = await renderDocument(input, { format: "svg" })
      // 첫 쪽과 끝 쪽만 센다: 세려고 쪽 글을 펴는 메모리는 재지 않는다
      done(scene.warnings, () => { count(String(assets[0].data)); count(String(assets.at(-1)!.data)) })
    } else if (mode === "files") {
      // 쪽 파일을 쓰는 것처럼 모든 쪽의 글을 차례로 편다
      const { scene, assets } = await renderDocument(input, { format: "svg" })
      for (const a of assets) count(String(a.data))
      done(scene.warnings)
    } else if (mode === "png") {
      done((await renderDocument(input, { format: "png" })).scene.warnings)
    } else {
      const doc = await layoutDocument(input)
      for (const p of doc.scene.pages) count(doc.pageSvg(p.page)!)
      done(doc.scene.warnings)
    }
    // process.exit 를 쓰지 않는다: 메모리를 많이 쓴 직후에는 V8 작업 스레드와 서로 기다리다 드물게 끝나지 않는다(nodejs/node#54918, 윈도 CI 에서 두 번)
    process.kill(process.pid, "SIGKILL")
  })()
} else {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-render-image-budget-"))
  after(() => rmSync(dir, { recursive: true, force: true }))
  let files = 0
  const child = (mode: "svg" | "files" | "page" | "png", doc: Uint8Array): { ms: number; grownMB: number; images: number; boxes: number; warnings: string[] } => {
    const file = join(dir, `d${++files}`)
    writeFileSync(file, doc)
    // 리눅스의 maxRSS 는 fork 한 부모의 RSS 를 exec 뒤에도 이어받아, 시험 프로세스가 크면 그 크기가 자식의 최대치로 나온다. 셸이 다시 띄운 프로세스는 셸 크기에서 시작한다
    const args = [process.execPath, "--max-old-space-size=2048", "--import", "tsx", fileURLToPath(import.meta.url)]
    const [cmd, ...rest] = process.platform === "win32" ? args : ["/bin/sh", "-c", '"$@"; exit $?', "sh", ...args]
    const r = spawnSync(cmd, rest, { env: { ...process.env, RENDER_IMAGE_BUDGET_CHILD: `${mode}|${file}` }, encoding: "utf8", timeout: 240_000, maxBuffer: 64 * MB })
    // 자식은 결과를 쓰고 스스로 죽는다. 종료 코드 대신 결과 줄이 있는지 본다
    const line = r.stdout.trim().split("\n").pop()!
    assert.ok(line.startsWith("{"), `${r.status} ${r.signal} ${r.stderr.slice(0, 2000)}`)
    return JSON.parse(line)
  }

  /** 24비트 BMP(w × h, 화소 0). mark 는 그림마다 다른 첫 화소 */
  const bmp = (w: number, h: number, mark = 1): Uint8Array => {
    const row = Math.ceil((w * 3) / 4) * 4, b = Buffer.alloc(54 + row * h)
    b.write("BM", 0, "latin1"); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14)
    b.writeInt32LE(w, 18); b.writeInt32LE(h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28)
    b.writeUInt32LE(mark, 54)
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
  }
  /** 쪽마다 그림 목록을 놓은 HWPX(JSZip 보다 빠른 node zlib 묶기). alias 는 이미 있는 그림 파일을 가리키는 매니페스트 id 들 */
  const hwpx = (pages: string[][], images: Record<string, Uint8Array>, alias: Array<[id: string, file: string]> = []): Promise<Uint8Array> => {
    const inner = (refs: string[]) => refs.map(r => pic(r)).join("")
    const items = [...Object.keys(images).map(n => [n.replace(/\.\w+$/, ""), n]), ...alias]
    return zipHwpxParts(new Map<string, { data: Uint8Array | string; store?: boolean }>([
      ["mimetype", { data: "application/hwp+zip", store: true }], ["Contents/header.xml", { data: HEAD }],
      ["Contents/content.hpf", { data: `<opf:package><opf:manifest>${items.map(([id, n]) => `<opf:item id="${id}" href="BinData/${n}"/>`).join("")}</opf:manifest></opf:package>` }],
      ["Contents/section0.xml", { data: section(inner(pages[0]), pages.slice(1).map(p => pagePara(inner(p))).join("")) }],
      ...Object.entries(images).map(([n, data]) => [`BinData/${n}`, { data }] as const),
    ]))
  }
  /** ZIP 지역 헤더(+22)와 중앙 디렉터리(+24)에 적힌 풀린 크기 from 을 to 로 고친다 */
  const declare = (doc: Buffer, from: number, to: number): Buffer => {
    for (const [sig, at] of [[0x04034b50, 22], [0x02014b50, 24]] as const) for (let i = 0; i + 46 < doc.length; i++) if (doc.readUInt32LE(i) === sig && doc.readUInt32LE(i + at) === from) doc.writeUInt32LE(to, i + at)
    return doc
  }
  /** 그림 바이트(이미 raw deflate 로 누른 것) n 장을 문단마다 하나씩 놓은 HWP. stores 는 저장소 수(그림 항목 여럿이 저장소 하나를 가리킬 수 있다) */
  const hwp = (packed: Buffer, n: number, ext = "bmp", stores = n): Buffer => {
    const picture = (binId: number): Piece => ({
      ch: 11, id: "gso ", data: Buffer.concat([u32(1), Buffer.alloc(38)]),
      kids: lv => {
        const p = Buffer.alloc(82)
        p.writeUInt16LE(binId, 71)
        return Buffer.concat([rec(0x4c, lv, Buffer.concat([Buffer.from("cip$cip$", "latin1"), Buffer.alloc(188)])), rec(0x55, lv + 1, p)])
      },
    })
    const ids = Array.from({ length: n }, (_, i) => i + 1)
    const name = (id: number) => `BIN${id.toString(16).toUpperCase().padStart(4, "0")}.${ext}`
    return pack([Buffer.concat(ids.map(id => para([picture(id)])))], {
      compressed: true,
      info: docInfo({ extra: ids.map(id => rec(0x12, 1, Buffer.concat([u16(1, (id - 1) % stores + 1, ext.length), wstr(ext)]))) }),
      extra: Object.fromEntries(ids.slice(0, stores).map(id => [`/BinData/${name(id)}`, packed])),
    })
  }
  /** WMF: 표준 머리와 레코드(함수 번호, 인자 바이트) */
  const wmf = (records: Array<[fn: number, args: Buffer]>): Uint8Array => {
    const head = Buffer.alloc(18)
    head.writeUInt16LE(1, 0); head.writeUInt16LE(9, 2); head.writeUInt16LE(0x300, 4)
    return Buffer.concat([head, ...records.map(([fn, args]) => Buffer.concat([u32(3 + args.length / 2), u16(fn), args])), u32(3), u16(0)])
  }
  const imageWarnings = (w: string[]) => w.filter(x => /이미지|그림/.test(x))
  const box = /<rect [^>]*fill="#eee"/
  /** fn 동안 raw deflate 로 푼 바이트 */
  const inflated = async (fn: () => Promise<unknown>): Promise<number> => {
    const zlib = createRequire(import.meta.url)("node:zlib"), orig = zlib.inflateRawSync
    let n = 0
    zlib.inflateRawSync = (...a: unknown[]) => { const r = orig(...a); n += (r.buffer instanceof ArrayBuffer ? r : r.buffer).length; return r }
    syncBuiltinESMExports()
    try { await fn() } finally { zlib.inflateRawSync = orig; syncBuiltinESMExports() }
    return n
  }
  /** fn 동안 만든 base64 글의 글자 수: 가장 긴 것과 합 */
  const base64Text = async (fn: () => Promise<unknown>): Promise<{ longest: number; total: number }> => {
    const orig = Buffer.prototype.toString, n = { longest: 0, total: 0 }
    Buffer.prototype.toString = function (this: Buffer, ...a: Parameters<typeof orig>) {
      const s = orig.apply(this, a)
      if (a[0] === "base64") { n.longest = Math.max(n.longest, s.length); n.total += s.length }
      return s
    }
    try { await fn() } finally { Buffer.prototype.toString = orig }
    return n
  }

  describe("빠지던 그림이 나온다", () => {
    const names = Array.from({ length: 9 }, (_, i) => `img${i + 1}`)
    let doc: Uint8Array
    it("풀면 합 200MB 인 BMP 아홉 장: 모든 쪽에 그림이 있고 PNG 로 줄여 싣는다", async () => {
      doc = await hwpx(names.map(n => [n]), Object.fromEntries(names.map((n, i) => [`${n}.bmp`, bmp(2700, 2700, i + 1)])))
      const { scene, pageSvgs } = await renderDocumentToScene(doc)
      assert.equal(pageSvgs.size, 9)
      assert.deepEqual(imageWarnings(scene.warnings), [])
      const uris = [...pageSvgs.values()].map(s => /href="(data:image\/png;base64,[^"]+)"/.exec(s)?.[1])
      assert.equal(new Set(uris).size, 9, "쪽마다 제 그림")
      assert.ok(uris.every(u => u && u.length < MB), `가장 긴 data URI ${Math.max(...uris.map(u => u?.length ?? Infinity))}자`)
      assert.ok([...pageSvgs.values()].every(s => !box.test(s)))
    })

    it("쪽을 하나만 고르면 그 쪽이 쓰는 그림만 푼다", async () => {
      const n = await inflated(async () => assert.match((await renderDocumentToScene(doc, { pages: "7" })).pageSvgs.get(7)!, /data:image\/png;base64,/))
      assert.ok(n < 30 * MB, `푼 바이트 ${Math.round(n / MB)}MB(그림 한 장 21MB)`)
      const scene = await inflated(() => layoutDocument(doc))
      assert.ok(scene < 8 * MB, `조판만 할 때 푼 바이트 ${Math.round(scene / MB)}MB`)
    })

    it("60MB BMP 한 장: HWPX·HWP 모두 그린다. maxImageBytes 로 준 한 장 상한은 그대로 지킨다", async () => {
      const big = bmp(5000, 4194), x = await hwpx([["img1"]], { "img1.bmp": big })
      for (const d of [x, hwp(deflateRawSync(big), 1)]) {
        const { scene, pageSvgs } = await renderDocumentToScene(d)
        assert.deepEqual(imageWarnings(scene.warnings), [])
        assert.match(pageSvgs.get(1)!, /data:image\/png;base64,/)
        const capped = await renderDocumentToScene(d, { maxImageBytes: 40 * MB })
        assert.ok(capped.scene.warnings.some(w => /^이미지 BinData\/ima?ge?1\.bmp 60\.0MB/.test(w)), JSON.stringify(capped.scene.warnings))
        assert.match(capped.pageSvgs.get(1)!, box)
        assert.doesNotMatch(capped.pageSvgs.get(1)!, /data:image/)
      }
    })

    it("그림 300장: 256장 뒤 그림도 나온다", async () => {
      const refs = Array.from({ length: 300 }, (_, i) => `img${i + 1}_`)
      const zip = await hwpx([refs], Object.fromEntries(refs.map((n, i) => [`${n}.png`, Uint8Array.of(0x89, 0x50, 0x4e, 0x47, i & 255, i >> 8)])))
      const { scene, pageSvgs } = await renderDocumentToScene(zip)
      const all = [...pageSvgs.values()].join("")
      assert.equal(new Set([...all.matchAll(/href="(data:[^"]+)"/g)].map(m => m[1])).size, 300, JSON.stringify(imageWarnings(scene.warnings)))
    })
  })

  describe("그림이 쪽마다 되풀이되는 문서의 쪽 SVG", () => {
    it("모든 쪽의 글을 차례로 펴도 메모리가 쪽 수만큼 늘지 않는다", async () => {
      const r = child("files", await hwpx(Array.from({ length: 500 }, () => ["img1"]), { "img1.png": fakePng(3 * MB) }))
      assert.deepEqual([r.images, r.boxes, r.warnings], [500, 0, []])
      assert.ok(r.grownMB < 900, `RSS ${r.grownMB}MB 늘어남(쪽 글의 합 2,000MB)`)
    })

    it("자산은 종전처럼 베끼고 JSON 으로 내고 data 를 바꿔 쓸 수 있다", async () => {
      const { assets: [a, b] } = await renderDocument(await hwpx([["img1"], ["img1"]], { "img1.png": fakePng(100) }), { format: "svg" })
      const { pageSvgs } = await renderDocumentToScene(await hwpx([["img1"], ["img1"]], { "img1.png": fakePng(100) }))
      assert.deepEqual([a.data, b.data], [pageSvgs.get(1), pageSvgs.get(2)])
      assert.equal({ ...a }.data, a.data)
      assert.equal(JSON.parse(JSON.stringify(a)).data, a.data)
      assert.deepEqual(Object.keys(a), ["format", "page", "data", "width", "height", "mimeType"])
      a.data = "<svg/>"
      assert.deepEqual([a.data, { ...a }.data], ["<svg/>", "<svg/>"])
      assert.match(String(b.data), /data-page="2"/)
    })

    it("파일로 쓸 글의 합이 4GB 를 넘으면 쓰기 전에 거절한다", () => {
      const data = "x".repeat(500_000_000), pages = (n: number) => Array.from({ length: n }, (_, i) => ({ format: "svg" as const, page: i + 1, data }))
      assert.doesNotThrow(() => assertSvgFilesSize(pages(8)))
      assert.throws(() => assertSvgFilesSize(pages(9)), /쪽 SVG 9장의 합이 4\.5GB/)
    })
  })

  describe("내보내는 양의 상한", () => {
    // PNG 로 줄일 수 없는 그림(머리만 PNG)
    const names = ["img1", "img2", "img3", "img4"]
    it("합계를 넘는 그림은 자리만 그리고 경고하며, 그 쪽만 고르면 나온다", async () => {
      const doc = await hwpx(names.map(n => [n]), Object.fromEntries(names.map((n, i) => { const b = fakePng(60 * MB); b[20] = i; return [`${n}.png`, b] })))
      const { scene, pageSvgs } = await renderDocumentToScene(doc)
      assert.deepEqual([1, 2, 3, 4].map(n => /data:image\/png/.test(pageSvgs.get(n)!)), [true, true, false, false])
      assert.match(pageSvgs.get(3)!, box)
      assert.equal(imageWarnings(scene.warnings).length, 1, JSON.stringify(scene.warnings))
      assert.match(imageWarnings(scene.warnings)[0], /누적 .*한도 초과.*쪽을 나눠/)
      assert.equal(scene.stats.images, 2, "뺀 그림은 그림 수에 넣지 않는다")
      const one = await renderDocumentToScene(doc, { pages: [4] })
      assert.match(one.pageSvgs.get(4)!, /data:image\/png/)
      assert.deepEqual(imageWarnings(one.scene.warnings), [])
      // 한 장에 쌓는 SVG 도 같은 상한
      const stack = await renderHwpxToSvg(doc, { reflow: true })
      assert.equal(stack.svg.split("data:image/png").length - 1, 2)
      assert.equal(imageWarnings(stack.warnings).length, 1)
      assert.equal(stack.stats.images, 2)
    })

    it("한 쪽에서만 빠진 그림은 그 쪽에 놓인 수만큼 그림 수에서 뺀다. 한 쪽만 조립했으면 쪽을 나눠 그리라고 하지 않는다", async () => {
      const refs = names.slice(0, 3), images = Object.fromEntries(refs.map((n, i) => { const b = fakePng((i < 2 ? 60 : 20) * MB); b[20] = i; return [`${n}.png`, b] }))
      const doc = await layoutDocument(await hwpx([refs, [refs[2]]], images)), { stats, warnings } = doc.scene
      const seen = (page: number): number => doc.pageSvg(page)!.split("data:image/png").length - 1
      assert.equal(stats.images, 4)
      assert.deepEqual([seen(1), seen(2), seen(1)], [2, 1, 2])
      assert.equal(stats.images, 3)
      assert.equal(imageWarnings(warnings).length, 1, JSON.stringify(warnings))
      assert.match(imageWarnings(warnings)[0], /누적 .*한도 초과(?!.*쪽을 나눠)/)
    })

    it("혼자서도 싣지 못하는 그림(PNG 150MB)은 한 장 상한으로 알린다: 쪽을 나눠 그려도 나오지 않는다", async () => {
      const small = fakePng(1000)
      for (const doc of [declare(Buffer.from(await hwpx([["img1"]], { "img1.png": small })), small.length, 150 * MB), hwp(deflateRawSync(fakePng(150 * MB)), 1, "png")]) {
        const { scene, pageSvgs } = await renderDocumentToScene(doc)
        assert.match(pageSvgs.get(1)!, box)
        assert.equal(imageWarnings(scene.warnings).length, 1, JSON.stringify(scene.warnings))
        assert.match(imageWarnings(scene.warnings)[0], /^이미지 BinData\/ima?ge?1\.png.*: 한 장 128MB 한도 초과로 생략$/)
      }
    })

    it("쪽마다 번갈아 쓰는 그림은 한 번만 싣는다(150쪽 × 6MB 두 장)", { timeout: 240_000 }, async () => {
      const images = Object.fromEntries(["a_", "b_"].map((n, i) => { const b = fakePng(6 * MB); b[20] = i; return [`${n}.png`, b] }))
      const r = child("svg", await hwpx(Array.from({ length: 150 }, (_, i) => [i % 2 ? "a_" : "b_"]), images))
      assert.equal(r.images, 2)
      // 종전: 쪽마다 base64 를 다시 만들어 150 × 8M 자(1.2GB)
      assert.ok(r.grownMB < 300, `늘어난 RSS ${r.grownMB}MB`)
    })
  })

  describe("PNG 로 그릴 때", () => {
    it("쪽을 한 장씩 조립해 그린다: 합 150MB 그림 다섯 쪽이 누적 상한에 걸리지 않고, 다섯 쪽 글을 함께 들지 않는다", { timeout: 240_000 }, async () => {
      const refs = ["a_", "b_", "c_", "d_", "e_"]
      const r = child("png", await hwpx(refs.map(n => [n]), Object.fromEntries(refs.map((n, i) => { const b = fakePng(30 * MB); b[40] = i; return [`${n}.png`, b] }))))
      assert.deepEqual(imageWarnings(r.warnings), [])
      // 종전 1,400MB(끝 그림은 빠지고도). 지금은 한 쪽에 360MB 이고, macOS 는 돌려받은 큰 조각을 쪽마다 85MB 남짓 더 쥐고 있어 다섯 쪽에 750MB 다
      assert.ok(r.grownMB < 1000, `늘어난 RSS ${r.grownMB}MB`)
    })

    it("1,200만 화소 사진 열두 장을 놓은 쪽: 사진을 모두 원래 화소대로 풀어 들지 않는다", { timeout: 240_000 }, async () => {
      const { default: sharp } = await import("sharp")
      const refs = Array.from({ length: 12 }, (_, i) => `x${i}_`)
      const photos = await Promise.all(refs.map(async (n, i) => [`${n}.jpg`, new Uint8Array(await sharp({ create: { width: 4000, height: 3000, channels: 3, background: { r: 20 * i, g: 90, b: 200 } } }).jpeg().toBuffer())] as const))
      const r = child("png", await hwpx([refs], Object.fromEntries(photos)))
      assert.deepEqual(imageWarnings(r.warnings), [])
      // 원래 화소대로면 RGBA 만 576MB
      assert.ok(r.grownMB < 330, `늘어난 RSS ${r.grownMB}MB`)
    })

    it("MCP 기본 호출로 짧은 HWPX 를 한 장에 쌓아 그릴 때 그림을 통째로 글(base64)로 만들지 않는다", async () => {
      const { call, withRoot } = await import("./review46-mcp.js")
      const refs = ["a_", "b_", "c_", "d_"]
      const doc = await hwpx(refs.map(n => [n]), Object.fromEntries(refs.map((n, i) => { const b = fakePng(6 * MB); b[40] = i; return [`${n}.png`, b] })))
      await withRoot(async root => {
        const file = join(root, "짧은문서.hwpx")
        writeFileSync(file, doc)
        // 그림 글은 V8 문자열·쪽 SVG·래스터 입력에 거듭 실린다: 합 120MB 그림에서 최대 RSS 1,840MB(지금 1,310MB, 나머지는 librsvg 몫)
        const { longest } = await base64Text(async () => {
          const r = await call("render_document", { file_path: file })
          assert.equal(r.content.filter(c => c.type === "image").length, 1, r.text)
          assert.doesNotMatch(r.text, /⚠️/)
        })
        assert.ok(longest > 0 && longest < 1.5 * MB, `가장 긴 base64 글 ${longest}자(그림 한 장 6MB)`)
      })
    })

    it("MCP 기본 호출로 긴 HWPX 를 그리면 앞 8쪽이 쓰는 그림만 푼다(쓰지 않을 세로 스택을 조립하지 않는다)", async () => {
      const { call, withRoot } = await import("./review46-mcp.js")
      const refs = Array.from({ length: 24 }, (_, i) => `x${i}_`)
      const doc = await hwpx(refs.map(r => [r]), Object.fromEntries(refs.map((r, i) => [`${r}.bmp`, bmp(1200, 900, i + 1)])))
      await withRoot(async root => {
        const file = join(root, "긴문서.hwpx")
        writeFileSync(file, doc)
        const n = await inflated(async () => {
          const r = await call("render_document", { file_path: file, max_width_px: 400 })
          assert.equal(r.content.filter(c => c.type === "image").length, 8, r.text)
          assert.match(r.text, /쪽마다 한 장씩/)
        })
        // 3.1MB 그림 여덟 장 25MB 와, 조판 두 번에 24장의 머리만 푼 조각(0 만 든 그림이라 장마다 0.5MB) 22MB. 스택까지 조립하면 121MB
        assert.ok(n < 60 * MB, `푼 바이트 ${Math.round(n / MB)}MB`)
      })
    })
  })

  describe("화소만 큰 그림 폭탄(PNG 로 그릴 때)", () => {
    /** 1비트 3,600만 화소 PNG(4KB) n 장을 한 쪽에. 크기가 조금씩 달라 같은 그림이 아니다. cropped 면 1/100 만 잘라 놓는다 */
    const bomb = (n: number, cropped = false): Promise<Uint8Array> => {
      const refs = Array.from({ length: n }, (_, i) => `x${i}_`)
      const one = (r: string) => cropped ? pic(r, 2000, 2000).replace("<hc:img", '<hp:imgClip left="0" right="7500" top="0" bottom="7500"/><hp:imgDim dimwidth="75000" dimheight="75000"/><hc:img') : pic(r, 2000, 2000)
      return zipHwpxParts(new Map<string, { data: Uint8Array | string; store?: boolean }>([
        ["mimetype", { data: "application/hwp+zip", store: true }], ["Contents/header.xml", { data: HEAD }],
        ["Contents/content.hpf", { data: `<opf:package><opf:manifest>${refs.map(r => `<opf:item id="${r}" href="BinData/${r}.png"/>`).join("")}</opf:manifest></opf:package>` }],
        ["Contents/section0.xml", { data: section(refs.map(one).join("")) }],
        ...refs.map((r, i) => [`BinData/${r}.png`, { data: bigPng(6000 - i, 6000) }] as const),
      ]))
    }
    it("한 쪽에 300장(100KB 문서, 화소 108억): 푸는 화소와 드는 화소를 묶고, 뺀 그림을 경고한다", { timeout: 240_000 }, async () => {
      const r = child("png", await bomb(300))
      assert.equal(r.warnings.filter(w => /화소 합/.test(w)).length, 1, JSON.stringify(r.warnings))
      // 종전: 그림을 모두 원래 화소대로 풀어 장마다 144MB(8장에 1,330MB)
      assert.ok(r.grownMB < 600, `늘어난 RSS ${r.grownMB}MB`)
      assert.ok(r.ms < budget(30_000), `${r.ms}ms`)
    })
    it("잘라 놓은 그림 40장: 보이는 부분이 작아도 줄인 뒤 화소 합을 묶는다", { timeout: 240_000 }, async () => {
      const r = child("png", await bomb(40, true))
      assert.deepEqual(imageWarnings(r.warnings), [])
      assert.ok(r.grownMB < 600, `늘어난 RSS ${r.grownMB}MB`)
    })
  })

  describe("압축 폭탄", () => {
    it("HWP 12MB 에 40MB BMP 300장(풀면 12GB): 시간과 메모리가 묶인다", { timeout: 240_000 }, () => {
      const doc = hwp(deflateRawSync(bmp(4096, 3413)), 300)
      assert.ok(doc.length < 16 * MB, `${doc.length}`)
      const r = child("svg", doc)
      assert.ok(r.ms < budget(20_000), `${r.ms}ms`)
      assert.ok(r.grownMB < 450, `늘어난 RSS ${r.grownMB}MB`)
      // 실은 파일은 작은 PNG 뿐이다: 누적이 아니라 푸는 양에 걸렸다고 적는다
      assert.equal(imageWarnings(r.warnings).length, 1, JSON.stringify(r.warnings))
      assert.match(imageWarnings(r.warnings)[0], /푸는 양 1024MB 한도 초과/)
    })

    it("그림 항목 300개가 BMP 하나를 가리키면 머리를 한 번 풀고, 그림도 한 번만 풀어 싣는다", async () => {
      const ids = Array.from({ length: 300 }, (_, i) => `x${i}_`), image = bmp(2048, 1024)
      const docs = { HWPX: await hwpx([ids], { "img1.bmp": image }, ids.map(id => [id, "img1.bmp"])), HWP: hwp(deflateRawSync(image), 300, "bmp", 1) }
      for (const [name, doc] of Object.entries(docs)) {
        let pages: string[] = []
        const n = await inflated(async () => { pages = [...(await renderDocumentToScene(doc)).pageSvgs.values()] })
        // 그림 6MB 와 머리 조각 0.5MB. 항목마다 머리를 풀면 160MB 다: 항목 10만 개를 적은 478KB HWPX 의 조판이 20.8초였다
        assert.ok(n < 12 * MB, `${name} 푼 바이트 ${Math.round(n / MB)}MB`)
        assert.equal(pages.reduce((k, s) => k + s.split("<use ").length - 1, 0), 300, name)
        assert.ok(pages.every(s => s.split("<symbol ").length === 2), `${name}: 쪽마다 심볼 하나`)
      }
    })

    it("암호를 푼 그림은 그 바이트를 함께 쓴다(그림마다 사본을 들지 않는다)", async () => {
      const zip = new JSZip(), plain = Buffer.from(bmp(64, 64))
      zip.file("BinData/img1.bmp", plain) // decryptHwpxInPlace 가 푼 바이트를 되돌려 넣는 꼴
      const got = (await packedZipEntry(zip.file("BinData/img1.bmp")!)).read(Infinity) as Uint8Array
      assert.deepEqual([got.length, got.buffer === plain.buffer], [plain.length, true])
    })

    it("머리에 200MB 라고 적은 작은 BMP(HWP): 그 크기로 잡은 버퍼를 쥐고 있지 않는다", () => {
      const lie = Buffer.from(bmp(16, 16))
      lie.writeUInt32LE(200 * MB, 2)
      const parts = [...hwpToHwpxParts(hwp(deflateRawSync(lie), 1), undefined, false, true).parts]
      const got = parts.find(([n]) => n.endsWith(".bmp"))![1].image!.read(1024 * MB) as Uint8Array
      assert.equal(got.length, lie.length)
      assert.ok(got.buffer.byteLength < MB, `쥔 버퍼 ${Math.round(got.buffer.byteLength / MB)}MB`)
    })

    it("SVG 로 바꾸지 못하는 큰 WMF 가 쪽마다 나와도 문서의 WMF 상한을 한 번만 쓴다: 뒤 WMF 가 나온다", async () => {
      // 창 크기가 없어 그리지 못하는 5MB WMF(글 0자의 바탕 상자 4만 개)와 정상 WMF
      const plate: [number, Buffer] = [0x0a32, u16(100, 100, 0, 2, 1000, 1000, 2000, 2000)]
      const bad = wmf([...Array.from({ length: 40_000 }, () => plate), [0x0626, Buffer.alloc(4_600_000)]])
      const good = wmf([[0x020c, u16(1000, 1000)], [0x041b, u16(900, 900, 100, 100)]])
      const doc = await layoutDocument(await hwpx([...Array.from({ length: 20 }, () => ["bad"]), ["good"]], { "bad.wmf": bad, "good.wmf": good }))
      const pages = doc.scene.pages.map(p => doc.pageSvg(p.page)!)
      assert.match(pages.at(-1)!, /data:image\/svg\+xml/)
      assert.deepEqual(imageWarnings(doc.scene.warnings), [])
    })

    it("같은 40MB 그림을 200쪽에서 400번 참조: 그림은 한 번 풀고 한 번 싣는다", { timeout: 240_000 }, async () => {
      const r = child("svg", await hwpx(Array.from({ length: 200 }, () => ["img1", "img1"]), { "img1.png": fakePng(40 * MB) }))
      assert.equal(r.images, 2)
      assert.ok(r.grownMB < 300, `늘어난 RSS ${r.grownMB}MB`)
      assert.ok(r.ms < budget(10_000), `${r.ms}ms`)
    })

    it("크기를 속인 ZIP 항목(300KB 로 적고 풀면 40MB) 60개: 적은 크기에서 끊고, 본문과 멀쩡한 그림은 그린다", { timeout: 240_000 }, async () => {
      const refs = Array.from({ length: 60 }, (_, i) => `x${i}_`), big = bmp(4096, 3413)
      const doc = await hwpx([...refs.map(r => [r]), ["ok"]], { ...Object.fromEntries(refs.map(r => [`${r}.bmp`, big])), "ok.png": Uint8Array.of(0x89, 0x50, 0x4e, 0x47) })
      const r = child("page", declare(Buffer.from(doc), big.length, 300_000))
      assert.equal(r.images, 1)
      assert.equal(r.boxes, 60)
      assert.ok(r.grownMB < 200, `늘어난 RSS ${r.grownMB}MB`)
      assert.ok(r.ms < budget(10_000), `${r.ms}ms`)
    })
  })

  it("깨진 그림 하나: 문서는 그리고 그 그림만 자리로 남긴다", async () => {
    const doc = Buffer.from(await hwpx([["img1", "ok"]], { "img1.png": fakePng(50_000), "ok.png": Uint8Array.of(0x89, 0x50, 0x4e, 0x47) }))
    const at = doc.indexOf("BinData/img1.png") + "BinData/img1.png".length
    doc.fill(0xff, at + 20, at + 40)
    const { scene, pageSvgs } = await renderDocumentToScene(doc)
    assert.equal(pageSvgs.get(1)!.split("data:image/png").length - 1, 1)
    assert.match(pageSvgs.get(1)!, box)
    assert.ok(imageWarnings(scene.warnings).some(w => w.includes("BinData/img1.png")), JSON.stringify(scene.warnings))
  })

  it("쪽을 하나씩 꺼낼 때 번갈아 나오는 BMP 는 PNG 로 한 번만 바꾼다", async () => {
    const doc = await hwpx(Array.from({ length: 30 }, (_, i) => [i % 2 ? "a_" : "b_"]), { "a_.bmp": bmp(1200, 900, 1), "b_.bmp": bmp(1200, 900, 2) })
    const laid = await layoutDocument(doc)
    const n = await inflated(async () => { for (const p of laid.scene.pages) assert.match(laid.pageSvg(p.page)!, /data:image\/png/) })
    assert.ok(n < 8 * MB, `푼 바이트 ${Math.round(n / MB)}MB(그림 두 장 6.2MB)`)
  })

  it("쪽을 하나씩 꺼낼 때 번갈아 나오는 그림의 글(base64)은 쪽마다 다시 만들지 않는다", async () => {
    const images = Object.fromEntries(["a_", "b_"].map((n, i) => { const b = fakePng(1.5 * MB); b[20] = i; return [`${n}.png`, b] }))
    const laid = await layoutDocument(await hwpx(Array.from({ length: 30 }, (_, i) => [i % 2 ? "a_" : "b_"]), images))
    const { total } = await base64Text(async () => { for (const p of laid.scene.pages) assert.match(laid.pageSvg(p.page)!, /data:image\/png/) })
    // 모든 쪽에 같은 3.9MB 그림이 든 16,384쪽 HWP: 쪽마다 520만 자를 다시 만들면 최대 RSS 가 1,620MB 에서 2,770MB 로 는다
    assert.ok(total < 5 * MB, `만든 글 ${Math.round(total / MB)}M 자(그림 두 장 4M 자)`)
  })

  it("쪽이 쓰지 않는 그림 채움 무늬는 싣지 않는다", async () => {
    const { cachedPara, cover, imageFill, occlusionFixture } = await import("./fixtures/render-occlusion-fixture.js")
    const { pageSvgs } = await renderDocumentToScene(await occlusionFixture([cachedPara(cover({ fill: imageFill }), 1600), cachedPara("<hp:t>둘째 쪽</hp:t>", 0)]))
    assert.equal(pageSvgs.size, 2)
    assert.match(pageSvgs.get(1)!, /<pattern /)
    assert.match(pageSvgs.get(1)!, /href="data:image\/png/)
    assert.doesNotMatch(pageSvgs.get(2)!, /<pattern |data:image/)
  })
}
