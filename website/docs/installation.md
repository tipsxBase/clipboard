---
sidebar_position: 2
---

# Installation

Clipo supports major desktop operating systems. Please choose the appropriate installation method for your system.

## Download Installer

Please visit our [GitHub Releases](https://github.com/tipsxBase/clipboard/releases) page to download the latest installer.

### macOS Users

- **Download**: Select the `.dmg` file appropriate for your architecture (Apple Silicon or Intel).
- **Install**: Double-click the `.dmg` file and drag the app icon into the `Applications` folder.
- **Permissions**: Upon first launch, the system may prompt for accessibility permissions (to listen for clipboard shortcuts). Please follow the instructions to authorize in "System Settings -> Privacy & Security -> Accessibility".

### Windows Users

- **Download**: Select the `.msi` installer or `.exe` file.
- **Install**: Double-click the installer and follow the wizard to complete the installation.

### Linux Users

New GitHub releases provide installers for macOS and Windows. To use Clipo on Linux, see the [development guide](./development.md#build--release) for building from source.

## Common Issues

### macOS: "App is damaged and can't be opened"

If you encounter a message stating that the application is damaged and cannot be opened, or that it should be moved to the Trash, this is a common macOS security measure for apps that are not notarized by Apple.

To resolve this:

1. Open the **Terminal** app.
2. Run the following command (ensure the path matches your installation location):
   ```bash
   sudo xattr -cr /Applications/Clipo.app
   ```
3. Enter your system password if prompted.
4. Try opening the app again.

Alternatively, you can try right-clicking the app icon and selecting **Open**, then clicking **Open** in the dialog box.

### Windows: Microsoft Defender SmartScreen Warning

On Windows, you might see a blue window saying **"Windows protected your PC"**. This appears because the application does not yet have a high reputation certificate.

To install:

1. Click the **More info** link in the popup.
2. Click the **Run anyway** button at the bottom.

### Windows: WebView2 Startup Failure

If you see an error like:

```
failed to create webview: WebView2 error: WindowsErrorError { code: HRESULT(0x80004002), ... }
```

This means the WebView2 Runtime is not installed on your system. Edge browser and WebView2 are separate components; installing Edge does not automatically install WebView2 Runtime.

**Solution:**

1. Visit the [WebView2 official download page](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) and install WebView2 Runtime.
2. After installation, restart your computer and try running the app again.
3. If the issue persists, update Windows 10 to the latest version.

**How to check if WebView2 is installed:**

- Open "Control Panel" → "Programs and Features", look for "Microsoft Edge WebView2 Runtime".
- Or run the following command in Command Prompt:
  ```
  reg query "HKLM\SOFTWARE\Microsoft\EdgeUpdate\Clients" /s | findstr WebView2
  ```
  If there is output, WebView2 is installed.

## Automatic Updates

On macOS and Windows, Clipo can check for new releases that include an update for your platform and prompt you to install it.

The **Check for updates** button is at the bottom left, below **Settings**. You can also click the version number in the menu bar or system tray. A manual check tells you when Clipo is up to date. Checking manually before the startup check runs skips that automatic check. Hovering over **Download update** only shows the version. Automatic checks stay quiet when no update is available.

1. When an update is available, the button changes to **Download update**. Select it, check the version, and confirm the download. Canceling leaves the update available.
2. Keep using Clipo while the download runs. Hover over the progress ring to see the downloaded size. If the server provides a total, you also see the total and percentage.
3. After verification, choose **Install and restart** or **Later**. Closing the prompt leaves **Install update** below **Settings**. The verified package stays in memory until you quit Clipo.

A retry icon indicates a failed step. A failed check can be repeated. A failed download or verification requires confirmation before downloading again. A failed installation can reuse the verified package.

Clipo 0.8.0 and earlier use the previous dialog. It may show `0.0 MB` while data is still arriving. The new workflow takes effect after you install a version containing it and restart Clipo.

If the update dialog does not open in Clipo 0.6.1 through 0.6.3, download the installer for your platform from [GitHub Releases](https://github.com/tipsxBase/clipboard/releases), quit Clipo, and install it over the existing app.

### Troubleshooting updates

If Clipo quits during an update, note the time and last action. On macOS, open `~/Library/Logs/com.dmxn.clipo/` in Finder. Look for `[clipo_update]` in `Clipo.log` and up to two previous dated logs. Timestamps use UTC. Match the process ID (`pid`) to follow a single launch. Share only the relevant lines after reviewing them. Other log entries may contain private information.
