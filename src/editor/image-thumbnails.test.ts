import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getPngDimensions, setCapabilities } from "@earendil-works/pi-tui";
import photon from "@silvia-odwyer/photon-node";

import { findImagePaths, ImageThumbnailStrip, planThumbnailLayout } from "./image-thumbnails";

const CELL = { widthPx: 9, heightPx: 18 };

function writePng(path: string, width: number, height: number): void {
  const rgba = new Uint8Array(width * height * 4).fill(200);
  const image = new photon.PhotonImage(rgba, width, height);
  writeFileSync(path, image.get_bytes());
  image.free();
}

describe("findImagePaths", () => {
  const exists = new Set([
    "/tmp/pi-clipboard-1.png",
    "/Users/me/My Shots/a b.jpg",
    "shots/c.webp",
    "/tmp/x.txt",
  ]);
  const resolveFile = (path: string) => (exists.has(path) ? path : null);

  it("finds pasted, dropped, quoted, escaped, and @ image paths in draft order", () => {
    const text = [
      "compare /tmp/pi-clipboard-1.png",
      "with /Users/me/My\\ Shots/a\\ b.jpg and @shots/c.webp",
      'and again @"/Users/me/My Shots/a b.jpg"',
    ].join("\n");
    expect(findImagePaths(text, resolveFile)).toEqual([
      "/tmp/pi-clipboard-1.png",
      "/Users/me/My Shots/a b.jpg",
      "shots/c.webp",
    ]);
  });

  it("finds comma-separated escaped paths", () => {
    const files = ["/T/My Shots/a (2).png", "/T/My Shots/b (2).png", "/T/My Shots/c (2).png"];
    const text = files.map((file) => file.replace(/([ ()])/g, "\\$1")).join(", ");
    expect(findImagePaths(`${text}.`, (path) => (files.includes(path) ? path : null))).toEqual(
      files,
    );
  });

  it("ignores non-image files and paths that do not exist", () => {
    expect(findImagePaths("@/tmp/x.txt /tmp/missing.png", resolveFile)).toEqual([]);
  });
});

describe("planThumbnailLayout", () => {
  it("returns no layout without images or on very small terminals", () => {
    expect(planThumbnailLayout(0, 120, 40, CELL)).toBeNull();
    expect(planThumbnailLayout(2, 3, 40, CELL)).toBeNull();
    expect(planThumbnailLayout(2, 80, 8, CELL)).toBeNull();
  });

  it("uses large tiles in one strip on a wide terminal", () => {
    expect(planThumbnailLayout(3, 160, 50, CELL)).toEqual({
      indent: 2,
      tileColumns: 8,
      tileRows: 4,
      strips: [3],
      hidden: 0,
    });
  });

  it("shrinks tiles and wraps into a second strip on a narrow phone-sized terminal", () => {
    const layout = planThumbnailLayout(8, 44, 40, CELL);
    expect(layout).toEqual({ indent: 2, tileColumns: 6, tileRows: 3, strips: [6, 2], hidden: 0 });
    // Indent, six tiles, five gaps: the strip leaves the last column free.
    expect(2 + 6 * 6 + 5).toBe(43);
  });

  it("keeps one short strip and counts overflow on a short terminal", () => {
    expect(planThumbnailLayout(9, 44, 18, CELL)).toEqual({
      indent: 2,
      tileColumns: 4,
      tileRows: 2,
      strips: [8],
      hidden: 1,
    });
  });

  it("never makes a tile wider than the available width", () => {
    const layout = planThumbnailLayout(1, 6, 40, CELL);
    expect(layout?.tileColumns).toBe(5);
    expect(layout?.indent).toBe(0);
  });
});

describe("ImageThumbnailStrip", () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "pieditor-thumbs-"));
    writePng(join(dir, "wide.png"), 400, 100);
    writePng(join(dir, "tall.png"), 50, 300);
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    setCapabilities({ images: null, trueColor: false, hyperlinks: false });
  });

  it("renders nothing when the terminal has no Kitty graphics", () => {
    setCapabilities({ images: "iterm2", trueColor: true, hyperlinks: false });
    const strip = new ImageThumbnailStrip({ onReady: () => undefined, muted: (text) => text });
    expect(strip.render([join(dir, "wide.png")], 80, 40)).toEqual([]);
  });

  it("reserves rows first, then draws one Kitty strip image of the planned size", async () => {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
    const files = [join(dir, "wide.png"), join(dir, "tall.png")];
    let ready: () => void = () => undefined;
    const readyPromise = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const strip = new ImageThumbnailStrip({ onReady: () => ready(), muted: (text) => text });

    expect(strip.render(files, 80, 40)).toEqual(["", "", "", ""]);
    await readyPromise;
    const lines = strip.render(files, 80, 40);

    expect(lines).toHaveLength(4);
    expect(lines.slice(1)).toEqual(["", "", ""]);
    const first = lines[0] ?? "";
    expect(first.startsWith("  \x1b_G")).toBe(true);
    expect(first).toMatch(/c=17,r=4,i=\d+/);
    const payload = first.slice(first.indexOf(";") + 1, first.lastIndexOf("\x1b\\"));
    // Two 8×4-cell tiles plus a one-cell gap, at 9×18 px cells.
    expect(getPngDimensions(payload)).toEqual({ widthPx: 153, heightPx: 72 });
  });
});
