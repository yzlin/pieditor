import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

import { compileImages, openImageJob } from "@earendil-works/pi-images";
import {
  allocateImageId,
  type CellDimensions,
  getCapabilities,
  getCellDimensions,
  renderImage,
} from "@earendil-works/pi-tui";

type Photon = typeof import("@silvia-odwyer/photon-node");

/** Photon composes and encodes the strip; pi-images decodes and fits each source image. */
interface ThumbnailCodecs {
  photon: Photon;
  images: WebAssembly.Module;
}

const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|bmp)$/i;
/** `@"…"`, `"…"`, `'…'`, or a bare token with backslash-escaped characters. */
const PATH_TOKEN = /@?"([^"\n]+)"|@?'([^'\n]+)'|@?((?:\\.|[^\s"'\\])+)/g;
/** Unescaped punctuation that ends a bare token in prose or lists, e.g. `a.png, b.png`. */
const TRAILING_PUNCTUATION = /(?<!\\)[,;:.!?)\]]+$/;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const GAP_COLUMNS = 1;
const TILE_BACKGROUND = [48, 48, 48] as const;

function expandHome(path: string): string {
  if (path === "~") {
    return homedir();
  }
  return path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : path;
}

function defaultResolveImageFile(path: string, cwd: string): string | null {
  const expanded = expandHome(path);
  const absolute = isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
  try {
    const stat = statSync(absolute);
    return stat.isFile() && stat.size <= MAX_IMAGE_BYTES ? absolute : null;
  } catch {
    return null;
  }
}

/**
 * Returns the image files the draft refers to, in draft order without duplicates.
 * Matches clipboard-image temp paths, dropped (quoted or backslash-escaped) paths, and `@` refs.
 */
export function findImagePaths(
  text: string,
  resolveImageFile: (path: string) => string | null = (path) =>
    defaultResolveImageFile(path, process.cwd()),
): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(PATH_TOKEN)) {
    const candidate =
      match[1] ?? match[2] ?? match[3]?.replace(TRAILING_PUNCTUATION, "").replace(/\\(.)/g, "$1");
    if (!candidate || !IMAGE_EXTENSION.test(candidate)) {
      continue;
    }
    const file = resolveImageFile(candidate);
    if (file && !found.includes(file)) {
      found.push(file);
    }
  }
  return found;
}

export interface ThumbnailLayout {
  /** Columns before the first thumbnail. */
  indent: number;
  tileColumns: number;
  tileRows: number;
  /** Thumbnail count in each strip row. */
  strips: number[];
  /** Images that did not fit in the strip rows. */
  hidden: number;
}

/**
 * Fits square-ish tiles into the width. Narrow or short terminals (a phone) get smaller tiles
 * and one strip row; larger ones wrap into a second strip row.
 */
export function planThumbnailLayout(
  count: number,
  width: number,
  terminalRows: number,
  cell: CellDimensions,
): ThumbnailLayout | null {
  if (count === 0 || width < 4 || (terminalRows > 0 && terminalRows < 10)) {
    return null;
  }
  const short = terminalRows > 0 && terminalRows < 30;
  const indent = width >= 20 ? 2 : 0;
  // Keep the last column free so the image never touches the terminal edge.
  const available = width - indent - 1;
  const tileRows = terminalRows > 0 && terminalRows < 20 ? 2 : available < 60 ? 3 : 4;
  const maxStripRows = short ? 1 : 2;
  const squareColumns = Math.max(1, Math.round((tileRows * cell.heightPx) / cell.widthPx));
  const tileColumns = Math.min(squareColumns, available);
  const perStrip = Math.max(1, Math.floor((available + GAP_COLUMNS) / (tileColumns + GAP_COLUMNS)));

  const strips: number[] = [];
  let remaining = count;
  while (remaining > 0 && strips.length < maxStripRows) {
    const inStrip = Math.min(perStrip, remaining);
    strips.push(inStrip);
    remaining -= inStrip;
  }
  return { indent, tileColumns, tileRows, strips, hidden: remaining };
}

interface Tile {
  width: number;
  height: number;
  rgba: Uint8Array;
}

function readTiffOrientation(bytes: Uint8Array, start: number): number {
  if (start + 8 > bytes.length) {
    return 1;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes[start] === 0x49;
  const ifd = start + view.getUint32(start + 4, little);
  if (ifd + 2 > bytes.length) {
    return 1;
  }
  const entries = view.getUint16(ifd, little);
  for (let index = 0; index < entries; index++) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > bytes.length) {
      return 1;
    }
    if (view.getUint16(entry, little) === 0x0112) {
      return view.getUint16(entry + 8, little);
    }
  }
  return 1;
}

function isExifHeader(bytes: Uint8Array, offset: number): boolean {
  return String.fromCharCode(...bytes.subarray(offset, offset + 6)) === "Exif\0\0";
}

