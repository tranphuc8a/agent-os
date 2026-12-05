export type OutputLine = {
  readonly text: string;
  /** True when the line exceeded the limit and only its beginning was kept. */
  readonly truncated: boolean;
  /** Original size of the line in bytes (excluding the line terminator), including dropped bytes. */
  readonly bytes: number;
};

export const DEFAULT_MAX_LINE_BYTES = 1024 * 1024;

/** Chunks shorter than this are gathered and merged in runs, so a child writing one byte at a time cannot pile up millions of Buffer objects. */
const TINY_CHUNK_BYTES = 256;
const TINY_RUN_LENGTH = 128;

const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

function isContinuationByte(byte: number): boolean {
  return (byte & 0xc0) === 0x80;
}

function expectedSequenceLength(lead: number): number {
  if (lead >= 0xf0 && lead <= 0xf4) return 4;
  if (lead >= 0xe0) return 3;
  if (lead >= 0xc2) return 2;
  return 1;
}

/** Drops a multi-byte UTF-8 sequence that was cut in half by truncation. */
export function trimIncompleteUtf8(bytes: Buffer): Buffer {
  const length = bytes.length;
  for (let back = 1; back <= Math.min(3, length); back += 1) {
    const byte = bytes[length - back];
    if (byte === undefined) break;
    if (isContinuationByte(byte)) continue;
    return expectedSequenceLength(byte) > back ? bytes.subarray(0, length - back) : bytes;
  }
  return bytes;
}

/**
 * Splits a byte stream into lines. Operates on bytes so a UTF-8 character split across chunks
 * is never decoded early, keeps at most `maxLineBytes` per line and never buffers more than that.
 */
export class LineSplitter {
  private readonly maxLineBytes: number;
  private parts: Buffer[] = [];
  private tiny: Buffer[] = [];
  private keptBytes = 0;
  private totalBytes = 0;
  private truncated = false;
  private hasPending = false;

  constructor(maxLineBytes: number = DEFAULT_MAX_LINE_BYTES) {
    if (!Number.isSafeInteger(maxLineBytes) || maxLineBytes < 1) {
      throw new RangeError("maxLineBytes must be a positive integer");
    }
    this.maxLineBytes = maxLineBytes;
  }

  push(chunk: Uint8Array): OutputLine[] {
    const buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const lines: OutputLine[] = [];
    let position = 0;
    while (position <= buffer.length) {
      const newlineIndex = buffer.indexOf(NEWLINE, position);
      const end = newlineIndex === -1 ? buffer.length : newlineIndex;
      if (end > position || newlineIndex !== -1) this.append(buffer.subarray(position, end));
      if (newlineIndex === -1) break;
      lines.push(this.finishLine());
      position = newlineIndex + 1;
    }
    return lines;
  }

  /** Emits the trailing line that has no terminator, if any bytes are pending. */
  flush(): OutputLine[] {
    return this.hasPending ? [this.finishLine()] : [];
  }

  private append(segment: Buffer): void {
    this.hasPending = true;
    this.totalBytes += segment.length;
    const room = this.maxLineBytes - this.keptBytes;
    if (room <= 0) {
      if (segment.length > 0) this.truncated = true;
      return;
    }
    const kept = segment.length > room ? segment.subarray(0, room) : segment;
    if (segment.length > room) this.truncated = true;
    if (kept.length < TINY_CHUNK_BYTES) {
      this.tiny.push(Buffer.from(kept));
      if (this.tiny.length >= TINY_RUN_LENGTH) this.flushTiny();
    } else {
      this.flushTiny();
      this.parts.push(Buffer.from(kept));
    }
    this.keptBytes += kept.length;
  }

  private flushTiny(): void {
    if (this.tiny.length === 0) return;
    this.parts.push(Buffer.concat(this.tiny));
    this.tiny = [];
  }

  /** Buffer objects held for the line being read (diagnostics and tests). */
  get pendingBufferCount(): number {
    return this.parts.length + this.tiny.length;
  }

  private finishLine(): OutputLine {
    this.flushTiny();
    let bytes: Buffer = Buffer.concat(this.parts, this.keptBytes);
    const truncated = this.truncated;
    const total = this.totalBytes;
    this.parts = [];
    this.keptBytes = 0;
    this.totalBytes = 0;
    this.truncated = false;
    this.hasPending = false;
    if (truncated) {
      bytes = trimIncompleteUtf8(bytes);
    } else if (bytes.length > 0 && bytes[bytes.length - 1] === CARRIAGE_RETURN) {
      bytes = bytes.subarray(0, bytes.length - 1);
    }
    return { text: bytes.toString("utf8"), truncated, bytes: total };
  }
}
