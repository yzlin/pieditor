import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export interface AmpChromeLabels {
  topLeftContent: string;
  topRightContent: string;
  bottomContent: string;
}

export interface RenderAmpEditorChromeOptions {
  width: number;
  editorLines: string[];
  labels: AmpChromeLabels;
  minBodyHeight?: number;
  borderColor?: (value: string) => string;
  /**
   * Rows drawn inside the frame below the text, after one blank row. A row holding a Kitty image
   * sequence keeps the image as its content: its padding is measured from the text before the
   * sequence, so `width - 4` columns must hold that text plus the image.
   */
  attachmentLines?: string[];
}

const DEFAULT_MIN_BODY_HEIGHT = 3;
const KITTY_IMAGE_PREFIX = "\x1b_G";
export const MIN_AMP_WIDTH = 12;
export const AMP_BODY_HORIZONTAL_CHROME_WIDTH = 4;
const ANSI_ESCAPE_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const HORIZONTAL_BORDER_PATTERN = /^─+$/u;
const FULL_SCROLL_BORDER_PATTERN = /^─+ ([↑↓]) \d+ more ─*$/u;
const TRUNCATED_SCROLL_BORDER_PATTERN = /^─── ([↑↓])(?: \d+(?: m(?:o(?:r(?:e)?)?)?)?)? ?\.{3}$/u;

type ScrollDirection = "↑" | "↓";

function hasAnsi(value: string): boolean {
  return value.includes(String.fromCharCode(27));
}

function stripAnsi(value: string): string {
  return value.replace(ANSI_ESCAPE_PATTERN, "");
}

function getScrollBorderDirection(value: string): ScrollDirection | null {
  const plain = stripAnsi(value);
  const direction =
    FULL_SCROLL_BORDER_PATTERN.exec(plain)?.[1] ?? TRUNCATED_SCROLL_BORDER_PATTERN.exec(plain)?.[1];
  return direction === "↑" || direction === "↓" ? direction : null;
}

function isBorderLine(value: string): boolean {
  return (
    HORIZONTAL_BORDER_PATTERN.test(stripAnsi(value)) || getScrollBorderDirection(value) !== null
  );
}

/** Index of the native editor's bottom border, or -1. */
export function findBottomBorderIndex(editorLines: string[]): number {
  return editorLines.findIndex((line, index) => index > 0 && isBorderLine(line));
}

function truncateVisible(value: string, width: number): string {
  const truncated = truncateToWidth(value, width, "");
  return hasAnsi(value) ? truncated : truncated.replace(ANSI_ESCAPE_PATTERN, "");
}

function fitVisible(value: string, width: number): string {
  if (width <= 0) {
    return "";
  }

  const actualWidth = visibleWidth(value);
  if (actualWidth > width) {
    return truncateVisible(value, width);
  }

  return value + " ".repeat(width - actualWidth);
}

function renderTopBorder(options: {
  width: number;
  leftContent: string;
  rightContent: string;
  borderColor: (value: string) => string;
}): string {
  const { width, leftContent, rightContent, borderColor } = options;
  const innerWidth = width - 2;
  if (!(leftContent || rightContent)) {
    return `${borderColor("╭")}${borderColor("─".repeat(innerWidth))}${borderColor("╮")}`;
  }

  let left = truncateVisible(leftContent, innerWidth);
  const remainingForRight = Math.max(0, innerWidth - visibleWidth(left));
  let right = truncateVisible(rightContent, remainingForRight);

  if (visibleWidth(left) + visibleWidth(right) > innerWidth) {
    right = truncateVisible(right, Math.max(0, innerWidth - visibleWidth(left)));
  }
  if (visibleWidth(left) + visibleWidth(right) > innerWidth) {
    left = truncateVisible(left, Math.max(0, innerWidth - visibleWidth(right)));
  }

  const fillWidth = Math.max(0, innerWidth - visibleWidth(left) - visibleWidth(right));
  return `${borderColor("╭")}${left}${borderColor("─".repeat(fillWidth))}${right}${borderColor("╮")}`;
}

