---
sidebar_position: 1
---

# Introduction

**Clipo** is a lightweight, secure, and modern clipboard management tool built with **Rust (Tauri v2)** and **React**.

It is designed to help you efficiently manage your copy history, supporting both text and images, while providing powerful search capabilities and privacy protection.

## ✨ Key Features

### 📋 Comprehensive History

Automatically records everything you copy, whether it's code snippets, important text, or screenshots. Never worry about losing what you just copied again.

### 🔍 Instant Smart Search

Built-in high-performance full-text search engine. Locate the history records you need in milliseconds just by typing keywords.

### 🖼️ Image Preview & Management

Supports not only text but also image formats perfectly. You can preview copied images directly in the list and copy them again with one click.

### 🔒 Privacy First

We understand the sensitivity of clipboard data:

- **Local storage** keeps clipboard history, knowledge articles, and OpenCode sessions on your device under `~/.clipo/`.
- **Sensitive items** can be marked in history. You can configure which applications Clipo should ignore.
- **AI requests** go to the provider selected in Clipo Settings, including the context used for the request.

### ⚡ Ultimate Performance

- **Rust Powered**: The backend is written in Rust, with extremely low memory usage and fast response speed.
- **Lazy Loading Optimization**: Specially optimized for large amounts of history records and large text, ensuring the interface is always smooth.

### ⌨️ Keyboard Friendly

- **Vim Style Navigation**: Supports `j` / `k` for moving up and down, `Ctrl+n` / `Ctrl+p` for quick selection.
- **Global Shortcuts**: Summon the panel from any application with a simple shortcut (default `Cmd+Shift+V`).

### 🚀 Advanced Productivity

- **Paste Stack**: Copy multiple items and paste them sequentially in a specific order. Perfect for form filling.
- **OCR**: Extract text directly from images in your clipboard history (macOS & Windows).

- **Capture** supports screenshot annotations, automatic scrolling screenshots, and screen recording where supported. See the [screenshot guide](./screenshot.md).
- **Knowledge and chat** lets you edit Markdown articles and use the built-in OpenCode assistant with clipboard records or articles as context. See the [user guide](./user-guide.md#knowledge-and-chat).

## 🌍 Cross-Platform & Internationalization

- Supports macOS, Windows, and Linux.
- Built-in English and Simplified Chinese interfaces, automatically following the system language.
