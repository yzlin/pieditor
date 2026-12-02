import { describe, expect, it } from "bun:test";

import { formatAtRef, rexInsertedTextToRefs, splitShellWords } from "./rex-path-browser";

describe("splitShellWords", () => {
  it("unescapes the shell-escaped form Rex types", () => {
    expect(splitShellWords("dir\\ with\\ space/")).toEqual(["dir with space/"]);
    expect(splitShellWords("a.txt  'b c.txt' \"d e\"")).toEqual(["a.txt", "b c.txt", "d e"]);
  });

  it("rejects unbalanced quotes and trailing backslashes", () => {
    expect(splitShellWords("'open")).toBeNull();
    expect(splitShellWords("trail\\")).toBeNull();
  });
});

describe("rexInsertedTextToRefs", () => {
  const exists = (path: string) => ["plain.txt", "dir with space/", "~/notes.md"].includes(path);

  it("turns Rex paths into Pi @ refs, quoting whitespace like Pi autocomplete", () => {
    expect(rexInsertedTextToRefs("plain.txt", exists)).toBe("@plain.txt");
    expect(rexInsertedTextToRefs("dir\\ with\\ space/", exists)).toBe('@"dir with space/"');
    expect(rexInsertedTextToRefs("plain.txt ~/notes.md", exists)).toBe("@plain.txt @~/notes.md");
  });

  it("keeps the native paste for text that is not existing paths", () => {
    expect(rexInsertedTextToRefs("missing.txt", exists)).toBeNull();
    expect(rexInsertedTextToRefs("plain.txt\nmore", exists)).toBeNull();
    expect(rexInsertedTextToRefs("", exists)).toBeNull();
  });

  it("checks real paths relative to the working directory by default", () => {
    expect(rexInsertedTextToRefs("package.json src/")).toBe("@package.json @src/");
  });
});

describe("formatAtRef", () => {
  it("quotes only paths with whitespace", () => {
    expect(formatAtRef("src/a.ts")).toBe("@src/a.ts");
    expect(formatAtRef("a b")).toBe('@"a b"');
  });
});
