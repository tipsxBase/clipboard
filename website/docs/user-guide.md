---
sidebar_position: 3
---

# User Guide

## Basic Operations

Hover over an icon on the left navigation rail to see its name. Your system controls the timing and placement of the title. The bottom three buttons are **Plugins**, **Settings**, and **Check for updates**, in that order. The Plugins title includes the number of available plugin updates.

**Settings** opens a page with a collapsible sidebar. Choose **General** for language and startup, **Appearance** for theme and compact mode, or **Knowledge** for trash retention. The model picker opens **AI assistant** directly. Switching categories preserves edits. **Save Changes** and **Cancel** appear when you edit preferences and apply across categories. Startup, sync actions and rule changes take effect independently. Use the window’s back arrow to return to your previous workspace. Clipo prompts you before discarding unsaved preferences or unfinished sync setup.

### Summon Interface

By default, you can use the following global shortcut to summon the clipboard history panel:

- **macOS**: `Cmd + Shift + V`
- **Windows / Linux**: `Ctrl + Shift + V`

> **Tip**: You can modify this shortcut in the application settings.

### Screenshots and recording

Use the [screenshot guide](./screenshot.md) for capture, annotations, automatic scrolling capture, recording, and macOS permissions.

### Clipboard history and snippets

Use **History** to find previously copied items and **Snippets** to create reusable text. The item menu offers actions such as copying, editing supported text, adding to a collection, and bringing selected records into chat. Use **Copy as plain text** when you want to discard formatting from a rich text item.

In the list or preview, open Quick Actions to copy text in uppercase or lowercase, wrap text or code in a Markdown code block, or copy a URL as a Markdown link. Two bundled plugins provide these actions automatically. They leave the original entry unchanged.

Create, edit, or delete collections from the clipboard sidebar. These actions open compact dialogs that fit within the window.

### Data sync

In **Settings → Data sync**, choose an existing HTTPS WebDAV directory, an S3-compatible HTTPS endpoint with a bucket and prefix (path-style addressing), or a dedicated local folder outside the app data directory. A blank S3 prefix uses `Clipo/`. For a local folder, use your own file sync tool on each device. Writing to the folder cannot confirm delivery to another device.

1. Turn on **Data sync** to begin setup. Pick a **Local folder** to check it automatically. If you type the path or use WebDAV or S3, select **Next**. This check does not write files or verify the encryption password.
2. **First device** — use an empty destination. Set and confirm an encryption password to protect your sync files, even in a local folder. Keep it safe. Clipo cannot recover it.
3. **Other devices** — wait until the files arrive and Clipo detects existing sync data. Enter the same encryption password. If asked to set a new password, go back and check the location and file transfer first.
4. Review the content, then select **Start sync** to merge and upload existing items in scope. Check the method, local path (if applicable), content and last result in settings. Select **Sync now** or leave Clipo running for periodic checks.

Clipo saves connection credentials, the encryption key and selected scope in the system credential store for automatic restore. It does not save the encryption password. If upgrading from session-only sync, connect to your existing data once.

Clipo uses macOS Keychain, Windows Credential Manager or a Linux Secret Service provider. If access is denied when saving, only the current session can sync. If startup restore fails, unlock the system credential store, check that the folder is mounted, and select **Retry restore**. Clipo will not create a replacement repository. A changed repository manifest blocks transfers.

Turn off sync to disable automatic restore and remove this device's saved sync credential. This preserves your local data and the encrypted repository. If the OS denies removal, automatic restore stays disabled. Check the **Clipo.sync.v1** entry in the system credential manager. To change scope or credentials, turn sync off and rejoin.

Knowledge groups, articles, links, collections, snippets and their supported images are included. Ordinary text and image history and OpenCode conversations are separate opt-ins. Marked sensitive records are excluded, but copied secrets can be unmarked. Review your data before enabling history. Received items do not replace your system clipboard. Manual deletions can propagate. Local capacity eviction does not publish a deletion.