/** Reads the EXIF orientation (1–8) of a JPEG or WebP; anything else is upright (1). */
export function readExifOrientation(bytes: Uint8Array): number {
  const ascii = (offset: number, length: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
      const marker = bytes[offset + 1];
      if (marker === 0xff) {
        offset++;
        continue;
      }
      // Start of scan or end of image: no metadata follows.
      if (marker === 0xda || marker === 0xd9) {
        return 1;
      }
      if (marker === 0xe1 && isExifHeader(bytes, offset + 4)) {
        return readTiffOrientation(bytes, offset + 10);
      }
      offset += 2 + (((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0));
    }
    return 1;
  }
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const size = view.getUint32(offset + 4, true);
      const data = offset + 8;
      if (ascii(offset, 4) === "EXIF") {
        return readTiffOrientation(bytes, isExifHeader(bytes, data) ? data + 6 : data);
      }
      // RIFF chunks are padded to an even size.
      offset = data + size + (size % 2);
    }
  }
  return 1;
}

/**
 * Decodes an image upright, fits it, centered, on an opaque card of the given pixel size.
 * pi-images decodes at reduced size where it can; Photon reads back the small fitted PNG. Each
 * tile gets its own job, so a trap (a decompression bomb) blanks one tile and its memory is freed.
 */
async function renderTile(
  codecs: ThumbnailCodecs,
  file: string,
  width: number,
  height: number,
): Promise<Tile> {
  const { photon } = codecs;
  const rgba = new Uint8Array(width * height * 4);
  for (let offset = 0; offset < rgba.length; offset += 4) {
    rgba[offset] = TILE_BACKGROUND[0];
    rgba[offset + 1] = TILE_BACKGROUND[1];
    rgba[offset + 2] = TILE_BACKGROUND[2];
    rgba[offset + 3] = 255;
  }

  let resized: InstanceType<Photon["PhotonImage"]> | null = null;
  const job = await openImageJob(codecs.images).catch(() => null);
  try {
    if (!job) {
      return { width, height, rgba };
    }
    const bytes = new Uint8Array(readFileSync(file));
    const fitted = job.fit(bytes, width, height, readExifOrientation(bytes));
    const png = fitted ? job.png() : undefined;
    if (!fitted || !png) {
      return { width, height, rgba };
    }
    // The PNG is a view into the job's memory; Photon copies it before the next job call.
    resized = photon.PhotonImage.new_from_byteslice(png);
    const fitWidth = fitted.width;
    const fitHeight = fitted.height;
    const pixels = resized.get_raw_pixels();
    const left = Math.floor((width - fitWidth) / 2);
    const top = Math.floor((height - fitHeight) / 2);
    for (let y = 0; y < fitHeight; y++) {
      for (let x = 0; x < fitWidth; x++) {
        const from = (y * fitWidth + x) * 4;
        const to = ((top + y) * width + left + x) * 4;
        const alpha = (pixels[from + 3] ?? 255) / 255;
        for (let channel = 0; channel < 3; channel++) {
          const background = rgba[to + channel] ?? 0;
          rgba[to + channel] = Math.round(
            (pixels[from + channel] ?? 0) * alpha + background * (1 - alpha),
          );
        }
      }
    }
  } catch {
    // Undecodable images keep the empty card so the strip layout stays stable.
  } finally {
    resized?.free();
    job?.close();
  }
  return { width, height, rgba };
}

function composeStrip(
  photon: Photon,
  tiles: Tile[],
  gapPx: number,
): { base64: string; width: number; height: number } {
  const tileWidth = tiles[0]?.width ?? 1;
  const height = tiles[0]?.height ?? 1;
  const width = tiles.length * tileWidth + (tiles.length - 1) * gapPx;
  const rgba = new Uint8Array(width * height * 4);
  tiles.forEach((tile, index) => {
    const left = index * (tileWidth + gapPx);
    for (let y = 0; y < height; y++) {
      const row = tile.rgba.subarray(y * tileWidth * 4, (y + 1) * tileWidth * 4);
      rgba.set(row, (y * width + left) * 4);
    }
  });
  const image = new photon.PhotonImage(rgba, width, height);
  try {
    return { base64: Buffer.from(image.get_bytes()).toString("base64"), width, height };
  } finally {
    image.free();
  }
}

let codecsPromise: Promise<ThumbnailCodecs | null> | null = null;

function loadCodecs(): Promise<ThumbnailCodecs | null> {
  codecsPromise ??= (async () => {
    const module = await import("@silvia-odwyer/photon-node");
    const photon = ((module as { default?: Photon }).default ?? module) as Photon;
    const wasm = createRequire(import.meta.url).resolve("@earendil-works/pi-images/pi-images.wasm");
    const images = await compileImages(new Uint8Array(readFileSync(wasm)));
    return { photon, images };
  })().catch(() => null);
  return codecsPromise;
}

