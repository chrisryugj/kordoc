/** 영수증 사진 OCR 실측 — 기울기·회전·원근·배경·조명. 업무추진비 영수증 처리용.
 *
 *  bench/receipt/clean/*.png(합성 영수증, make-receipts.mjs)을 사진처럼 바꿔(시드 고정) 이미지 입력 경로(parse(PNG/JPEG) → 내장 OCR)로
 *  돌린다. 정답은 make-receipts.mjs 의 줄 목록(gt.json)이다.
 *  지표: CER(공백 뺀 글, 읽기 순서 포함) · 글자 재현율(순서 무관) · 값 적중률(날짜·합계·부가세·사업자번호·승인번호가 공백 뺀 글에 그대로 있나)
 *
 *  실행: node bench/ocr-receipt.mjs [--variants=a,b] [--only=r01.png,r02.png] [--save] [--json=경로]
 *  산출: bench/out/ocr-receipt.json · --save 시 bench/out/ocr-receipt/ 에 사진 표본
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { parse } from "../dist/index.js"
import { blockTexts, charBagPR, editDistance } from "./ocr-lib.mjs"

const root = fileURLToPath(new URL(".", import.meta.url))
const require = createRequire(join(root, "..", "package.json"))
const sharp = require("sharp")
const args = process.argv.slice(2)
const opt = (k, d) => (args.find(a => a.startsWith(`--${k}=`)) ?? "").split("=").slice(1).join("=") || d
const save = args.includes("--save")
const gt = JSON.parse(readFileSync(join(root, "receipt", "gt.json"), "utf8"))
const files = opt("only", null)?.split(",") ?? Object.keys(gt)

/** 사진 조건 — rot: 화면상 반시계 회전(°), persp: 위쪽 변을 줄이는 비율(위에서 비스듬히 찍음), bg: 배경, light: 조명 얼룩 세기,
 *  blur·noise·jpeg: 흐림 σ·잡음 σ·JPEG 품질, margin: 영수증 둘레 배경 비율, scale: 마지막 축소 배율 */
const W = (rot, extra = {}) => ({ rot, bg: "white", ...extra })
const PHOTO = { bg: "dark", persp: 0.07, light: 0.25, blur: 0.6, noise: 5, jpeg: 80 }
const VARIANTS = {
  clean: W(0),
  "r+4": W(4), "r-8": W(-8), "r+12": W(12), "r-20": W(-20), "r+30": W(30), "r-45": W(-45),
  r90: W(90), r180: W(180), r270: W(270),
  "photo-0": { ...PHOTO, rot: 0, bg: "desk" },
  photo: { ...PHOTO, rot: 5 },
  "photo-15": { ...PHOTO, rot: -15 },
  "photo-30": { ...PHOTO, rot: 30, bg: "desk" },
  "photo-90": { ...PHOTO, rot: 94 },
  "photo-180": { ...PHOTO, rot: 177, bg: "desk" },
  // 더 어려운 사진: 강한 원근·어두운 조명·흐림, 화면 안에 작게 찍힌 영수증, 저해상도(긴 변 절반)
  "hard-22": { bg: "dark", rot: -22, persp: 0.14, light: 0.45, blur: 1.0, noise: 8, jpeg: 65 },
  "small-8": { ...PHOTO, rot: 8, margin: 0.45 },
  "lowres-12": { ...PHOTO, rot: 12, scale: 0.5 },
  "hard-200": { bg: "desk", rot: 200, persp: 0.1, light: 0.35, blur: 0.8, noise: 6, jpeg: 70 },
}
const wanted = opt("variants", null)?.split(",") ?? Object.keys(VARIANTS)

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }

