import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

/** Opens Rex's Insert Path popover on the focused pane. Resolves false when Rex refused or is missing. */
export interface RexPathBrowser {
  open(): Promise<boolean>;
}

const INSERT_PATH_ACTION = "pane.insert_path";
const OPEN_TIMEOUT_MS = 3000;

/** Rex sets REX_BLOCK in every terminal pane it runs, including inside tmux. */
export function isRexTerminal(): boolean {
  return Boolean(process.env.REX_BLOCK);
}

export function createRexPathBrowser(): RexPathBrowser {
  return {
    open: () =>
      new Promise((resolveOpen) => {
        execFile("rex", ["do", INSERT_PATH_ACTION], { timeout: OPEN_TIMEOUT_MS }, (error) => {
          resolveOpen(!error);
        });
      }),
  };
}

/**
 * Splits shell-escaped text into words. Rex types picked paths shell-escaped
 * (`dir\ with\ space/`). Returns null on unbalanced quotes or a trailing backslash.
 */
export function splitShellWords(text: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    if (quote === "'") {
      if (char === "'") {
        quote = null;
      } else {
        word += char;
      }
      continue;
    }
    if (char === "\\") {
      const next = text[index + 1];
      if (next === undefined) {
        return null;
      }
      word += next;
      inWord = true;
      index += 1;
      continue;
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null;
      } else {
        word += char;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (inWord) {
        words.push(word);
        word = "";
        inWord = false;
      }
      continue;
    }
    word += char;
    inWord = true;
  }

  if (quote) {
    return null;
  }
  if (inWord) {
    words.push(word);
  }
  return words;
}

/** Formats a path as a Pi `@` ref, quoting it the way Pi autocomplete does when it has whitespace. */
export function formatAtRef(path: string): string {
  return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

function expandHome(path: string): string {
  if (path === "~") {
    return homedir();
  }
  return path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : path;
}

export function pathExists(path: string, cwd: string = process.cwd()): boolean {
  const expanded = expandHome(path);
  return existsSync(isAbsolute(expanded) ? expanded : resolve(cwd, expanded));
}

/**
 * Converts text Rex typed after an Insert Path pick into `@` refs.
 * Returns null when the text is not a list of existing paths, so callers keep the native paste.
 */
export function rexInsertedTextToRefs(
  text: string,
  exists: (path: string) => boolean = pathExists,
): string | null {
  if (text.includes("\n") || text.includes("\r")) {
    return null;
  }
  const words = splitShellWords(text);
  if (!words || words.length === 0 || !words.every((word) => exists(word))) {
    return null;
  }
  return words.map(formatAtRef).join(" ");
}