interface ThumbnailStripOptions {
  /** Called when thumbnails finished building and the editor should render again. */
  onReady: () => void;
  muted: (text: string) => string;
}

/**
 * Renders image thumbnails as Kitty graphics strips. Building is asynchronous: until the strips
 * are ready, `render` returns blank rows of the final height so the editor does not jump.
 */
export class ImageThumbnailStrip {
  private readonly options: ThumbnailStripOptions;
  private readonly imageIds: number[] = [];
  private readonly tileCache = new Map<string, Tile>();
  private builtKey: string | null = null;
  private builtLines: string[] = [];
  private pendingKey: string | null = null;

  constructor(options: ThumbnailStripOptions) {
    this.options = options;
  }

  render(files: string[], width: number, terminalRows: number): string[] {
    if (files.length === 0 || getCapabilities().images !== "kitty") {
      return [];
    }
    const cell = getCellDimensions();
    const layout = planThumbnailLayout(files.length, width, terminalRows, cell);
    if (!layout) {
      return [];
    }
    const key = JSON.stringify([files, layout, cell]);
    if (key === this.builtKey) {
      return this.builtLines;
    }
    this.schedule(key, files, layout, cell);
    return this.placeholder(layout);
  }

  private placeholder(layout: ThumbnailLayout): string[] {
    const lines = layout.strips.flatMap(() => Array<string>(layout.tileRows).fill(""));
    return layout.hidden > 0 ? [...lines, this.hiddenLine(layout)] : lines;
  }

  private hiddenLine(layout: ThumbnailLayout): string {
    const noun = layout.hidden === 1 ? "image" : "images";
    return `${" ".repeat(layout.indent)}${this.options.muted(`+${layout.hidden} more ${noun}`)}`;
  }

  private schedule(
    key: string,
    files: string[],
    layout: ThumbnailLayout,
    cell: CellDimensions,
  ): void {
    if (this.pendingKey === key) {
      return;
    }
    this.pendingKey = key;
    void loadCodecs().then(async (codecs) => {
      // A newer draft or width replaced this request while the codecs loaded.
      if (this.pendingKey !== key) {
        return;
      }
      const lines = codecs ? await this.build(key, codecs, files, layout, cell) : null;
      if (this.pendingKey !== key) {
        return;
      }
      this.pendingKey = null;
      this.builtKey = key;
      this.builtLines = lines ?? [];
      this.options.onReady();
    });
  }

  /** Builds the strip lines for `key`, or returns null once a newer request replaced it. */
  private async build(
    key: string,
    codecs: ThumbnailCodecs,
    files: string[],
    layout: ThumbnailLayout,
    cell: CellDimensions,
  ): Promise<string[] | null> {
    const tileWidth = layout.tileColumns * cell.widthPx;
    const tileHeight = layout.tileRows * cell.heightPx;
    const usedTiles = new Set<string>();
    const lines: string[] = [];
    let next = 0;

    for (const [stripIndex, count] of layout.strips.entries()) {
      const tiles: Tile[] = [];
      for (const file of files.slice(next, next + count)) {
        let mtime = 0;
        try {
          mtime = statSync(file).mtimeMs;
        } catch {
          // A deleted file renders as an empty card.
        }
        const tileKey = `${file}\0${mtime}\0${tileWidth}x${tileHeight}`;
        usedTiles.add(tileKey);
        let tile = this.tileCache.get(tileKey);
        if (!tile) {
          tile = await renderTile(codecs, file, tileWidth, tileHeight);
          // Stop decoding for a replaced request; only the current build caches and prunes tiles.
          if (this.pendingKey !== key) {
            return null;
          }
          this.tileCache.set(tileKey, tile);
        }
        tiles.push(tile);
      }
      next += count;

      const strip = composeStrip(codecs.photon, tiles, GAP_COLUMNS * cell.widthPx);
      this.imageIds[stripIndex] ??= allocateImageId();
      const rendered = renderImage(
        strip.base64,
        { widthPx: strip.width, heightPx: strip.height },
        {
          maxWidthCells: count * layout.tileColumns + (count - 1) * GAP_COLUMNS,
          maxHeightCells: layout.tileRows,
          imageId: this.imageIds[stripIndex],
          moveCursor: false,
        },
      );
      if (!rendered) {
        continue;
      }
      lines.push(`${" ".repeat(layout.indent)}${rendered.sequence}`);
      // Kitty draws the image downward over rows that must stay empty.
      for (let row = 1; row < layout.tileRows; row++) {
        lines.push("");
      }
    }

    for (const tileKey of this.tileCache.keys()) {
      if (!usedTiles.has(tileKey)) {
        this.tileCache.delete(tileKey);
      }
    }
    return layout.hidden > 0 && lines.length > 0 ? [...lines, this.hiddenLine(layout)] : lines;
  }
}