/** 네 점 대응 사영 변환(3×3) — from 의 점을 to 로 */
function homography(from, to) {
  const A = [], b = []
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i], [u, v] = to[i]
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u)
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v)
  }
  for (let c = 0; c < 8; c++) {
    let p = c
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r
    ;[A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]]
    for (let r = 0; r < 8; r++) {
      if (r === c) continue
      const f = A[r][c] / A[c][c]
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k]
      b[r] -= f * b[c]
    }
  }
  return [...b.map((v, i) => v / A[i][i]), 1]
}

/** 영수증 RGBA → 사진 RGBA. 영수증 네 귀를 원근·회전한 자리에 놓고 바깥은 배경, 위에 조명 얼룩 */
function photograph(src, w, h, v, rnd) {
  const persp = v.persp ?? 0
  // 위쪽 변을 persp 만큼 줄인 사다리꼴(위에서 비스듬히), 그다음 회전
  const quad0 = [[w * persp / 2, 0], [w * (1 - persp / 2), 0], [w, h], [0, h]]
  const t = (-(v.rot ?? 0) * Math.PI) / 180, cx = w / 2, cy = h / 2
  const rot = ([x, y]) => [cx + (x - cx) * Math.cos(t) - (y - cy) * Math.sin(t), cy + (x - cx) * Math.sin(t) + (y - cy) * Math.cos(t)]
  let quad = quad0.map(rot)
  const xs = quad.map(p => p[0]), ys = quad.map(p => p[1])
  const margin = v.margin ?? (v.bg === "white" ? 0.04 : 0.12)
  const bw = Math.max(...xs) - Math.min(...xs), bh = Math.max(...ys) - Math.min(...ys)
  const ox = -Math.min(...xs) + bw * margin, oy = -Math.min(...ys) + bh * margin
  quad = quad.map(([x, y]) => [x + ox, y + oy])
  const W2 = Math.ceil(bw * (1 + 2 * margin)), H2 = Math.ceil(bh * (1 + 2 * margin))
  const m = homography(quad, [[0, 0], [w, 0], [w, h], [0, h]])
  const out = Buffer.alloc(W2 * H2 * 4)
  const base = v.bg === "dark" ? 62 : v.bg === "desk" ? 168 : 255
  const grain = v.bg === "white" ? 0 : 10
  const lx = rnd(), ly = rnd()
  for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) {
    const o = (y * W2 + x) * 4
    const d = m[6] * x + m[7] * y + m[8], sx = (m[0] * x + m[1] * y + m[2]) / d, sy = (m[3] * x + m[4] * y + m[5]) / d
    const x0 = Math.floor(sx), y0 = Math.floor(sy)
    let r, g, b
    if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) {
      // 나뭇결 같은 가로 줄무늬 배경
      const s = base + Math.sin(y * 0.05 + Math.sin(x * 0.01) * 3) * grain
      r = s * 1.05; g = s * 0.95; b = s * 0.85
    } else {
      const fx = sx - x0, fy = sy - y0, i = (y0 * w + x0) * 4
      const px = c => (src[i + c] * (1 - fx) + src[i + 4 + c] * fx) * (1 - fy) + (src[i + w * 4 + c] * (1 - fx) + src[i + w * 4 + 4 + c] * fx) * fy
      r = px(0); g = px(1); b = px(2)
      // 감열지는 약간 누렇다
      if (v.bg !== "white") { r *= 0.98; g *= 0.97; b *= 0.92 }
    }
    // 조명 얼룩: 한쪽 귀에서 멀어질수록 어두워짐
    const L = v.light ? 1 - v.light * Math.hypot(x / W2 - lx, y / H2 - ly) / Math.SQRT2 : 1
    out[o] = Math.max(0, Math.min(255, r * L)); out[o + 1] = Math.max(0, Math.min(255, g * L)); out[o + 2] = Math.max(0, Math.min(255, b * L)); out[o + 3] = 255
  }
  return { data: out, w: W2, h: H2 }
}

