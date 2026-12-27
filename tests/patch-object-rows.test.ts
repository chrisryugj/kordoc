/**
 * 그림·안쪽 표·필드가 든 행의 빼기와 본뜨기 (patch, HWPX·HWP 같은 시험).
 * 안쪽 표가 든 행을 지우면 표 전체를 건너뛰었고, 모든 행에 그림이 든 사진 대장에는 행을 더할 수 없었다.
 * 지우는 행의 개체는 함께 지우고, 새 행은 이웃 행에서 글만 본뜬다. 머리말·쪽 번호 정의가 든 행은 지우지 않는다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import CFB from "cfb"
import { inflateRawSync } from "node:zlib"
import { hwpxToHwp, parse } from "../src/index.js"
import { docOf, edit, FORMATS, type Format } from "./fixtures/patch-doc.js"

const inner = (a: string, b: string) => `<table>\n<tr><th>항목</th><th>금액</th></tr>\n<tr><td>${a}</td><td>${b}</td></tr>\n</table>`
const TABLE = `<table>
<tr><th>부서</th><th>내역</th></tr>
<tr><td>총무과</td><td>${inner("청사 관리", "100")}</td></tr>
<tr><td>재무과</td><td>${inner("결산 준비", "200")}</td></tr>
</table>

끝 문단`
/** 안쪽 표까지 통째로 한 행 */
const rowOf = (md: string, dept: string) => new RegExp(`<tr><td>${dept}</td><td><table>[\\s\\S]*?</table></td></tr>\n`).exec(md)![0]

