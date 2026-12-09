import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getPngDimensions, setCapabilities } from "@earendil-works/pi-tui";
import photon from "@silvia-odwyer/photon-node";

import {
  findImagePaths,
  ImageThumbnailStrip,
  planThumbnailLayout,
  readExifOrientation,
} from "./image-thumbnails";

const CELL = { widthPx: 9, heightPx: 18 };

function writePng(path: string, width: number, height: number, value = 200): void {
  const rgba = new Uint8Array(width * height * 4).fill(value);
  const image = new photon.PhotonImage(rgba, width, height);
  writeFileSync(path, image.get_bytes());
  image.free();
}

/** A JPEG whose APP1 segment carries the given EXIF orientation (big-endian TIFF). */
function jpegWithOrientation(width: number, height: number, orientation: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4).fill(200);
  const image = new photon.PhotonImage(rgba, width, height);
  const jpeg = image.get_bytes_jpeg(90);
  image.free();
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1];
  const exif = [...tiff, 0, orientation, 0, 0, 0, 0, 0, 0];
  const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...exif];
  const length = payload.length + 2;
  const app1 = [0xff, 0xe1, length >> 8, length & 0xff, ...payload];
  return new Uint8Array([...jpeg.subarray(0, 2), ...app1, ...jpeg.subarray(2)]);
}

/** Decodes the PNG payload of a Kitty image line into raw RGBA. */
function decodeStrip(line: string): { width: number; rgba: Uint8Array } {
  const payload = line.slice(line.indexOf(";") + 1, line.lastIndexOf("\x1b\\"));
  const image = photon.PhotonImage.new_from_base64(payload);
  const result = { width: image.get_width(), rgba: image.get_raw_pixels() };
  image.free();
  return result;
}

async function renderReady(files: string[], width: number, rows: number): Promise<string[]> {
  let ready: () => void = () => undefined;
  const readyPromise = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const strip = new ImageThumbnailStrip({ onReady: () => ready(), muted: (text) => text });
  strip.render(files, width, rows);
  await readyPromise;
  return strip.render(files, width, rows);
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

describe("readExifOrientation", () => {
  it("reads the orientation of a JPEG and treats other bytes as upright", () => {
    expect(readExifOrientation(jpegWithOrientation(4, 2, 6))).toBe(6);
    expect(readExifOrientation(jpegWithOrientation(4, 2, 8))).toBe(8);
    expect(readExifOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(1);
    expect(readExifOrientation(new Uint8Array([0xff, 0xd8]))).toBe(1);
  });
});

describe("ImageThumbnailStrip", () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "pieditor-thumbs-"));
    writePng(join(dir, "wide.png"), 400, 100);
    writePng(join(dir, "tall.png"), 50, 300);
    writeFileSync(join(dir, "upright.jpg"), jpegWithOrientation(400, 100, 1));
    writeFileSync(join(dir, "rotated.jpg"), jpegWithOrientation(400, 100, 6));
    writeFileSync(join(dir, "broken.png"), "not an image");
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

  it("turns a photo upright by its EXIF orientation before fitting it into its tile", async () => {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
    // Two 72×72 px tiles (8×4 cells at 9×18 px) and a 9 px gap; sample near the top center of each.
    const lines = await renderReady([join(dir, "upright.jpg"), join(dir, "rotated.jpg")], 80, 40);
    const { width, rgba } = decodeStrip(lines[0] ?? "");
    const red = (x: number, y: number) => rgba[(y * width + x) * 4] ?? 0;
    // The 4:1 upright photo is a 72×18 band in the middle: the top shows the card.
    expect(red(36, 5)).toBe(48);
    // Turned upright, the photo is an 18×72 column that reaches the top.
    expect(red(81 + 36, 5)).toBeGreaterThan(150);
  });

  it("keeps an empty card for an undecodable file and still draws its neighbours", async () => {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
    const lines = await renderReady([join(dir, "broken.png"), join(dir, "wide.png")], 80, 40);
    const { width, rgba } = decodeStrip(lines[0] ?? "");
    const red = (x: number, y: number) => rgba[(y * width + x) * 4] ?? 0;
    expect(red(36, 36)).toBe(48);
    // `writePng` fills alpha with 200 too, so the image blends over the card: 200·α + 48·(1−α).
    expect(red(81 + 36, 36)).toBe(167);
  });

  it("keeps the newest request's tiles cached when an older build is replaced mid-way", async () => {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
    const many = [1, 2, 3, 4, 5].map((index) => join(dir, `race-${index}.png`));
    // A whole-second mtime survives being set again exactly; the tile cache keys on it.
    const pinnedTime = 1_700_000_000;
    for (const file of many) {
      writePng(file, 400, 400, 255);
      utimesSync(file, pinnedTime, pinnedTime);
    }
    const [first = ""] = many;
    // Load the codecs first so the next build is really running when it is replaced.
    await renderReady([first], 80, 40);

    let ready: () => void = () => undefined;
    const strip = new ImageThumbnailStrip({ onReady: () => ready(), muted: (text) => text });
    const readyPromise = new Promise<void>((resolve) => {
      ready = resolve;
    });
    strip.render(many, 80, 40);
    // Let the five-image build start decoding, then replace it with a smaller tile size.
    await new Promise((resolve) => setImmediate(resolve));
    strip.render([first], 80, 15);
    await readyPromise;
    // Give the replaced build time to finish, if it still runs.
    await new Promise((resolve) => setTimeout(resolve, 200));

    // New, fully transparent pixels under the same mtime: a cached tile still shows the old ones.
    writePng(first, 400, 400, 0);
    utimesSync(first, pinnedTime, pinnedTime);
    const next = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const files = [first, join(dir, "wide.png")];
    strip.render(files, 80, 15);
    await next;
    const { width, rgba } = decodeStrip(strip.render(files, 80, 15)[0] ?? "");
    // Tiles are 36×36 px at 15 rows (4×2 cells); sample the first tile's center.
    expect(rgba[(18 * width + 18) * 4]).toBe(255);
  });
});
