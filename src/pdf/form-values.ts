/**
 * 모양 없는 양식 값 — 값(/V)만 채우고 모양 스트림(/AP)을 만들지 않은 양식 PDF(/NeedAppearances true, 프로그램으로 채운 신청서)는 뷰어가 값을 그려
 * 보여 주지만 쪽 내용에는 글이 없다. 엔진은 모양 스트림만 읽으므로 채운 값이 말없이 빠졌다. 값을 넣지는 못해도 어느 칸을 못 읽었는지 알린다.
 * 객체는 파일 바이트와 객체 스트림(/ObjStm)에서 글로 훑는다
 */

import { inflateSync } from "zlib"
import { pdfString } from "./hayro-meta.js"

/** 객체 스트림을 풀어 보는 양의 합과 훑는 객체 글의 합 상한 — 양식 찾기에 큰 문서를 붙잡지 않는다 */
const MAX_INFLATE = 16 * 1024 * 1024
/** 양식 칸 사전 하나로 보는 최대 길이 */
const MAX_OBJECT = 64 * 1024
/** PDF 글 값 — 괄호 글은 짝 맞는 괄호 한 겹까지 */
const STRING = String.raw`(\((?:\\[\s\S]|[^\\()]|\((?:\\[\s\S]|[^\\()])*\))*\)|<[\da-fA-F\s]*>)`
const VALUE = new RegExp(String.raw`/V\s*(?:${STRING}|(\[))`), NAME = new RegExp(String.raw`/T\s*${STRING}`)

/** 값은 있는데 모양이 없는 글 칸의 이름(이름 없는 칸은 ""), 파일에 나오는 차례 */
export function fieldsWithoutAppearance(bytes: Uint8Array): string[] {
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let form = raw.indexOf("/AcroForm") >= 0
  if (!form && raw.indexOf("/ObjStm") < 0) return []
  // 객체 번호 → [차례, 사전 글]. 고쳐 저장한 파일은 같은 번호의 뒤 객체가 이긴다
  const objects = new Map<string, [number, string]>()
  const keep = (num: string, at: number, text: string) => { if (objects.has(num) || /\/Widget|\/V\b|\/FT\b/.test(text)) objects.set(num, [at, text]) }
  let budget = MAX_INFLATE, seen = 0
  for (let at = raw.indexOf(" obj"); at >= 0;) {
    const end = raw.indexOf("endobj", at)
    const head = raw.toString("latin1", at + 4, Math.min(end < 0 ? raw.length : end, at + 4 + MAX_OBJECT))
    const num = /(\d+)\s+\d+$/.exec(raw.toString("latin1", Math.max(0, at - 24), at))?.[1]
    if (num && /^[^(]{0,512}\/ObjStm/.test(head) && budget > 0) {
      const start = /\bstream\r?\n/.exec(head)
      if (start) try {
        const out = inflateSync(raw.subarray(at + 4 + start.index + start[0].length, end < 0 ? raw.length : end), { maxOutputLength: budget, finishFlush: 2 })
        budget -= out.length
        const text = out.toString("latin1"), first = Number(/\/First\s+(\d+)/.exec(head)?.[1])
        if (text.includes("/AcroForm")) form = true
        const index = text.slice(0, first).trim().split(/\s+/).map(Number)
        for (let k = 0; k + 1 < index.length && seen < 2 * MAX_INFLATE; k += 2) {
          const from = first + index[k + 1]!, part = text.slice(from, Math.min(from + MAX_OBJECT, first + (index[k + 3] ?? Infinity)))
          seen += part.length
          keep(String(index[k]), at, part)
        }
      } catch (e) {
        // 풀지 못하는(암호·다른 필터) 객체 스트림은 건너뛴다. 남은 양을 넘으면 더 풀지 않는다
        if ((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") budget = 0
      }
    } else if (num) keep(num, at, head.split(/\bstream\r?\n/, 1)[0]!)
    if (end < 0) break
    at = raw.indexOf(" obj", end)
  }
  if (!form) return []

  const encrypted = raw.indexOf("/Encrypt") >= 0
  const out: string[] = []
  for (const [, text] of [...objects.values()].sort((a, b) => a[0] - b[0])) {
    if (!/\/Subtype\s*\/Widget/.test(text) || /\/AP\b/.test(text) || (Number(/\/F\s+(\d+)/.exec(text)?.[1] ?? 0) & 34) !== 0) continue
    const parent = objects.get(/\/Parent\s+(\d+)\s+\d+\s+R/.exec(text)?.[1] ?? "")?.[1] ?? ""
    const find = (re: RegExp) => re.exec(text) ?? re.exec(parent)
    if (!find(/\/FT\s*\/(?:Tx|Ch)\b/)) continue
    const value = find(VALUE), name = find(NAME)?.[1]
    if (!value || !(value[2] || literal(value[1]!).trim())) continue
    out.push(name && !encrypted ? literal(name).trim() : "")
  }
  return out
}

/** PDF 글 "(…)"·"<…>" → 유니코드 */
function literal(s: string): string {
  const body = s.slice(1, -1)
  if (s[0] === "<") { const h = body.replace(/\s+/g, ""); return pdfString(Buffer.from(h.length % 2 ? h + "0" : h, "hex").toString("latin1")) }
  const esc: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "\n": "", "\r": "" }
  return pdfString(body.replace(/\\([0-7]{1,3}|[\s\S])/g, (_m, c: string) => /^[0-7]/.test(c) ? String.fromCharCode(parseInt(c, 8) & 255) : esc[c] ?? c))
}
