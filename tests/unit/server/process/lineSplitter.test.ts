import { describe, expect, it } from "vitest";
import {
  LineSplitter,
  trimIncompleteUtf8,
} from "../../../../src/server/infrastructure/process/lineSplitter.js";

const bytes = (text: string): Buffer => Buffer.from(text, "utf8");

describe("LineSplitter", () => {
  it("splits lines across arbitrary chunk boundaries", () => {
    const splitter = new LineSplitter();
    expect(splitter.push(bytes("one\ntw"))).toEqual([{ text: "one", truncated: false, bytes: 3 }]);
    expect(splitter.push(bytes("o\n\nthree\n")).map((line) => line.text)).toEqual(["two", "", "three"]);
    expect(splitter.flush()).toEqual([]);
  });

  it("emits the final line that has no newline on flush", () => {
    const splitter = new LineSplitter();
    expect(splitter.push(bytes("a\nlast"))).toHaveLength(1);
    expect(splitter.flush()).toEqual([{ text: "last", truncated: false, bytes: 4 }]);
    expect(splitter.flush()).toEqual([]);
  });

  it("strips a carriage return before the newline", () => {
    const splitter = new LineSplitter();
    expect(splitter.push(bytes("windows\r\n")).map((line) => line.text)).toEqual(["windows"]);
  });

  it("decodes multi-byte characters split across chunks", () => {
    const encoded = bytes("chào — 日本語 ✓\n");
    const splitter = new LineSplitter();
    const lines = [];
    for (let index = 0; index < encoded.length; index += 1) {
      lines.push(...splitter.push(encoded.subarray(index, index + 1)));
    }
    expect(lines).toEqual([{ text: "chào — 日本語 ✓", truncated: false, bytes: encoded.length - 1 }]);
  });

  it("truncates an oversized line, keeps the original size and does not hang", () => {
    const splitter = new LineSplitter(8);
    const lines = splitter.push(bytes(`${"a".repeat(100)}\nnext\n`));
    expect(lines).toEqual([
      { text: "aaaaaaaa", truncated: true, bytes: 100 },
      { text: "next", truncated: false, bytes: 4 },
    ]);
  });

  it("truncates a line that spans many chunks without retaining the excess", () => {
    const splitter = new LineSplitter(4);
    for (let index = 0; index < 50; index += 1) expect(splitter.push(bytes("zzzz"))).toEqual([]);
    expect(splitter.push(bytes("\n"))).toEqual([{ text: "zzzz", truncated: true, bytes: 200 }]);
  });

  it("never leaves half of a multi-byte character when truncating", () => {
    const splitter = new LineSplitter(4);
    const [line] = splitter.push(bytes("aa日本\n"));
    expect(line).toEqual({ text: "aa", truncated: true, bytes: 8 });
  });

  it("truncates an unterminated oversized final line", () => {
    const splitter = new LineSplitter(3);
    splitter.push(bytes("abcdef"));
    expect(splitter.flush()).toEqual([{ text: "abc", truncated: true, bytes: 6 }]);
  });

  it("rejects invalid limits", () => {
    expect(() => new LineSplitter(0)).toThrow(RangeError);
    expect(() => new LineSplitter(1.5)).toThrow(RangeError);
  });
});

describe("trimIncompleteUtf8", () => {
  it("keeps complete sequences and drops partial ones", () => {
    expect(trimIncompleteUtf8(bytes("日")).toString()).toBe("日");
    expect(trimIncompleteUtf8(bytes("日").subarray(0, 2)).length).toBe(0);
    expect(trimIncompleteUtf8(bytes("a日").subarray(0, 3)).toString()).toBe("a");
    expect(trimIncompleteUtf8(bytes("abc")).toString()).toBe("abc");
  });
});

describe("LineSplitter with many tiny chunks", () => {
  it("merges them in runs instead of holding one Buffer per chunk", () => {
    const splitter = new LineSplitter(1024 * 1024);
    const one = Buffer.from("a");
    for (let index = 0; index < 100_000; index += 1) splitter.push(one);
    expect(splitter.pendingBufferCount).toBeLessThan(1000);
    const [line] = splitter.push(Buffer.from("\n"));
    expect(line?.bytes).toBe(100_000);
    expect(line?.text).toBe("a".repeat(100_000));
    expect(splitter.pendingBufferCount).toBe(0);
  });

  it("keeps the order of tiny and large chunks and still honours the limit", () => {
    const splitter = new LineSplitter(1000);
    splitter.push(Buffer.from("ab"));
    splitter.push(Buffer.from("c".repeat(500)));
    splitter.push(Buffer.from("d"));
    splitter.push(Buffer.from("e".repeat(600)));
    const [line] = splitter.push(Buffer.from("\n"));
    expect(line?.truncated).toBe(true);
    expect(line?.text).toBe(`abc${"c".repeat(499)}d${"e".repeat(499)}`.slice(0, 1000));
    expect(line?.bytes).toBe(2 + 500 + 1 + 600);
  });
});