function renderBottomBorder(
  width: number,
  content: string,
  borderColor: (value: string) => string,
): string {
  const innerWidth = width - 2;
  if (!content) {
    return `${borderColor("╰")}${borderColor("─".repeat(innerWidth))}${borderColor("╯")}`;
  }

  const label = truncateVisible(content, innerWidth);
  const labelWidth = visibleWidth(label);
  const border = "─".repeat(Math.max(0, innerWidth - labelWidth));
  return `${borderColor("╰")}${borderColor(border)}${label}${borderColor("╯")}`;
}

function renderBodyLine(
  line: string,
  width: number,
  borderColor: (value: string) => string,
): string {
  const contentWidth = width - 4;
  const imageStart = line.indexOf(KITTY_IMAGE_PREFIX);
  if (imageStart >= 0) {
    // The image leaves the cursor at its first cell. Skip the cells it covers with cursor-forward
    // instead of writing spaces, so nothing is written over the image.
    const imageColumns = Number(/[,;]c=(\d+)/.exec(line)?.[1] ?? 0);
    const skip = Math.max(0, contentWidth - visibleWidth(line.slice(0, imageStart)));
    const fill = Math.max(0, skip - imageColumns);
    const forward = imageColumns > 0 ? `\x1b[${Math.min(skip, imageColumns)}C` : "";
    return `${borderColor("│")} ${line}${forward}${" ".repeat(fill)} ${borderColor("│")}`;
  }
  return `${borderColor("│")} ${fitVisible(line, contentWidth)} ${borderColor("│")}`;
}

function renderScrollBorder(
  width: number,
  nativeBorder: string,
  position: "top" | "bottom",
  borderColor: (value: string) => string,
): string {
  const innerWidth = width - 2;
  const content = truncateVisible(nativeBorder, innerWidth);
  const fillWidth = Math.max(0, innerWidth - visibleWidth(content));
  const leftFill = "─".repeat(Math.floor(fillWidth / 2));
  const rightFill = "─".repeat(fillWidth - leftFill.length);
  const leftCorner = position === "top" ? "╭" : "╰";
  const rightCorner = position === "top" ? "╮" : "╯";

  return `${borderColor(leftCorner)}${leftFill ? borderColor(leftFill) : ""}${borderColor(content)}${rightFill ? borderColor(rightFill) : ""}${borderColor(rightCorner)}`;
}

export function renderAmpEditorChrome({
  width,
  editorLines,
  labels,
  minBodyHeight = DEFAULT_MIN_BODY_HEIGHT,
  borderColor = (value) => value,
  attachmentLines = [],
}: RenderAmpEditorChromeOptions): string[] {
  if (width < MIN_AMP_WIDTH || editorLines.length < 2) {
    return editorLines;
  }

  const topNativeBorder = stripAnsi(editorLines[0] ?? "");
  const bottomIndex = findBottomBorderIndex(editorLines);

  if (bottomIndex < 0) {
    return editorLines;
  }

  const bottomNativeBorder = stripAnsi(editorLines[bottomIndex] ?? "");
  const hasTopScrollIndicator = getScrollBorderDirection(topNativeBorder) === "↑";
  const hasBottomScrollIndicator = getScrollBorderDirection(bottomNativeBorder) === "↓";

  const body = editorLines.slice(1, bottomIndex);
  const popup = editorLines.slice(bottomIndex + 1);
  const paddedBody = attachmentLines.length > 0 ? [...body, "", ...attachmentLines] : [...body];
  while (paddedBody.length < minBodyHeight) {
    paddedBody.push("");
  }

  return [
    hasTopScrollIndicator
      ? renderScrollBorder(width, topNativeBorder, "top", borderColor)
      : renderTopBorder({
          width,
          leftContent: labels.topLeftContent,
          rightContent: labels.topRightContent,
          borderColor,
        }),
    ...paddedBody.map((line) => renderBodyLine(line, width, borderColor)),
    hasBottomScrollIndicator
      ? renderScrollBorder(width, bottomNativeBorder, "bottom", borderColor)
      : renderBottomBorder(width, labels.bottomContent, borderColor),
    ...popup,
  ];
}
