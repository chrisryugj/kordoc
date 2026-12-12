/**
 * 61차 리뷰: 조판 장면(layoutDocument)이 그림을 data URI(base64 글) 심볼로 풀어 쥐고 있었다. 그림 많은 96MB HWP 하나를
 * 짜 두기만 해도 그림 바이트의 1.33배를 글로 들었다. 장면은 그림 원본 바이트만 들고 data URI 는 쪽 SVG 를 조립할 때 만든다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import JSZip from "jszip"
import { layoutDocument, renderDocument, renderDocumentToScene } from "../src/render/index.js"
import { renderHwpxToSvg } from "../src/render/svg-render.js"
import { cachedPara, cover, imageFill, occlusionFixture, photo } from "./fixtures/render-occlusion-fixture.js"

const sha = (s: string) => createHash("sha256").update(s).digest("hex")
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** 그림 photo(PNG 머리 + 난수 size 바이트)를 1쪽에, second(같은 꼴)를 2쪽에 두고 1쪽에 그림 채움(black) 도형을 둔 HWPX */
async function fixture(size: number): Promise<{ hwpx: Uint8Array; uri: Record<"photo" | "second" | "black", string> }> {
  const second = photo().replace(/"photo"/g, '"second"')
  const zip = await JSZip.loadAsync(await occlusionFixture([cachedPara(photo(), 1600), cachedPara(cover({ fill: imageFill }), 3200), cachedPara(second, 0)]))
  const photoBytes = Buffer.concat([PNG_HEAD, randomBytes(size)]), secondBytes = Buffer.concat([PNG_HEAD, randomBytes(size)])
  zip.file("BinData/photo.png", photoBytes)
  zip.file("BinData/second.png", secondBytes)
  const black = await zip.file("BinData/black.png")!.async("nodebuffer")
  const uriHash = (b: Buffer) => sha(`data:image/png;base64,${b.toString("base64")}`)
  return { hwpx: new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), uri: { photo: uriHash(photoBytes), second: uriHash(secondBytes), black: uriHash(black) } }
}

/** SVG 안 data URI 들의 해시(큰 글을 assert 에 넘기지 않는다) */
const uris = (svg: string) => [...svg.matchAll(/href="(data:[^"]*)"/g)].map(m => sha(m[1])).sort()

test("layoutDocument: 조판 장면은 그림 원본 바이트만 들고 base64 글(data URI)은 만들지 않는다", async () => {
  const { hwpx } = await fixture(6 * 1024 * 1024)
  // 조판하는 동안 그림 크기(1MB 넘게)의 base64 를 만든 횟수. 종전: 그림 둘을 읽자마자 풀어 2번, 그 글(16MB)을 장면이 들고 있었다
  const doc = await base64Count(() => layoutDocument(hwpx), 0)
  assert.equal(doc.scene.pages.length, 2)
  assert.equal(doc.scene.stats.images, 2)
  // 쪽을 꺼낼 때 그 쪽이 쓰는 그림만 푼다: 1쪽은 photo 하나(채움 black 은 1MB 아래)
  await base64Count(async () => doc.pageSvg(1), 1)
})

/** fn 동안 1MB 넘는 버퍼의 base64 글 만들기가 want 번인지 본다 */
async function base64Count<T>(fn: () => Promise<T>, want: number): Promise<T> {
  const toString = Buffer.prototype.toString
  let n = 0
  Buffer.prototype.toString = function (this: Buffer, ...args: Parameters<Buffer["toString"]>) {
    if (args[0] === "base64" && this.length > 1024 * 1024) n++
    return toString.apply(this, args)
  } as Buffer["toString"]
  try { const out = await fn(); assert.equal(n, want, `base64 ${n}번`); return out } finally { Buffer.prototype.toString = toString }
}

test("쪽 SVG: 그 쪽이 쓰는 그림만 원본 그대로 data URI 로 싣고, 여러 번 꺼내도·한 번에 그려도 같다", async () => {
  const { hwpx, uri } = await fixture(64 * 1024)
  const doc = await layoutDocument(hwpx)
  const [p1, p2] = [doc.pageSvg(1)!, doc.pageSvg(2)!]
  // 그림 채움 무늬(black)는 종전처럼 쪽마다 싣는다
  assert.deepEqual(uris(p1), [uri.photo, uri.black].sort())
  assert.deepEqual(uris(p2), [uri.second, uri.black].sort())
  assert.equal(sha(doc.pageSvg(1)!), sha(p1))
  const once = await renderDocumentToScene(hwpx)
  assert.deepEqual([sha(once.pageSvgs.get(1)!), sha(once.pageSvgs.get(2)!)], [sha(p1), sha(p2)])
  // 세로 스택 SVG 와 한 문서 HTML(그림 defs 한 번)도 같은 data URI
  assert.deepEqual(uris((await renderHwpxToSvg(hwpx, { reflow: true })).svg), [uri.photo, uri.black, uri.second].sort())
  const html = String((await renderDocument(hwpx, { format: "html" })).assets[0].data)
  assert.deepEqual(uris(html), [uri.photo, uri.black, uri.second].sort())
})
