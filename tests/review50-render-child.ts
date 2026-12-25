/** 50차 리뷰 렌더 시험의 자식 프로세스: 파일 하나를 그리고 걸린 시간·최대 RSS(MB)·결과를 JSON 한 줄로. argv: 파일, 형식(scene|html|png) */
import { readFileSync } from "node:fs"
import { renderDocument, renderDocumentToScene } from "../src/render/document.js"
import { cpuMs } from "./time-budget.js"

const [file, mode] = process.argv.slice(2)
const buf = readFileSync(file)
const base = process.resourceUsage().maxRSS
const t0 = performance.now(), cpu0 = cpuMs()
let out: Record<string, unknown>
try {
  if (mode === "scene") {
    const r = await renderDocumentToScene(buf)
    out = { ok: true, pages: r.scene.pages.length, warnings: r.scene.warnings }
  } else {
    const r = await renderDocument(buf, { format: mode as "html" | "png" })
    const html = mode === "html" ? String(r.assets[0].data) : ""
    out = { ok: true, pages: r.scene.pages.length, warnings: r.scene.warnings, len: html.length, dataUrls: html.split("data:image/").length - 1 }
  }
} catch (e) {
  out = { ok: false, error: `${(e as Error).name}: ${(e as Error).message}`.slice(0, 300) }
}
out.ms = Math.round(performance.now() - t0)
out.cpuMs = Math.round(cpuMs() - cpu0)
out.baseRssMB = Math.round(base / 1024)
out.maxRssMB = Math.round(process.resourceUsage().maxRSS / 1024)
console.log(JSON.stringify(out))
