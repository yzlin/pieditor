# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Breaking

- Require Node.js 24 or newer for package consumers.
- Require Pi `^1.7.0`; Pi 0.x releases are no longer supported.
- Drop the unused `typebox` peer dependency; pieditor registers no tools and imports no TypeBox APIs.
- Remove the `@yzlin/pieditor/replacement-surface-lease` package export; consumers must remove that integration.
- Publish a source-only package: public imports and types now resolve to `src/index.ts`, requiring consumer runtime TypeScript support; compiled `dist`, generated `types`, and copied `schema` outputs are no longer shipped.

### Added

- Add configurable double-paste expansion for large terminal bracketed pastes collapsed into Pi paste markers.
- Add `alt+c` and `/copy-editor` to copy the active prompt editor buffer as raw text.
- Verify npm package contents with `npm pack --dry-run` before publishing releases.
- Add a `tps` status bar segment showing output tokens per second for the last completed assistant message; included in the `full` and `nerd` presets.
- Add a default-on empty-editor double-submit gesture that sends literal `continue`, queues it as a follow-up while busy, and shows a warning-colored editor frame during the 500 ms armed window.
- Add `doubleSubmitMessage` config to customize the text sent by the double-submit gesture (default `continue`).
- Add `/pieditor` settings menu to edit scalar settings in the global config, applied live without restarting.
- Add `filePicker.browser: "rex"` to open the Rex terminal's Insert Path popover on `@` and insert the picked paths as `@` refs, with fallback to the builtin picker outside Rex.
- Add image thumbnail previews in the editor for image paths in the draft on Kitty graphics terminals (Kitty, Ghostty, WezTerm, Rex), sized for narrow and short screens; turn off with `imageThumbnails.enabled: false`.

### Changed

- Use Pi-owned regular/fullscreen rendering. Users choose official fullscreen through `/settings` or `--tui-mode fullscreen`; pieditor does not force or migrate the setting.
- Update release workflow GitHub Actions to current major versions and run npm publishing on Node.js 24.
- Decode image thumbnails with `@earendil-works/pi-images`: about 4× faster on large photos with much lower memory, and phone photos now show upright by their EXIF orientation.

### Fixed

- Load pieditor's Pi extension from packaged TypeScript source so its editor shares the host Pi `Editor` identity.
- Propagate file-picker overlay focus to its search input for correct IME cursor positioning.
- Scroll detached Pi fullscreen transcripts to the bottom when submitting a non-empty editor message.
- Fall back to compact status-bar segment text when narrow status rows overflow.
- Preserve Amp rounded corners, side rails, and padding when Pi renders centered or width-truncated multi-line prompt scroll indicators.

### Deprecated

### Removed

- Remove pieditor's custom fixed editor mode, `fixedEditor` configuration support, `/pieditor fixed-editor` command, and terminal compositor. Obsolete `fixedEditor` keys are ignored; remove them and migrate to Pi's official fullscreen mode.
- Remove replacement-surface lease internals along with the public lease export.

### Security
