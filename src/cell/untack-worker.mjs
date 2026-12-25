import { parentPort } from "node:worker_threads"

let extract
parentPort.on("message", async ({ bytes, options, maxOutputBytes }) => {
  try {
    extract ??= await (await import("./untack/untack.mjs")).loadUntackSpreadsheet({ input: bytes })
  } catch {
    parentPort.postMessage({ kind: "load" })
    return
  }

  let snapshot
  try {
    const { metadataOnly, ...openOptions } = options
    snapshot = extract.open(bytes, openOptions)
    const workbook = snapshot.read({ metadataOnly, maxOutputBytes })
    workbook.sourceSheetCount = snapshot.sourceSheetCount
    parentPort.postMessage({ kind: "success", workbook })
  } catch (error) {
    parentPort.postMessage({ kind: "parse", code: error?.code })
  } finally {
    snapshot?.close()
  }
})
