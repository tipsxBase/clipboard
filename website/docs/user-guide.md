---
sidebar_position: 3
---

# User Guide

## Basic Operations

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

### Format JSON with a plugin

1. Open **Settings → Plugins** and install **JSON Format**. Installation leaves it disabled. Choose **Allow selected text and enable**. Changes take effect immediately and persist across restarts.
2. In the clipboard list or preview, open **Quick Actions → Format JSON · Clipo** on a saved text entry. Sensitive items, files and images are excluded. The plugin receives only the selected text.
3. Check the preview and choose **Copy result** within two minutes of starting the action. Cancel to leave the clipboard untouched. Copying leaves the original record unchanged. If the source changed or was removed, reopen the action on the current entry.

The plugin accepts valid JSON up to 256 KiB of UTF-8 input and returns up to 512 KiB. Large integers and duplicate keys are preserved. If the preview fails, check the syntax, size and nesting. Disable or uninstall in **Settings → Plugins** to revoke access and discard pending results.

**Install local file** currently accepts only an exact copy of the bundled JSON Format file. Third-party JavaScript is not supported. If the package becomes invalid after an update, uninstall it and reinstall the bundled version, then authorize it again.

### Daily notes

Install **Daily Notes** under **Settings → Plugins**, then grant permission to enable it. Local installation accepts only an exact copy of the bundled file.

**Daily Notes** receives only the local calendar date. In Knowledge, open a group's **…** menu and choose **Create daily note**. Review the group, date and Markdown heading. Confirm to create or cancel without writing. If another draft has unsaved changes, it stays open. Otherwise the new note opens. A separate request on the same day can create another note with the same title.

Each proposal expires after two minutes. Reopen the action if the target changed or permission was revoked.

### Knowledge and chat

**Knowledge** supports Markdown articles. Paste Markdown into layout mode to render it, or switch to Monaco source mode to edit the Markdown directly. You can generate an article summary using the configured AI model.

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

## Data Management

### Storage Location

Clipo stores clipboard history and knowledge in `~/.clipo/clipboard.clipdb`. The OpenCode session database lives under `~/.clipo/opencode/`. On Windows, `~` is your user profile directory. Local storage and model request processing are separate. See [Knowledge and chat](#knowledge-and-chat) for the provider behavior.

### Privacy Settings

In settings, you can:

- **Pause Recording**: Temporarily stop listening for clipboard changes.
- **Ignore Applications**: Add application names (e.g., `1Password`, `KeyChain`) that should not be recorded to protect sensitive information.
- **Clear History**: One-click delete all locally stored history records.
