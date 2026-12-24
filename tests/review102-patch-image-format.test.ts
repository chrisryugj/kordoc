// 102차: "kordoc 원본.hwpx --image-format png -o 뽑음.md" 로 뽑은 파일을 두고 다른 이름에 고쳐 쓴 편집본은 저장한 그림이 원본과 바이트가 달라(JPG → PNG)
// 이 문서의 그림으로 보지 않았다. 그림마다 건너뛰어 exit 2 와 대체본이 나왔다(실문서 14건 가운데 14건)
import { test } from "node:test"
import assert from "node:assert/strict"
import { unlinkSavedImages, linkSavedImages } from "../src/shared/write-result.js"

test("unlinkSavedImages: 그림 형식을 바꿔 뽑은 폴더도 원본을 그 형식으로 뽑은 그림과 같으면 이 문서의 폴더다", async () => {
  const bytes = (text: string) => new Uint8Array(Buffer.from(text)), image = (filename: string, text: string) => ({ filename, data: bytes(text), mimeType: "image/x" })
  const plain = { markdown: "![image](image_001.jpg)\n\n![image](image_002.wmf)", images: [image("image_001.jpg", "사진"), image("image_002.wmf", "벡터")] }
  const asked: unknown[] = []
  const original = async (_images: boolean, format?: string) => {
    asked.push(format)
    // WMF 는 바꾸지 못해 그대로 나온다
    return format ? { markdown: plain.markdown.replace("jpg", format), images: [image(`image_001.${format}`, `사진 ${format}`), plain.images[1]] } : plain
  }
  const unlink = async (format: string, first: string) => {
    const files: Record<string, Uint8Array> = { [`images/뽑음/image_001.${format}`]: bytes(first), "images/뽑음/image_002.wmf": bytes("벡터") }
    asked.length = 0
    return (await unlinkSavedImages(linkSavedImages(plain.markdown.replace("jpg", format), "뽑음"), ["고침", "원본"], original, async url => files[url])).markdown
  }
  for (const format of ["png", "webp"]) {
    assert.equal(await unlink(format, `사진 ${format}`), plain.markdown.replace("jpg", format))
    assert.deepEqual(asked, [undefined, format])
    assert.match(await unlink(format, "다른 그림"), /images\/뽑음\/image_001/, "다른 문서의 그림이면 그대로")
  }
  assert.equal(await unlink("jpg", "사진"), plain.markdown)
  assert.deepEqual(asked, [undefined], "그대로 뽑은 폴더는 한 번만 읽는다")
})
