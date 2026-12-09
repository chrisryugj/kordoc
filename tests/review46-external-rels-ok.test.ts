/**
 * 확인(통과 기대): 외부 관계(TargetMode="External" 그림·머리글·altChunk·시트 그리기, file:// · http:// · ../../ 경로)가
 * 네트워크·로컬 파일 접근을 일으키지 않고, 파싱을 깨뜨리지 않는다. fetch·http(s).request·fs.readFile 을 감시한다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import https from "node:https"
import fs from "node:fs"
import { parse } from "../src/index.js"
import { makeDocx, makePptx, pSlide, pPic, pTextBox, makeXlsx, inlineCell, blipPara, p, IMAGE_REL } from "./review46-ooxml.js"

const touched: string[] = []
const origFetch = globalThis.fetch
globalThis.fetch = (async (u: any) => { touched.push(`fetch ${u}`); throw new Error("blocked") }) as any
for (const mod of [http, https]) { const o = mod.request; (mod as any).request = (...a: any[]) => { touched.push(`request ${JSON.stringify(a[0])}`); return o.apply(mod, a as any) } }
const origRead = fs.readFile
;(fs as any).readFile = (p: any, ...rest: any[]) => { if (String(p).includes("secret")) touched.push(`readFile ${p}`); return (origRead as any)(p, ...rest) }

test("DOCX 외부 그림·머리글·altChunk 관계", async () => {
  const rels = `<Relationship Id="r1" Type="${IMAGE_REL}" Target="http://example.invalid/x.png" TargetMode="External"/>`
    + `<Relationship Id="r2" Type="${IMAGE_REL}" Target="file:///etc/secret.png" TargetMode="External"/>`
    + `<Relationship Id="r3" Type="${IMAGE_REL}" Target="../../../../etc/secret.png"/>`
    + `<Relationship Id="h1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="file:///etc/secret.xml" TargetMode="External"/>`
  const body = p("본문") + blipPara("r1") + blipPara("r2") + blipPara("r3") + `<w:sectPr><w:headerReference w:type="default" r:id="h1"/></w:sectPr>`
  const r = await parse(await makeDocx(body, { relationships: rels }))
  assert.ok(r.success && r.markdown.includes("본문"), r.success ? r.markdown : r.error)
})

test("PPTX 외부 그림 관계", async () => {
  const rels = `<Relationship Id="i1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://example.invalid/a.png" TargetMode="External"/>`
  const r = await parse(await makePptx([{ xml: pSlide(pTextBox("슬라이드글") + pPic("i1")), rels }]))
  assert.ok(r.success && r.markdown.includes("슬라이드글"))
})

test("XLSX 외부 그리기·하이퍼링크 관계", async () => {
  const sheetRels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="d1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="file:///etc/secret.xml" TargetMode="External"/><Relationship Id="l1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/></Relationships>`
  const r = await parse(await makeXlsx([{ name: "S", rows: `<row r="1">${inlineCell("A1", "칸글")}</row>`, tail: `<hyperlinks><hyperlink ref="A1" r:id="l1"/></hyperlinks>` }], { files: { "xl/worksheets/_rels/sheet1.xml.rels": sheetRels } }), { charts: true })
  assert.ok(r.success && r.markdown.includes("칸글") && !r.markdown.includes("javascript"), r.success ? r.markdown : r.error)
})

test("외부 접근 없음", () => {
  globalThis.fetch = origFetch
  assert.deepEqual(touched, [])
})