In Chat, **Synced chats** shows completed text from other devices. Continue by reviewing the transcript in a new draft before sending. Tool calls, approvals, credentials and live execution state are excluded. Concurrent article edits retain a copy marked `(conflict)`. Review both versions before removing either.

Missing batches and images can delay sync. Let replication finish and retry. For authentication errors check both the storage credentials and encryption password. Stop if the manifest changes unexpectedly. Use a dedicated repository with conditional writes. Each encrypted object or batch is limited to 64 MiB. Historical encrypted batches are retained, so storage usage grows. A deletion is not a secure purge of older batches.

### Switch Markdown editors

The three buttons at the top right of a knowledge note are **MilkO Markdown**, **Source** and **Rich Editor**. Switching passes the current draft to the next editor. Use Save or Cmd/Ctrl+S to save the note. Cursor position and undo history are local to each editor instance.

- **MilkO Markdown** (pen nib) edits rendered Markdown, including tables, tasks, math, highlighted code and Mermaid. Drag a paragraph or heading by its left handle. Cmd/Ctrl+Z undoes the move in one step and Cmd/Ctrl+Shift+Z redoes it. When moving a heading would merge adjacent paragraphs or pull text into a list, MilkO can insert a blank line to keep them separate. Use Cmd/Ctrl+Alt+7 for an ordered list, Cmd/Ctrl+Alt+8 for a bullet list and Cmd/Ctrl+Alt+0 to turn a heading into a paragraph. On macOS, MilkO handles ⌘A, ⌘Z and ⇧⌘Z while writing. Formatting commands such as outdenting a list item and turning it into a heading can be undone separately. Shift+Enter inside a heading may change its Markdown syntax and add blank lines to keep neighboring paragraphs separate. After selecting all and deleting, undo before switching modes to restore the draft. Use Cmd/Ctrl+F to find and replace and Cmd/Ctrl+Shift+O to toggle the left outline. Options and Shortcuts open in standard Clipo dialogs. The default Clipo theme follows the app appearance. Options lets you choose the appearance, editor theme and Mermaid theme, font size and writing width for the current note session. Harper proofing is disabled.
- **Source** (angle brackets) uses Monaco for raw Markdown and large documents. It has no outline.
- **Rich Editor** (pencil) uses Tiptap. Use this mode for slash commands, image paste, knowledge links and drawing plugins. Notes open here when supported and fall back to Source otherwise. Notes over 500,000 UTF-16 code units open in Source first to reduce loading time. You can still select Rich Editor. If a note contains a null character (NUL), inspect it in Source before switching.

MilkO tries to preserve untouched source formatting. When a merge cannot be verified, saving pauses. You can still switch modes using the last verified body. Before saving, inspect and adopt the recovery draft or keep the current body and discard the draft. Adopting the recovery draft replaces the current body, including later edits. Resolve the candidate before closing the window. It is held in memory only.

In **Rich Editor** and **MilkO Markdown**, hover over an HTTP or HTTPS link to see its destination and shortcut. While editing, click to position the cursor. Use ⌘+click on macOS or Ctrl+click on Windows to open the address in your default browser. In read-only mode, click once to open it.

In Rich Editor and MilkO, click a link such as `[Part one](#mini)` to jump within the note, including from a table. Put `<a id="mini"></a>` or `<a name="mini"></a>` in a separate paragraph before the target. Explicit anchors take priority over heading slugs. Rich Editor also supports inline code within bold text. Other unsupported HTML still opens in Source.

### Markdown outline

In a knowledge note, select **Outline** in the rich text toolbar. The outline starts closed and opens to the right of your text, or below it in narrow windows.

- Select a heading to jump to it. The current section is highlighted as you scroll. Use the arrow beside a heading to collapse or expand its children.
- Choose H1 through H6 to set the maximum depth. H2 shows the first two levels and H6 shows all headings.
- Select × or **Outline** to close the panel. Source mode hides the panel and its button. Returning to rich text restores the outline state for the current note. These controls leave the Markdown unchanged.

### Markdown import and export

