// 101차: Chromium 이 뜨지 않으면(없는 경로·깨진 실행 파일·샌드박스를 막는 Linux) render --format pdf 와 라이브러리 인쇄가 "문서 처리 중 오류" 로만 끝났다
import { test } from "node:test"
import assert from "node:assert/strict"
import { KordocError } from "../src/utils.js"
import { launchLockedPage } from "../src/print/renderer.js"
import { renderHtmlToPdf } from "../src/render/pdf.js"

test("Chromium 기동 실패: 고칠 곳을 적은 KordocError", async () => {
  await assert.rejects(renderHtmlToPdf("<p>글</p>", { browserExecutablePath: "/no/such/chrome" }),
    (e: Error) => e instanceof KordocError && /Chromium 을 띄우지 못해.*PUPPETEER_EXECUTABLE_PATH/.test(e.message) && !e.message.includes("/no/such"))
  const fake = { default: { launch: async () => { throw new Error("Failed to launch the browser process!\n[FATAL] No usable sandbox! Update your kernel") } } }
  await assert.rejects(launchLockedPage(fake as never, "chrome"), /KORDOC_CHROMIUM_NO_SANDBOX=1/)
})
