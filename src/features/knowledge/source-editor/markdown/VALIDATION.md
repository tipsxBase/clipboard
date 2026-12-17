# Knowledge Markdown editor validation

Open **知识库**, select or create a note, and edit its body. **保存** or Cmd/Ctrl+S
submits Markdown through the existing knowledge-item command. The editor updates
its saved baseline only after that command succeeds. **MilkO Markdown**, **源码** and **富文本** share the current Markdown draft.

## Web links

In both Rich Editor and MilkO, hover over a link to check the address and
platform shortcut. Click to place the caret, then Cmd/Ctrl-click to open the
URL once. In read-only mode use a plain click. Confirm that a mode switch does
not leave a stale hint or duplicate handlers. Check that MilkO heading links
stay in the note and rich WikiLinks still navigate internally. Automated tests
mock the system opener. Check the default browser separately in the desktop app.

## Document anchors and nested formatting

Place a table link `[Start](#mini)` above a standalone `<a id="mini"></a>`
and a heading with a different name. In both rich editors, click the link from
outside the table and check that the heading scrolls into view on the first
click. Test a repeated heading slug and an unknown fragment. Navigation should
not dirty the draft or open the browser. In Rich Editor, include a codespan
inside bold text, change another paragraph, save and reopen. Verify both marks
and the original anchor spelling survive. Extra HTML attributes must still
trigger the source fallback.

## Long Markdown notes

Open a 100,000-character Markdown note with CRLF line endings in Rich Editor.
Edit the last paragraph, save and reopen. Check that earlier formatting and
line endings remain intact. Above 500,000 UTF-16 code units, verify that Source
opens first and a manual switch still works for supported Markdown. A NUL
should give a specific explanation and leave the source draft intact.

## MilkO shortcut regression

Open a TypeScript fence in light mode before changing any settings. Check that
the active line, number and fold marker share a subtle background. Switch to
dark mode and back with the cursor in the same block. Check that the syntax
colors and gutter update together without marking the document dirty.

Run `pnpm exec vitest run src/features/knowledge/source-editor/milko`. The dialog lists 26 actions counting each heading level. The real Crepe integration checks 20 commands in 13 contexts including compact headings, duplicate text, lists, CRLF, images and quotes. Each changed document must merge, undo to the original bytes and redo to the edited draft. Contexts without a change are checked separately. The suite also checks the frame save callback, outline, find navigation, CodeMirror exit, read-only mode and branching history.

On macOS, repeat with the native menu active, using a disposable note. In a list with three items, outdent the middle item and immediately turn it into H2. Undo twice and redo twice. Check that Shift+Enter inside an H2 directly between two lines of prose retains both neighbors. In Find, test Enter, Cmd+G and F3 with and without Shift, then Escape. Confirm that committing IME text does not jump to another result. Synthetic key events do not verify physical keyboard layouts, system shortcut conflicts or real IME behavior.

## MilkO handoff

Open a note with CRLF, an untouched double-underscore bold span, a table and a code block. Edit a separate paragraph in MilkO and immediately save. Check that the last edit reaches the host and that untouched Markdown is preserved when switching to Source and back to Rich Editor. Insert a paragraph before a heading without a preceding blank line, leave a blank paragraph, then switch to Rich Editor. Append text to a note with a local image and verify its alt text is untouched. Verify that a MilkO recovery draft prevents saving but permits mode changes using the last verified body. Active composition still blocks mode changes. Check that Find and the left outline work inside MilkO and that leaving it removes its shortcuts. A discarded frame must never update the next note.

Move a paragraph and a heading with the left handle. Move the middle of three identically named H2 headings away from a list with no following blank line. Check that the paragraph following the moved heading stays outside the list, its Markdown spelling is preserved and the recovery banner stays hidden. Without clicking the editor, press Cmd/Ctrl+Z, then Cmd/Ctrl+Shift+Z. Check the original and moved order in the Markdown draft. Typing immediately before or after the move should be a separate undo step. Repeat in the macOS WebView for native drag focus behavior.

Convert a paragraph next to a list with ⌘⌥7 or ⌘⌥8, then use ⌘⌥0 on an H2 between paragraphs without blank lines. Check that adjacent blocks remain separate, undo restores the exact source and typing after redo works. Repeat from the trailing empty paragraph after a list.

On macOS, verify that ⌘A, Backspace, ⌘Z and ⇧⌘Z operate on the MilkO document. Check list markers, CRLF and trailing whitespace after undo. Move focus to Find or leave the note and confirm the native Edit menu shortcuts return.

Browser integration checks use synthetic content and the save callback. A packaged desktop save, platform IME and permission-dependent clipboard access require separate native verification.

## Outline

In MilkO, scroll a long note to the end. The outline button and MilkO title
should remain vertically centered in the same header. Narrow the pane until
the tools wrap and jump to a heading. Both the heading and the first outline
entry should remain visible below the header.

In rich text, open **目录** and try two headings with the same name, skipped
levels and a fenced code sample. Check that each heading jumps independently,
code is excluded, H2 limits depth and folding a branch leaves the body intact.
Edit a heading and check the label updates. Scroll and resize the editor to
check the active section and the narrow layout. Source mode hides both the
outline and its trigger. Switch back to check the previous depth and folds.
Closing the panel should focus its trigger and leave a clean draft unchanged.

## Slash menu

Type `/` at the start of a block or after whitespace. Check that the grouped
menu stays aligned with the slash while filtering, flips above it near the
bottom, and fits within a narrow pane. Type directly or click **搜索块**,
then use ↑/↓ and Enter or click a command. Escape dismisses the menu.
Try `/toggle2`, add a title and body, then save and reopen. The fold should
retain its level (`data-clipo-toggle="heading-2"`).

## Task lists

Insert a task using `/task` and type immediately. Press Enter, click in the
empty space to the right of the next checkbox, and type a second task. Check
that long text wraps, clicking the checkbox toggles only that item, and both
tasks survive saving and reopening.

## Foldable sections

Use **更多操作 → 可折叠小节** or `/details`. Type a title, press Enter to move
into the body, then add text or nested blocks. Collapse the section, save, switch
to another note, and reopen it. The section should still be collapsed; expanding
it should reveal its original body. In **源码**, the state is represented by
the `open` attribute of the Markdown `<details>` envelope.

With the caret in an empty **小节标题**, press Backspace or Delete. A new
empty section should become a normal paragraph ready for typing. If the
section already contains blocks, even when collapsed, they should remain
in place with their formatting. Undo should restore the section.

## Verification

- `pnpm test:source-editor` covers Markdown admission, exact source preservation,
  table commands and keyboard behavior, and structural equality after saving
  and reparsing nested folds.
- The production detail panel tests exercise Cmd+S against the mounted editor,
  reopen the Markdown passed to the save callback, and cover rejected saves and
  newer edits typed during a save. These tests do not invoke the native database.
- Native smoke checks: save and reopen a disposable note, type with a Chinese IME
  in prose and table cells, and verify a local image and a grouped WikiLink.
- Unsupported or unprovable Markdown stays in Source, or is exposed as an
  explicitly unsaved candidate. An unproved rich edit never overwrites the note.
