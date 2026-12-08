# Knowledge Markdown editor validation

Open **知识库**, select or create a note, and edit its body. **保存** or Cmd/Ctrl+S
submits Markdown through the existing knowledge-item command. The editor updates
its saved baseline only after that command succeeds. **排版** and **源码** are
two views of the same note, not separate editors or storage formats.

## Foldable sections

Use **更多操作 → 可折叠小节** or `/details`. Type a title, press Enter to move
into the body, then add text or nested blocks. Collapse the section, save, switch
to another note, and reopen it. The section should still be collapsed; expanding
it should reveal its original body. In **源码**, the state is represented by
the `open` attribute of the Orca-compatible Markdown `<details>` envelope.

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