/** 색이 다른 1×2 BMP */
const bmp = (tone: number) => {
  const b = Buffer.alloc(62, tone)
  b.write("BM", 0); b.writeUInt32LE(62, 2); b.writeUInt32LE(0, 6); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14)
  b.writeInt32LE(1, 18); b.writeInt32LE(2, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); b.fill(0, 30, 54)
  return b
}
const pic = (n: number) => `<hp:pic id="${900 + n}" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${900 + n}" reverse="0"><hp:offset x="0" y="0"/><hp:orgSz width="3000" height="3000"/><hp:curSz width="3000" height="3000"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="1500" centerY="1500" rotateimage="1"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo><hc:img binaryItemIDRef="photo${n}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="3000" y="0"/><hc:pt2 x="3000" y="3000"/><hc:pt3 x="0" y="3000"/></hp:imgRect><hp:imgClip left="0" right="75" top="0" bottom="150"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="75" dimheight="150"/><hp:effects/><hp:sz width="3000" widthRelTo="ABSOLUTE" height="3000" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
/** 사진 대장: 줄마다 사진 하나와 설명. photos 는 줄마다 쓰는 사진 번호 */
async function album(format: Format, photos: number[]): Promise<Uint8Array> {
  const md = "| 사진 | 설명 |\n| --- | --- |\n" + photos.map((_, k) => `| 자리${k} | 설명 ${"가나다라"[k]} |`).join("\n")
  const zip = await JSZip.loadAsync(await docOf("hwpx", md, x => photos.reduce((s, n, k) => s.replace(`<hp:t>자리${k}</hp:t>`, () => pic(n).replace(/id="\d+"/, `id="${950 + k}"`)), x)))
  const hpf = zip.file(/content\.hpf$/)[0]
  const used = [...new Set(photos)]
  for (const n of used) zip.file(`BinData/photo${n}.bmp`, bmp(n * 40))
  zip.file(hpf.name, (await hpf.async("string")).replace("</opf:manifest>", used.map(n => `<opf:item id="photo${n}" href="BinData/photo${n}.bmp" media-type="image/bmp" isEmbeded="1"/>`).join("") + "</opf:manifest>"))
  const hwpx = await zip.generateAsync({ type: "uint8array" })
  return format === "hwp" ? new Uint8Array(await hwpxToHwp(hwpx)) : hwpx
}
/** 문서 안에 그 사진 바이트가 남아 있는가 */
async function holdsPhoto(format: Format, data: Uint8Array, n: number): Promise<boolean> {
  const same = (b: Uint8Array) => Buffer.from(b).equals(bmp(n * 40))
  if (format === "hwpx") {
    const files = (await JSZip.loadAsync(data)).file(/BinData\//)
    return (await Promise.all(files.map(f => f.async("uint8array")))).some(same)
  }
  return CFB.read(Buffer.from(data), { type: "buffer" }).FileIndex.filter(e => /^BIN\d/.test(e.name)).some(e => {
    const raw = Buffer.from(e.content as Uint8Array)
    try { return same(raw) || same(inflateRawSync(raw)) } catch { return false }
  })
}

for (const format of FORMATS) describe(`patch: 개체가 든 행 (${format})`, () => {
  const same = async (change: (md: string) => string, src = TABLE, xml?: (section: string) => string) => {
    const r = await edit(format, await docOf(format, src, xml), change)
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
  }

  it("안쪽 표가 든 행을 뺀다", async () => {
    await same(md => md.replace(rowOf(md, "총무과"), ""))
    await same(md => md.replace(rowOf(md, "재무과"), ""))
  })
  it("새 행은 안쪽 표가 든 이웃 행에서 글만 본뜬다", async () => {
    await same(md => md.replace(rowOf(md, "재무과"), x => "<tr><td>감사과</td><td>자체 감사 300</td></tr>\n" + x))
    await same(md => md.replace(rowOf(md, "재무과"), x => x + "<tr><td>감사과</td><td>자체 감사 300</td></tr>\n"))
  })
  it("다른 칸을 고치면서 행을 빼도 남은 행의 안쪽 표를 고친다", async () => {
    const r = await edit(format, await docOf(format, TABLE), md => md.replace(rowOf(md, "총무과"), "").replace("결산 준비", "결산 검토"))
    assert.deepEqual([r.applied, r.notes, r.back], [2, [], r.want])
  })
  it("새 행에 이웃 행의 각주를 옮기지 않는다", async () => {
    const note = `<hp:ctrl><hp:footNote number="1" suffixChar="41" instId="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>안전총괄과 자료</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    const src = await docOf(format, "| 구분 | 내용 |\n| --- | --- |\n| 가온 | 점검 결과 |", x => x.replace("<hp:t>점검 결과</hp:t>", m => m + note))
    const r = await edit(format, src, md => md.replace(/^\| 가온 .*$/m, x => `${x}\n| 나래 | 조치 결과 |`))
    assert.deepEqual([r.applied, r.notes, r.back.split("안전총괄과").length], [1, [], 2])
    assert.match(r.back, /\n\| 나래 \| 조치 결과 \|/)
  })
  it("사진이 든 행을 빼면 그 사진 자료도 파일에서 빠진다", async () => {
    const r = await edit(format, await album(format, [1, 2, 3]), md => md.replace(/^\| .*설명 나 \|\n/m, ""))
    const names = (await parse(Buffer.from(r.data), { layoutTables: "keep" }) as { images?: unknown[] }).images
    assert.deepEqual([r.applied, r.notes, names?.length], [1, [], 2])
    assert.match(r.back, /image_001\.\w+\) \| 설명 가 \|\n\| !\[image\]\(image_002\.\w+\) \| 설명 다 \|$/)
    assert.deepEqual([await holdsPhoto(format, r.data, 1), await holdsPhoto(format, r.data, 2), await holdsPhoto(format, r.data, 3)], [true, false, true])
    assert.deepEqual(r.verification, { added: 0, removed: 0, modified: 0, unchanged: r.verification!.unchanged })
  })
  it("다른 행도 쓰는 사진은 남긴다", async () => {
    const r = await edit(format, await album(format, [1, 1, 2]), md => md.replace(/^\| .*설명 나 \|\n/m, ""))
    assert.deepEqual([r.applied, await holdsPhoto(format, r.data, 1), await holdsPhoto(format, r.data, 2)], [1, true, true])
  })
  it("모든 행에 사진이 든 대장에 글 행을 더한다", async () => {
    const r = await edit(format, await album(format, [1, 2]), md => `${md}\n| 사진 없음 | 설명 다 |`)
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
  })
  it("안쪽 표의 행을 빼도 바깥 칸이 막지 않는다", async () => {
    const r = await edit(format, await docOf(format, TABLE.replace("청사 관리", "자리1"), x => x.replace("<hp:t>자리1</hp:t>", () => pic(1))), md => md.replace(/<tr><td>(?:<img[^>]*>|\[이미지[^<]*)<\/td><td>100<\/td><\/tr>\n/, ""))
    assert.deepEqual([r.applied, r.notes], [1, []])
    assert.match(r.back, /금액<\/th><\/tr>\n<\/table>/)
  })
  it("머리말 정의가 든 행은 지우지 않고 알린다", async () => {
    const head = `<hp:ctrl><hp:header id="1" applyPageType="BOTH"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="42520" textHeight="4252" hasTextRef="0" hasNumRef="0"><hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>가온시 보고</hp:t></hp:run></hp:p></hp:subList></hp:header></hp:ctrl>`
    const src = await docOf(format, "| 구분 | 내용 |\n| --- | --- |\n| 가온 | 점검 |\n| 나래 | 조치 |\n| 다솜 | 예정 |", x => x.replace("<hp:t>조치</hp:t>", m => head + m))
    const r = await edit(format, src, md => md.replace(/^\| 나래 .*\n/m, ""))
    assert.equal(r.applied, 0)
    assert.equal(r.notes.length, 1)
    assert.match(r.back, /나래/)
  })
})
