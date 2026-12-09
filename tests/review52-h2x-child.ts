/**
 * 52차 리뷰 HWP→HWPX 시험의 자식 프로세스: 합성 문서를 hwpToHwpx 로 바꾸고 시간·최대 RSS(MB)·입력 크기·구역 XML 길이를 JSON 한 줄로.
 * argv: 사례(gradation 테두리 그러데이션 색 수|shapegrad 도형 그러데이션 색 수|runs 글자 모양 구간 수|styles 구간·글자 스타일 수|ctrls 뒤에 빈 글을 끼울 컨트롤 수|chain 연결 글상자 사슬 길이), 크기
 */
import JSZip from "jszip"
import { hwpToHwpx } from "../src/index.js"
import { ctrlNulDoc, gradationDoc, gradationTail, linkedChainDoc, manyRunsDoc, packHwp5, rectGso } from "./review52-h2x.js"

const [kind, sizeS] = process.argv.slice(2)
const n = Number(sizeS)
const doc = kind === "gradation" ? gradationDoc(n) : kind === "shapegrad" ? packHwp5([rectGso(0, 0, gradationTail(n))])
  : kind === "styles" ? manyRunsDoc(n, 7) : kind === "ctrls" ? ctrlNulDoc(n) : kind === "chain" ? linkedChainDoc(n) : manyRunsDoc(n)
const base = process.resourceUsage().maxRSS
const t = performance.now()
const out = await hwpToHwpx(new Uint8Array(doc))
const ms = Math.round(performance.now() - t)
const zip = await JSZip.loadAsync(out)
console.log(JSON.stringify({
  inputKB: Math.round(doc.length / 1024),
  ms,
  baseRssMB: Math.round(base / 1024),
  maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
  headerChars: (await zip.file("Contents/header.xml")!.async("string")).length,
  sectionChars: (await zip.file("Contents/section0.xml")!.async("string")).length,
}))
