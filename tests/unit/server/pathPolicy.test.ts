import { describe, expect, it } from "vitest";
import { createPathPolicy } from "../../../src/server/domain/projects/pathPolicy.js";

const win = createPathPolicy("win32");
const posix = createPathPolicy("linux");

describe("win32 path policy (pure path.win32, runs on any OS)", () => {
  it("classifies drive-absolute paths with either separator as absolute", () => {
    expect(win.classify("C:\\work\\demo")).toBe("absolute");
    expect(win.classify("c:/work/demo")).toBe("absolute");
    expect(win.classify("D:\\")).toBe("absolute");
  });

  it("rejects UNC, device and extended-length paths as unsupported forms", () => {
    for (const input of ["\\\\server\\share\\x", "//server/share/x", "\\\\?\\C:\\x", "\\\\.\\PhysicalDrive0", "\\\\?\\UNC\\s\\x"]) {
      expect(win.classify(input)).toBe("unsupported_form");
    }
  });

  it("rejects drive-less rooted and drive-relative paths", () => {
    expect(win.classify("\\work")).toBe("unsupported_form");
    expect(win.classify("/work")).toBe("unsupported_form");
    expect(win.classify("C:work")).toBe("unsupported_form");
  });

  it("rejects reserved device names and alternate data streams, even in relative requests", () => {
    expect(win.classify("C:\\ws\\NUL")).toBe("unsupported_form");
    expect(win.classify("C:\\ws\\com1.txt")).toBe("unsupported_form");
    expect(win.classify("src\\file.txt:hidden")).toBe("unsupported_form");
    expect(win.classify("C:\\ws\\a*b")).toBe("unsupported_form");
  });

  it("rejects aliasing trailing dots/spaces and control characters as malformed", () => {
    expect(win.classify("C:\\ws\\dir.")).toBe("malformed");
    expect(win.classify("C:\\ws\\dir ")).toBe("malformed");
    expect(win.classify("C:\\ws\\a\u0000b")).toBe("malformed");
    expect(win.classify("C:\\ws\\..\\x")).toBe("absolute");
  });

  it("treats other plain paths as relative", () => {
    expect(win.classify("src\\a.txt")).toBe("relative");
    expect(win.classify("..\\other")).toBe("relative");
  });

  it("compares case-insensitively and ignores trailing separators", () => {
    expect(win.equal("C:\\Work\\Demo", "c:\\work\\demo\\")).toBe(true);
    expect(win.equal("C:/Work/Demo", "c:\\work\\demo")).toBe(true);
    expect(win.equal("C:\\Work\\Demo", "C:\\Work\\Other")).toBe(false);
  });

  it("isInside: same root and descendants only, case-insensitive", () => {
    expect(win.isInside("C:\\ws", "C:\\ws")).toBe(true);
    expect(win.isInside("C:\\ws", "c:\\WS\\src\\a.txt")).toBe(true);
    expect(win.isInside("C:\\ws", "C:\\ws2")).toBe(false);
    expect(win.isInside("C:\\ws", "C:\\ws-evil\\a")).toBe(false);
    expect(win.isInside("C:\\ws", "C:\\")).toBe(false);
  });

  it("isInside: a different drive is never inside", () => {
    expect(win.isInside("C:\\ws", "D:\\ws\\a")).toBe(false);
    expect(win.isInside("C:\\", "D:\\a")).toBe(false);
    expect(win.isInside("C:\\", "C:\\a\\b")).toBe(true);
  });

  it("splits on both separators and finds the root", () => {
    expect(win.rootOf("C:\\a\\b")).toBe("C:\\");
    expect(win.split("a\\b/c\\\\d")).toEqual(["a", "b", "c", "d"]);
  });
});

describe("posix path policy", () => {
  it("classifies absolute, relative and malformed paths", () => {
    expect(posix.classify("/work/demo")).toBe("absolute");
    expect(posix.classify("work/demo")).toBe("relative");
    expect(posix.classify("/a\u0000b")).toBe("malformed");
    expect(posix.classify("C:\\work")).toBe("relative");
  });

  it("is case-sensitive", () => {
    expect(posix.equal("/Work/demo", "/work/demo")).toBe(false);
    expect(posix.isInside("/ws", "/WS/a")).toBe(false);
  });

  it("isInside: prefix lookalikes are outside", () => {
    expect(posix.isInside("/ws", "/ws")).toBe(true);
    expect(posix.isInside("/ws", "/ws/a/b")).toBe(true);
    expect(posix.isInside("/ws", "/ws2")).toBe(false);
    expect(posix.isInside("/ws", "/")).toBe(false);
    expect(posix.isInside("/", "/anything")).toBe(true);
  });

  it("ignores trailing separators and duplicate slashes", () => {
    expect(posix.equal("/ws/", "/ws")).toBe(true);
    expect(posix.equal("/ws//a", "/ws/a")).toBe(true);
  });
});
