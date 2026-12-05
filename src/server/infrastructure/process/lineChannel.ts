import type { Readable } from "node:stream";
import { DEFAULT_MAX_LINE_BYTES, LineSplitter, type OutputLine } from "./lineSplitter.js";

export const DEFAULT_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

const LINE_OVERHEAD_BYTES = 64;

export type LineChannelOptions = {
  readonly maxLineBytes?: number;
  /** Soft cap on bytes queued for the consumer; reading from the pipe pauses beyond it. */
  readonly maxBufferedBytes?: number;
};

export type LineChannelStats = {
  readonly bufferedBytes: number;
  readonly peakBufferedBytes: number;
  readonly totalLines: number;
  readonly truncatedLines: number;
  readonly droppedLines: number;
  readonly ended: boolean;
};

type Waiter = (result: IteratorResult<OutputLine>) => void;

/**
 * Pull-based view of a child's output pipe: lines are queued up to a byte budget, then the pipe
 * is paused so the child blocks on write instead of growing our memory. Single consumer.
 */
export class LineChannel implements AsyncIterable<OutputLine> {
  private readonly source: Readable;
  private readonly splitter: LineSplitter;
  private readonly maxBufferedBytes: number;
  private readonly queue: { line: OutputLine; size: number }[] = [];
  private waiter: Waiter | undefined;
  private bufferedBytes = 0;
  private peakBufferedBytes = 0;
  private totalLines = 0;
  private truncatedLines = 0;
  private droppedLines = 0;
  private ended = false;
  private pausedForBackpressure = false;
  private discarding = false;
  private consumerAttached = false;
  private drainTimer: NodeJS.Timeout | undefined;
  private readonly endedPromise: Promise<void>;
  private resolveEnded!: () => void;

  constructor(source: Readable, options: LineChannelOptions = {}) {
    const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
    this.maxBufferedBytes = options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
    if (!Number.isSafeInteger(this.maxBufferedBytes) || this.maxBufferedBytes < maxLineBytes) {
      throw new RangeError("maxBufferedBytes must be an integer >= maxLineBytes");
    }
    this.source = source;
    this.splitter = new LineSplitter(maxLineBytes);
    this.endedPromise = new Promise<void>((resolve) => {
      this.resolveEnded = resolve;
    });
    source.on("data", (chunk: Buffer | string) => this.handleData(chunk));
    source.once("end", () => this.finish());
    source.once("close", () => this.finish());
    source.on("error", () => this.finish());
  }

  /** Resolves once the pipe is closed and the final partial line has been queued. */
  get closed(): Promise<void> {
    return this.endedPromise;
  }

  get stats(): LineChannelStats {
    return {
      bufferedBytes: this.bufferedBytes,
      peakBufferedBytes: this.peakBufferedBytes,
      totalLines: this.totalLines,
      truncatedLines: this.truncatedLines,
      droppedLines: this.droppedLines,
      ended: this.ended,
    };
  }

  [Symbol.asyncIterator](): AsyncIterator<OutputLine> {
    if (this.consumerAttached) throw new Error("LineChannel supports a single consumer");
    this.consumerAttached = true;
    return {
      next: () => this.next(),
      return: () => {
        this.startDiscarding();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }

  /** Push-style consumer. The listener must not throw; errors it throws are ignored. */
  onLine(listener: (line: OutputLine) => void): () => void {
    const iterator = this[Symbol.asyncIterator]();
    void (async () => {
      for (;;) {
        const result = await iterator.next();
        if (result.done === true) return;
        try {
          listener(result.value);
        } catch {
          // A faulty listener must never stall the reader.
        }
      }
    })();
    return () => {
      void iterator.return?.();
    };
  }

  /**
   * Called when the child exited: if the pipe is still open after `graceMs` (a grandchild may hold
   * it) it is destroyed. A pipe paused by backpressure is left alone until the consumer catches up.
   */
  producerExited(graceMs: number): void {
    if (this.ended || this.drainTimer !== undefined) return;
    const arm = (): void => {
      this.drainTimer = setTimeout(() => {
        this.drainTimer = undefined;
        if (this.ended) return;
        if (this.pausedForBackpressure) {
          arm();
          return;
        }
        this.source.destroy();
        this.finish();
      }, graceMs);
      this.drainTimer.unref();
    };
    arm();
  }

  destroy(): void {
    if (!this.ended) this.source.destroy();
    this.finish();
  }

  private handleData(chunk: Buffer | string): void {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    this.enqueue(this.splitter.push(bytes));
  }

  private enqueue(lines: OutputLine[]): void {
    for (const line of lines) {
      this.totalLines += 1;
      if (line.truncated) this.truncatedLines += 1;
      if (this.discarding) {
        this.droppedLines += 1;
        continue;
      }
      if (this.waiter !== undefined) {
        const waiter = this.waiter;
        this.waiter = undefined;
        waiter({ value: line, done: false });
        continue;
      }
      const size = Math.min(line.bytes, this.maxBufferedBytes) + LINE_OVERHEAD_BYTES;
      this.queue.push({ line, size });
      this.bufferedBytes += size;
      this.peakBufferedBytes = Math.max(this.peakBufferedBytes, this.bufferedBytes);
    }
    if (!this.ended && this.bufferedBytes >= this.maxBufferedBytes && !this.pausedForBackpressure) {
      this.pausedForBackpressure = true;
      this.source.pause();
    }
  }

  private next(): Promise<IteratorResult<OutputLine>> {
    const item = this.queue.shift();
    if (item !== undefined) {
      this.bufferedBytes -= item.size;
      this.resumeIfRelieved();
      return Promise.resolve({ value: item.line, done: false });
    }
    if (this.ended || this.discarding) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => {
      this.waiter = resolve;
    });
  }

  private resumeIfRelieved(): void {
    if (this.pausedForBackpressure && this.bufferedBytes <= this.maxBufferedBytes / 2) {
      this.pausedForBackpressure = false;
      if (!this.ended) this.source.resume();
    }
  }

  private startDiscarding(): void {
    this.discarding = true;
    this.droppedLines += this.queue.length;
    this.queue.length = 0;
    this.bufferedBytes = 0;
    this.pausedForBackpressure = false;
    if (!this.ended) this.source.resume();
    this.wakeWaiterIfDone();
  }

  private finish(): void {
    if (this.ended) return;
    this.enqueue(this.splitter.flush());
    this.ended = true;
    this.pausedForBackpressure = false;
    if (this.drainTimer !== undefined) {
      clearTimeout(this.drainTimer);
      this.drainTimer = undefined;
    }
    this.source.removeAllListeners("data");
    this.wakeWaiterIfDone();
    this.resolveEnded();
  }

  private wakeWaiterIfDone(): void {
    if ((this.ended || this.discarding) && this.waiter !== undefined && this.queue.length === 0) {
      const waiter = this.waiter;
      this.waiter = undefined;
      waiter({ value: undefined, done: true });
    }
  }
}
