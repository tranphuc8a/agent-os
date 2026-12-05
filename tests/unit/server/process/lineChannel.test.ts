import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { LineChannel } from "../../../../src/server/infrastructure/process/lineChannel.js";

const tick = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function collectAll(channel: LineChannel): Promise<string[]> {
  const texts: string[] = [];
  for await (const line of channel) texts.push(line.text);
  return texts;
}

describe("LineChannel", () => {
  it("delivers lines in order and ends with the pipe, including the unterminated tail", async () => {
    const source = new PassThrough();
    const channel = new LineChannel(source);
    source.write("a\nb");
    source.write("c\nd");
    source.end();
    expect(await collectAll(channel)).toEqual(["a", "bc", "d"]);
    await channel.closed;
    expect(channel.stats.ended).toBe(true);
  });

  it("pauses the pipe when the buffer budget is full and resumes as the consumer catches up", async () => {
    const source = new PassThrough({ highWaterMark: 1024 });
    const channel = new LineChannel(source, { maxLineBytes: 128, maxBufferedBytes: 4096 });
    let written = 0;
    const writeMore = (): void => {
      while (written < 2000) {
        const ok = source.write(`${"x".repeat(100)}\n`);
        written += 1;
        if (!ok) {
          source.once("drain", writeMore);
          return;
        }
      }
      source.end();
    };
    writeMore();
    await tick(100);
    expect(written).toBeLessThan(2000);
    expect(channel.stats.peakBufferedBytes).toBeLessThan(4096 + 2048);

    const lines = await collectAll(channel);
    expect(lines).toHaveLength(2000);
    expect(channel.stats.peakBufferedBytes).toBeLessThan(4096 + 2048);
  });

  it("allows only one consumer", () => {
    const channel = new LineChannel(new PassThrough());
    channel[Symbol.asyncIterator]();
    expect(() => channel[Symbol.asyncIterator]()).toThrow(/single consumer/);
  });

  it("onLine drains continuously", async () => {
    const source = new PassThrough();
    const channel = new LineChannel(source);
    const seen: string[] = [];
    channel.onLine((line) => {
      seen.push(line.text);
      if (line.text === "boom") throw new Error("listener failure is ignored");
    });
    source.write("boom\nok\n");
    source.end();
    await channel.closed;
    await tick();
    expect(seen).toEqual(["boom", "ok"]);
  });

  it("keeps draining and drops lines after the consumer stops early", async () => {
    const source = new PassThrough();
    const channel = new LineChannel(source, { maxLineBytes: 64, maxBufferedBytes: 256 });
    source.write("first\n");
    for await (const line of channel) {
      expect(line.text).toBe("first");
      break;
    }
    for (let index = 0; index < 500; index += 1) source.write(`${"z".repeat(50)}\n`);
    source.end();
    await channel.closed;
    expect(channel.stats.droppedLines).toBe(500);
    expect(channel.stats.bufferedBytes).toBe(0);
  });

  it("destroys a pipe that stays open after the producer exited", async () => {
    const source = new PassThrough();
    const channel = new LineChannel(source);
    source.write("tail-without-newline");
    channel.producerExited(30);
    await channel.closed;
    expect(source.destroyed).toBe(true);
    expect(await collectAll(channel)).toEqual(["tail-without-newline"]);
  });

  it("does not cut off a consumer that is slow because of backpressure", async () => {
    const source = new PassThrough();
    const channel = new LineChannel(source, { maxLineBytes: 64, maxBufferedBytes: 256 });
    for (let index = 0; index < 20; index += 1) source.write(`${"q".repeat(60)}\n`);
    await tick();
    channel.producerExited(10);
    await tick(80);
    expect(source.destroyed).toBe(false);
    source.end();
    expect((await collectAll(channel)).length).toBe(20);
  });

  it("rejects a buffer budget smaller than one line", () => {
    expect(() => new LineChannel(new PassThrough(), { maxLineBytes: 100, maxBufferedBytes: 10 })).toThrow(
      RangeError,
    );
  });
});
