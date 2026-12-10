/**
 * 54차 리뷰 시험의 자식 프로세스: 표 하나의 열 수·병합 값만 큰 HWPX 를 hwpxToProfile 로 읽고 시간·최대 RSS(MB)·결과를 JSON 한 줄로.
 * 부모가 힙 상한(--max-old-space-size)을 걸어 돌린다 — 고치기 전 코드는 상한에서 죽는다(기계 메모리를 다 쓰지 않는다)
 * argv: 사례(colcnt 선언 열 수 | colspan 음수 열 주소 + 큰 병합), 크기
 */
import JSZip from "jszip"
import { hwpxToProfile } from "../src/hwpx/extract-profile.js"

const [kind, sizeS] = process.argv.slice(2)
const n = Number(sizeS)
const cell = kind === "colspan"
  ? `<hp:tc><hp:cellAddr colAddr="-${n}" rowAddr="0"/><hp:cellSpan colSpan="${n}" rowSpan="1"/><hp:cellSz width="1000" height="1000"/><hp:subList><hp:p><hp:run><hp:t>가</hp:t></hp:run></hp:p></hp:subList></hp:tc>`
  : `<hp:tc><hp:cellAddr colAddr="0" rowAddr="0"/><hp:subList><hp:p><hp:run><hp:t>가</hp:t></hp:run></hp:p></hp:subList></hp:tc>`
const section = `<?xml version="1.0" encoding="UTF-8"?><hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">`
  + `<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:tbl rowCnt="${n}" colCnt="${n}"><hp:tr>${cell}</hp:tr></hp:tbl></hp:run></hp:p></hs:sec>`
const zip = new JSZip()
zip.file("mimetype", "application/hwp+zip", { compression: "STORE" })
zip.file("Contents/header.xml", `<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"><hh:refList/></hh:head>`)
zip.file("Contents/section0.xml", section)
const doc = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })

const base = process.resourceUsage().maxRSS
const t = performance.now()
const profile = await hwpxToProfile(Buffer.from(doc))
console.log(JSON.stringify({
  inputBytes: doc.length,
  ms: Math.round(performance.now() - t),
  baseRssMB: Math.round(base / 1024),
  maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
  rows: profile.tables[0]?.rows,
  cols: profile.tables[0]?.cols,
}))
