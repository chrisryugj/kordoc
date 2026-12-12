// 62차 시험 도움: 진짜 위첨자 글자 모양 run 이 든 HWPX 를 만든다. 마크다운 생성본에서 "⟦" "⟧" 로 감싼 글을 위첨자 run 으로 바꾼다
// (생성기는 첨자 표지를 "^" 글로 쓰므로 header 에 supscript 글자 모양을 덧붙이고 run 을 가른다)
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"

export async function makeSupHwpx(md: string): Promise<Buffer> {
  const z = await JSZip.loadAsync(await markdownToHwpx(md))
  let head = await z.file("Contents/header.xml")!.async("string")
  let sec = await z.file("Contents/section0.xml")!.async("string")
  const cnt = Number(/<hh:charProperties itemCnt="(\d+)"/.exec(head)![1])
  const first = /<hh:charPr id="0"[\s\S]*?<\/hh:charPr>/.exec(head)![0]
  const sup = first.replace('id="0"', `id="${cnt}"`).replace("</hh:charPr>", "<hh:supscript/></hh:charPr>")
  head = head.replace(/<hh:charProperties itemCnt="\d+">/, `<hh:charProperties itemCnt="${cnt + 1}">`).replace("</hh:charProperties>", sup + "</hh:charProperties>")
  sec = sec.replace(/<hp:run charPrIDRef="(\d+)"([^>]*)><hp:t>([^<]*?)⟦([^<]*?)⟧([^<]*?)<\/hp:t><\/hp:run>/g,
    (_, id: string, rest: string, a: string, b: string, c: string) =>
      `<hp:run charPrIDRef="${id}"${rest}><hp:t>${a}</hp:t></hp:run><hp:run charPrIDRef="${cnt}"><hp:t>${b}</hp:t></hp:run><hp:run charPrIDRef="${id}"${rest}><hp:t>${c}</hp:t></hp:run>`)
  if (sec.includes("⟦")) throw new Error("위첨자 run 만들기 실패")
  z.file("Contents/header.xml", head)
  z.file("Contents/section0.xml", sec)
  return Buffer.from(await z.generateAsync({ type: "uint8array" }))
}

/** 섹션 XML 안 글자 표지(&lt;sup&gt; 등) 수 */
export async function literalTags(hwpx: Uint8Array): Promise<number> {
  const z = await JSZip.loadAsync(hwpx)
  let n = 0
  for (const f of Object.keys(z.files).filter(f => /section\d+\.xml$/.test(f))) {
    n += ((await z.file(f)!.async("string")).match(/&lt;\/?(?:su[bp]|u)&gt;/g) ?? []).length
  }
  return n
}

export async function keepMd(buf: Uint8Array): Promise<string> {
  return (await parse(Buffer.from(buf), { layoutTables: "keep" })).markdown!
}