On macOS and Windows, use the transfer icon beside knowledge groups. Preview a UTF-8 Markdown file or directory, then confirm the import. Folder names become groups. Supported relative PNG, JPEG, GIF and WebP images inside the document directory are embedded. Missing or external references are left in place with warnings. Imported articles participate in enabled sync.

Save your draft before exporting an article or group. Choose a separate output directory. Export writes **plaintext** Markdown and an adjacent assets folder. Existing names are skipped unless you choose to keep both. These actions work without a sync repository.

Automated checks use temporary folders, synthetic conversations and local WebDAV/S3 test servers. Compatibility with individual hosted providers and live OpenCode sessions still needs desktop verification.

### Plugin catalog

Select **Plugins** above **Settings** at the bottom left to open **Installed**, including disabled plugins. Go to **Plugin catalog** to install or repair plugins. Install Excalidraw or Draw.io separately. On macOS or Windows, open **Plugins → Plugin catalog**, click **Refresh official catalog**, select **Download and install** and enable the editor. You can also import a .clpx or legacy .clipoview file. It works offline afterwards. If you only used the bundled editor, download and enable it again. Saved drawings are retained. See [installation, updates and local rollback](./plugins.mdx#official-drawing-packages) for file import. Clipo verifies the catalog signature on manual refresh and checks the downloaded `.clpx` before installation. Startup rechecks the cached catalog locally. A failed refresh preserves the previous list.

On macOS development builds, use **Import plugin package** to install local workspace views. Enable and open them from the left rail or **Plugins → Installed**. Temporary views reset on close. Collection views with private storage can manage multiple records. For example, **任务清单** 1.1.0 saves added tasks, check marks and removals. Unsubmitted input stays in memory. Disabling or uninstalling keeps saved lists. Reinstall the same content and enable it to restore access. Versions have separate data.

On macOS, install a text plugin from the catalog or select **Import plugin package** and choose a .clpx or legacy JS file. Enable it, choose its quick action on a non-sensitive text entry and confirm the preview to copy. Updates and rollbacks need new approval. Uninstalling a text plugin removes all installed versions. See the [plugin catalog and developer guide](./plugins.mdx).

### Format JSON with a plugin

1. Open **Plugins → Plugin catalog** and install **JSON Format**. Installation leaves it disabled. Select **Enable** to grant the access described on the plugin card. Changes take effect immediately and persist across restarts.
2. In the clipboard list or preview, open **Quick Actions → Format JSON · Clipo** on a saved text entry. Sensitive items, files and images are excluded. The plugin receives only the selected text.
3. Check the preview and choose **Copy result** within two minutes of starting the action. Cancel to leave the clipboard untouched. Copying leaves the original record unchanged. If the source changed or was removed, reopen the action on the current entry.

The plugin accepts valid JSON up to 256 KiB of UTF-8 input and returns up to 512 KiB. Large integers and duplicate keys are preserved. If the preview fails, check the syntax, size and nesting. Disable or uninstall in **Plugins** to revoke access and discard pending results.

**Install local file** currently accepts only an exact copy of the bundled JSON Format file. If the package becomes invalid after an update, uninstall it and reinstall the bundled version, then authorize it again.

### Excalidraw

In **Plugins → Plugin catalog**, install **Excalidraw** and choose **Enable**. Select **Excalidraw** in the left navigation. The entry disappears when disabled. Plugins without a dedicated activity open from **Plugins → Installed**.

Version 1.3 opens drawings from 1.1 and 1.2 as editable freehand strokes. Opening alone keeps the original data. The first saved edit converts the drawing to an Excalidraw scene that older versions cannot read. Duplicate an old drawing before editing to keep an original. Scratchpad 1.0 only held drawings in memory.

- The drawing list occupies its own sidebar. Use the window toolbar to collapse or reopen it without closing the editor. Drag the divider to resize it. Knowledge and Excalidraw share the saved width.
- Use **New** to name a drawing. The list shows 25 items per page. Search titles or sort by most recently saved, oldest first or title.
- Select a row to edit it. Hover or focus a row to rename, duplicate or delete it. Deleting a drawing requires confirmation. Back and forward revisit drawings. A failed save prevents switching.
- Use the offline editor for shapes, text, arrows and freehand drawing. Edits save automatically after a short pause. A check mark to the right of the title indicates a saved drawing. Reopening Excalidraw restores the most recently saved item.
- Retry a failed save or reduce the drawing size. If a newer version exists, save a copy. **Discard unsaved changes** requires confirmation and reloads local data.

Titles and scenes are encrypted locally and retained when disabled or uninstalled. The title and drawing together can use up to 2 MiB per drawing and 20 MiB in total. Workspace drawings stay local. You can insert a copy into a note.

### Draw.io

In **Plugins → Plugin catalog**, install **Draw.io**, then select **Enable**. Open **Draw.io** from the left navigation and choose **New**. Enter a name and use the offline editor to draw a flowchart or architecture diagram.

- Search or sort the diagram list. Hover or focus a row to rename, duplicate or delete it. The sidebar shares its width with Knowledge and Excalidraw.
- Finish editing a label and wait for the check mark beside the title before quitting or disabling the plugin. Reopen Draw.io to resume the most recently saved diagram.
- Editable XML is encrypted locally in a separate collection. The title and XML together can use up to 2 MiB per diagram and 20 MiB in total for Draw.io. Disabling or uninstalling keeps saved diagrams.
- Workspace diagrams stay local. Direct management of external .drawio files is unavailable. Draw.io and Excalidraw have separate grants. If an update invalidates an existing editor package, uninstall and reinstall that plugin, then enable it again. Its saved drawings remain on the device.

### Draw in a note

1. In **Plugins → Plugin catalog**, install and enable Excalidraw or Draw.io independently. If an older package is invalid, uninstall it, then reinstall and enable it.
2. In the formatted note editor, place the cursor in an empty top-level paragraph. Open **…** in the toolbar. Under **Insert**, select **Excalidraw** or **Draw.io**, then start a new drawing or insert a copy of a workspace drawing. Only enabled plugins appear. Changes to either copy stay independent.
3. The canvas docks below the text. You can scroll and type, use menus, or resize the window while drawing. Collapse and resume the canvas without losing your work. Choose Done to update the draft, then save the note. Cancel and confirm to discard only the drawing edits. Leaving the note prompts you about unsaved changes. Finish or cancel before switching to source mode.
4. Double-click a drawing in its own paragraph or select it and press Enter. Completing an edit replaces only that occurrence and supports undo. Source mode shows a Markdown image link. The preview remains visible when the plugin is disabled.

**Before sharing**, remember that the PNG attachment contains unencrypted editable scene data. Exporting or syncing the original image carries that data with it. Ordinary images, remote images and PNGs stripped of scene metadata cannot be edited. The scene limit is 2 MiB and the finished PNG limit is 10 MiB.

### Daily notes

Install **Daily Notes** under **Plugins → Plugin catalog**, then select **Enable**. Local installation accepts only an exact copy of the bundled file.

**Daily Notes** receives only the local calendar date. In Knowledge, open a group's **…** menu and choose **Create daily note**. Review the group, date and Markdown heading. Confirm to create or cancel without writing. If another draft has unsaved changes, it stays open. Otherwise the new note opens. A separate request on the same day can create another note with the same title.

Each proposal expires after two minutes. Reopen the action if the target changed or permission was revoked.

### Knowledge and chat

**Knowledge** supports Markdown articles. Paste Markdown into layout mode to render it, or switch to Monaco source mode to edit the Markdown directly. You can generate an article summary using the configured AI model.

In layout mode, type `/` at the start of a paragraph or after a space. Search by typing after the slash or in the menu. Use ↑/↓ and Enter to choose a command, or Esc to dismiss the menu. Use `/toggle1` through `/toggle5` for collapsible headings. Press Enter in the heading to edit its body. Backspace or Delete in an empty heading removes the fold and keeps its contents.

Use the knowledge sidebar to create, edit, or delete groups. The dialogs fit within the window, and deletion requires an empty group.

**Chat** runs through the OpenCode bundled with Clipo. Choose the provider and model in Clipo Settings. The built-in skills help find and verify sources or organize material into the knowledge base. OpenCode sessions are saved in Clipo's private SQLite storage. Model requests and any context you send, including attachments, go to the configured provider.

The assistant answers general questions directly. It searches local records when you explicitly ask it to use the knowledge base or clipboard history, attach a Clipo source, or follow up on results already retrieved in the conversation. If a request such as “Find that address from last time” leaves the source unclear, the assistant asks where to look before searching.

#### Compose and manage a conversation

- Press `Enter` to send or `Shift+Enter` to insert a line break. While a response is running, `Enter` queues your draft and `Cmd+Enter` on macOS or `Ctrl+Enter` on Windows and Linux sends it as guidance for the running response. Source, quote, and attachment cards appear above the text inside the composer.
- Type `@` to browse recently updated knowledge articles or keep typing to search the knowledge base. Selecting an article inserts `@Article title` at the cursor. Use Backspace or Delete to remove the reference before sending. After sending, select the reference in your message to open the article.
- Type `/` at the start of the composer to see available commands. `/new` starts a new conversation, `/rename` renames the current conversation, `/fork` creates a branch, and `/model` opens the model picker.
- Open the model picker from the composer to search models from your configured provider. Choose a model and, when available, a variant for the conversation. **Auto** uses the model's default behavior. Use **Settings** in the picker to change the provider.
- In an empty composer, use `Up` and `Down` to browse recent prompts. Press `Shift+Up` in an empty composer to open searchable prompt history.
- Use the attachment button to choose files, paste supported files or images into the composer, or drag them from Finder or your file manager into the composer. Each message can include up to eight PNG, JPEG, GIF, WebP, or PDF files, with a combined limit of 12 MiB. Remove an attachment using its card before sending.
- Unsent text, article references, source cards, quotes, and attachments are saved locally for each conversation and for the new-chat composer. They return when you reopen the conversation or refresh. While a response is running, you can queue another message with its references and attachments. You can also edit and resend the last prompt in place.
- To revisit an earlier prompt, choose **Revert conversation to this message** on one of your messages, or run `/undo` for the latest prompt. The prompt and its attachments, sources, and quotes return to the composer. Send the draft to continue from that point, or choose **Restore conversation** or `/redo` before sending to bring back the original timeline. If you edited the draft text, those edits remain available.

#### Quote an answer

1. Select the text in an assistant reply and choose **Add quote** from the selection toolbar.
2. Enter an optional comment and choose **Add comment**, or choose **Done** to keep the quote on its own. Hold `Alt` while choosing **Add quote** to add the selection directly.
3. The quote card appears in the composer. Open it to review or change the comment, or remove it before sending. You can send the quote with your next message or use **Send** or **Queue message** in the quote dialog to send it on its own.

#### Find and read replies

- Press `Cmd+F` on macOS or `Ctrl+F` on Windows to search messages in the current conversation. Use `Enter` and `Shift+Enter` to move between matches, and `Esc` to close search.
- Reasoning, tool activity, and reply text appear in the order they occur. A collapsed reasoning row can show the current heading while the assistant is thinking. Open the row to read the formatted content. Groups of consecutive tool calls show a running count, and you can leave a group open to review individual statuses as they update.
- The conversation follows new output while you are at the latest reply. Scroll up to read earlier messages and choose **Jump to latest** or scroll to the bottom to follow again.
- Replies format Markdown as it arrives, including unfinished code fences. Tables, task lists, footnotes, formulas, and images are supported. Code blocks support syntax highlighting for common languages, word wrap, and plain-text copy. Open a Mermaid diagram to zoom or pan with the arrow keys or by dragging. Press `Esc` when zoomed in to reset the view, then press it again to close the preview.
- Copy a selection inside a Markdown block to paste its basic formatting into other apps. Clipo includes both plain text and HTML without the chat theme's colors or controls.

#### Respond to a question or an approval request

- A pending question temporarily takes the place of the message composer. Select one or more choices according to the question, and enter a custom answer when offered. A reply that fails to submit keeps your answers available for retry.
- Knowledge writes proposed by the assistant require confirmation. The approval card appears above the composer and aligns with the conversation. For a note update, review the before and after text inside the card. Long previews scroll within the card, with the action buttons below.
- If the view refreshes or loses its connection while OpenCode is still working, Clipo attempts to reconnect to the active response. Open questions and approval requests return when you reopen the conversation.

### List Navigation

To improve efficiency, we support multiple navigation methods so your hands don't have to leave the keyboard:

- **Move Up/Down**:
  - Arrow keys `↑` / `↓`
  - Vim style `j` (down) / `k` (up)
  - Emacs style `Ctrl+n` (down) / `Ctrl+p` (up)
- **Confirm/Paste**: Press `Enter` to paste the selected item into the current active window and automatically close the panel.
- **Preview Details**: Press `Space` to view detailed information of the currently selected item (useful for long text or large images). Press `Space` again to close the preview.
  Plain and rich text share the same preview layout. Rich text retains its formatting.
- **Close Panel**: Press `Esc`.

## Advanced Features

### Paste Stack (Queue)

The Paste Stack allows you to copy multiple items and paste them in a specific order. This is extremely useful for filling out forms or moving data between applications.

1.  **Select Items**:
    - **Keyboard**: Navigate to an item and press `x` to select/deselect it.
    - **Mouse**: Hold `Cmd` (macOS) or `Ctrl` (Windows) and click on items.
    - A numbered badge (e.g., ①, ②) will appear on selected items indicating the paste order.
2.  **Start Queue**: Press `Enter`. The first item will be copied to your clipboard, and the window will close.
3.  **Paste Sequentially**:
    - Paste the first item (`Cmd+V`).
    - Press the **Global Shortcut** (default `Cmd+Shift+V`) to automatically copy the _next_ item in the queue.
    - Repeat until the queue is empty.

### OCR (Text Extraction)

> **Note**: Currently available on macOS and Windows.

You can extract text from images stored in your clipboard history.

1.  Select an image item in the list.
2.  Press `Space` to open the preview.
3.  Click the **"Extract Text"** button at the bottom right.
4.  The extracted text will be copied to your clipboard and added as a new text item in your history.

### Compact Mode

For users who prefer a denser information view, you can enable **Compact Mode** in Settings. This mode:

- Reduces the height of each list item.
- Hides image previews in the list (showing `[Image]` text instead).
- Displays more items on the screen at once.

## Features

### Pinning Items

You can pin important items to the top of the list. Pinned items will:

- Always stay at the top of the history list.
- **Not be automatically deleted** even if the history size limit is reached.

To pin an item, hover over it and click the Pin icon, or use the context menu.

### Sensitive Data

You can mark items as "Sensitive". Sensitive items are:

- Encrypted in the database.
- Blurred in the UI until hovered.

> **Note**: Automatic detection of sensitive content (based on entropy) has been removed to prevent false positives. You can still configure "Sensitive Applications" in settings to ignore clipboard content from specific apps (like password managers).

## Search Function

There is a search box at the top of the panel. After opening the panel, type keywords directly to filter history records.

- Supports fuzzy search.
- Search scope includes text content and source application name.
- In the Clipboard workspace, open **Search options** next to the search field to toggle **Match case** or **Regular expression**.

## Data Management

### Storage Location

Clipo stores clipboard history and knowledge in `~/.clipo/clipboard.clipdb`. The OpenCode session database lives under `~/.clipo/opencode/`. On Windows, `~` is your user profile directory. Local storage and model request processing are separate. See [Knowledge and chat](#knowledge-and-chat) for the provider behavior.

### Privacy Settings

In settings, you can:

- **Pause Recording**: Temporarily stop listening for clipboard changes.
- **Ignore Applications**: Add application names (e.g., `1Password`, `KeyChain`) that should not be recorded to protect sensitive information.
- **Clear History**: One-click delete all locally stored history records.