async function makePhoto(file, v, name) {
  const { data, info } = await sharp(join(root, "receipt", "clean", file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const rnd = mulberry32(hashStr(`${file}|${name}`))
  let { data: buf, w, h } = photograph(data, info.width, info.height, v, rnd)
  if (v.scale) {
    const nw = Math.round(w * v.scale), nh = Math.round(h * v.scale)
    buf = await sharp(buf, { raw: { width: w, height: h, channels: 4 } }).resize(nw, nh, { fit: "fill" }).raw().toBuffer()
    w = nw; h = nh
  }
  if (v.blur) buf = await sharp(buf, { raw: { width: w, height: h, channels: 4 } }).blur(v.blur).raw().toBuffer()
  if (v.noise) {
    for (let i = 0; i < buf.length; i += 4) {
      const u = Math.max(1e-12, rnd()), u2 = rnd(), n = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * u2) * v.noise
      for (let c = 0; c < 3; c++) buf[i + c] = Math.max(0, Math.min(255, Math.round(buf[i + c] + n)))
    }
  }
  const img = sharp(buf, { raw: { width: w, height: h, channels: 4 } }).removeAlpha()
  return v.jpeg ? { bytes: await img.jpeg({ quality: v.jpeg }).toBuffer(), ext: "jpg" } : { bytes: await img.png().toBuffer(), ext: "png" }
}

const squash = s => s.normalize("NFC").replace(/\s+/g, "")
const FIELDS = ["date", "total", "vat", "brn", "approval"]

const rows = {}
const outDir = join(root, "out", "ocr-receipt")
if (save) mkdirSync(outDir, { recursive: true })
for (const name of wanted) {
  const v = VARIANTS[name]
  if (!v) throw new Error(`없는 조건: ${name}`)
  const acc = { n: 0, edits: 0, chars: 0, recall: 0, hits: 0, fields: 0, perFile: {} }
  for (const file of files) {
    const g = gt[file]
    const photo = await makePhoto(file, v, name)
    if (save) writeFileSync(join(outDir, `${file.replace(/\.png$/, "")}-${name}.${photo.ext}`), photo.bytes)
    const t0 = Date.now()
    const res = await parse(new Uint8Array(photo.bytes).buffer)
    const text = squash(blockTexts(res.blocks ?? []).join("\n"))
    const truth = squash(g.lines.join("\n"))
    const ed = editDistance(text, truth)
    const { recall } = charBagPR(truth, text)
    const hit = FIELDS.filter(f => text.includes(squash(g.fields[f])))
    acc.n++; acc.edits += ed; acc.chars += truth.length; acc.recall += recall; acc.hits += hit.length; acc.fields += FIELDS.length
    acc.perFile[file] = { cer: +(ed / truth.length).toFixed(4), recall: +recall.toFixed(4), fields: `${hit.length}/${FIELDS.length}`, miss: FIELDS.filter(f => !hit.includes(f)), ms: Date.now() - t0 }
  }
  rows[name] = { cer: +(acc.edits / acc.chars).toFixed(4), recall: +(acc.recall / acc.n).toFixed(4), fieldHit: +(acc.hits / acc.fields).toFixed(4), n: acc.n, perFile: acc.perFile }
  console.log(`${name.padEnd(10)} CER ${rows[name].cer.toFixed(4)}  재현율 ${rows[name].recall.toFixed(4)}  값 ${acc.hits}/${acc.fields} (${(rows[name].fieldHit * 100).toFixed(1)}%)`)
}
const all = Object.values(rows)
const summary = { cer: +(all.reduce((s, r) => s + r.cer, 0) / all.length).toFixed(4), fieldHit: +(all.reduce((s, r) => s + r.fieldHit, 0) / all.length).toFixed(4) }
console.log(`평균      CER ${summary.cer.toFixed(4)}  값 ${(summary.fieldHit * 100).toFixed(1)}%`)
mkdirSync(join(root, "out"), { recursive: true })
writeFileSync(opt("json", join(root, "out", "ocr-receipt.json")), JSON.stringify({ summary, variants: rows }, null, 2))
