import { threadId } from "node:worker_threads"

export default async function init() { return {} }

export class HwpDocument {
  constructor(bytes) {
    this.action = new TextDecoder().decode(bytes)
  }

  pageCount() {
    if (this.action === "hang") for (;;) {}
    if (this.action === "error") throw new Error("layout failed")
    return threadId
  }

  free() {
    if (this.action === "leak") throw new Error("free failed")
  }
}
