/**
 * 53차 리뷰 그림 폭탄 시험의 자식 프로세스: 폭탄 그림 N장이 든 HWPX 를 parse() 로 읽거나(parse), 그림 목록을
 * inlineImagesIntoMarkdown 에 바로 넘겨(inline) 걸린 시간·최대 RSS(MB)·그림 형식·경고를 JSON 한 줄로.
 * argv: parse|inline, bmp|pcx|wmf, 장 수, 가로, 세로, 옵션 JSON
 */
import { parse } from "../src/index.js"
import { inlineImagesIntoMarkdown } from "../src/image/transcode.js"
import { hwpx, pic, section } from "./review50-render.js"
import { pcxBomb, rleBmp, wmfRle } from "./review53-input.js"

const [mode, kind, countS, wS, hS, optsJson] = process.argv.slice(2)
const count = Number(countS), w = Number(wS), h = Number(hS)
const make = kind === "pcx" ? pcxBomb : kind === "wmf" ? wmfRle : rleBmp
const ext = kind === "pcx" ? "pcx" : kind === "wmf" ? "wmf" : "bmp"
const mime = kind === "pcx" ? "image/x-pcx" : kind === "wmf" ? "image/x-wmf" : "image/bmp"
const bytes = make(w, h)

const base = process.resourceUsage().maxRSS
const t0 = performance.now()
let out: Record<string, unknown>
if (mode === "inline") {
  const images = Array.from({ length: count }, (_, i) => ({ filename: `image_${i}.${ext}`, data: bytes, mimeType: mime }))
  const md = images.map(i => `![image](${i.filename})`).join("\n\n")
  const res = inlineImagesIntoMarkdown(md, images, { compress: true })
  out = { ok: true, uris: [...res.matchAll(/data:([^;]+);base64,/g)].map(m => m[1]) }
} else {
  const ids = Array.from({ length: count }, (_, i) => `img${i}`)
  const doc = await hwpx(section(ids.map(id => pic(id)).join("")), Object.fromEntries(ids.map(id => [`BinData/${id}.${ext}`, bytes])))
  const r = await parse(doc, JSON.parse(optsJson || "{}"))
  out = r.success
    ? { ok: true, fileKB: Math.round(doc.byteLength / 1024), images: (r.images ?? []).map(i => [i.filename, i.mimeType, i.data.byteLength]), warnings: (r.warnings ?? []).map(x => `${x.code} ${x.message}`) }
    : { ok: false, error: r.error }
}
out.ms = Math.round(performance.now() - t0)
out.baseRssMB = Math.round(base / 1024)
out.maxRssMB = Math.round(process.resourceUsage().maxRSS / 1024)
console.log(JSON.stringify(out))
