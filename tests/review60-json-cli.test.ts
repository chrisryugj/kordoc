/**
 * 60차 리뷰: CLI --format json 이 그림 하나를 여러 개체가 가리키는 문서에서 블록마다 base64 를 V8 문자열 한계까지 이어 붙인 뒤에야
 * OUTPUT_TOO_LARGE 로 실패했다(코퍼스 10MB HWP: 그림 하나를 블록 1만 6천 개가 가리킴, 193초·RSS 2.5GB).
 * 자식 프로세스에서 parse 만 할 때와 CLI 의 최고 RSS 를 견준다(RSS 1.5GB 에서 끊는다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runGuarded } from "./review53-input.js"
import { hwpx, section, pic, fakePng } from "./review50-render.js"

const child = join(dirname(fileURLToPath(import.meta.url)), "review60-json-child.ts")

/** 4MB 그림 하나를 그림 개체 n 개가 가리키는 HWPX(압축하면 6KB) */
export async function sharedImageHwpx(n: number): Promise<Uint8Array> {
  const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic("image1").repeat(n)}</hp:run></hp:p>`
  return hwpx(section("", body), { "BinData/image1.png": fakePng(4 * 1024 * 1024) })
}

test("CLI --format json: 그림 하나를 130 개체가 가리키는 문서가 RSS 를 늘리지 않고 OUTPUT_TOO_LARGE", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r60-"))
  try {
    const file = join(dir, "shared.hwpx")
    writeFileSync(file, await sharedImageHwpx(130))
    const base = await runGuarded(child, ["parse", file], { maxRssMB: 1500, timeoutMs: 60_000 })
    assert.equal(base.out?.success, true, JSON.stringify(base))
    const cli = await runGuarded(child, ["cli", file], { maxRssMB: 1500, timeoutMs: 60_000 })
    assert.equal(cli.killed, undefined, `RSS 상한에 걸렸다: ${JSON.stringify(cli)}`)
    assert.equal(cli.out?.success, false)
    assert.equal(cli.out?.code, "OUTPUT_TOO_LARGE")
    // 종전엔 한계(5억 자)까지 이어 붙여 parse 만 할 때의 몇 배였다
    const ratio = (cli.out!.maxRssMB as number) / (base.out!.maxRssMB as number)
    assert.ok(ratio < 1.5, `CLI 최고 RSS ${cli.out!.maxRssMB}MB / parse ${base.out!.maxRssMB}MB = ${ratio.toFixed(2)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
