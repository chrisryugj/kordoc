import type { Worker } from "node:worker_threads"

export const chartBatch = Symbol("chartBatch")
export interface ChartBatchOptions { [chartBatch]?: ChartLayoutBatch }

export class ChartLayoutBatch {
  private idle?: Worker
  private closed = false

  take(): Worker | undefined {
    const worker = this.idle
    this.idle = undefined
    worker?.off("error", this.discard)
    worker?.off("exit", this.discard)
    return worker
  }

  release(worker: Worker): void {
    if (this.closed || this.idle) {
      void worker.terminate()
      return
    }
    this.idle = worker
    worker.once("error", this.discard)
    worker.once("exit", this.discard)
  }

  private discard = (): void => {
    void this.take()?.terminate()
  }

  close(): void {
    this.closed = true
    this.discard()
  }
}
