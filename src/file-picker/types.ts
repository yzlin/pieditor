export interface FileEntry {
  name: string;
  isDirectory: boolean;
  relativePath: string;
}

export type TabCompletionMode = "segment" | "bestMatch";
export type PreviewHighlightMode = "native" | "builtin";
/** Which browser `@` opens. "rex" uses Rex's Insert Path inside Rex terminals and falls back to "builtin". */
export type FilePickerBrowser = "builtin" | "rex";

export interface PickerState {
  respectGitignore: boolean;
  skipHidden: boolean;
  allowFolderSelection: boolean;
}

export interface PickerConfig {
  respectGitignore?: boolean;
  skipHidden?: boolean;
  allowFolderSelection?: boolean;
  skipPatterns?: string[];
  tabCompletionMode?: TabCompletionMode;
  previewHighlightMode?: PreviewHighlightMode;
  browser?: FilePickerBrowser;
}

export interface PickerRuntimeConfig {
  respectGitignore: boolean;
  skipHidden: boolean;
  allowFolderSelection: boolean;
  skipPatterns: string[];
  tabCompletionMode: TabCompletionMode;
  previewHighlightMode: PreviewHighlightMode;
  browser: FilePickerBrowser;
}

export interface BrowserOption {
  id: string;
  label: string;
  enabled: boolean;
  visible: () => boolean;
}

export interface SelectedPath {
  path: string;
  isDirectory: boolean;
}

export interface CompletionEntry {
  path: string;
  isDirectory: boolean;
}

export type FileBrowserAction =
  | { action: "confirm"; paths: SelectedPath[] }
  | { action: "cancel" }
  | { action: "select"; selected: SelectedPath; paths: SelectedPath[] };
