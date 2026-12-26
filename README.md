<div align="center">
  <img src="./.github/thumbnail.jpg" alt="Orpheus">
</div>

<div align="center">

[![typescript-image]][typescript-url]
[![bun-image]][bun-url]
[![licence-image]][licence-url]

</div>

<br />

## Orpheus

Display what you're listening to on your stream. Orpheus detects media playing on your computer and serves a customizable browser overlay for OBS.

- Desktop interface and notification-area menu
- Windows, Linux and macOS distributions
- Live track updates and community themes
- Configurable startup and exit animations
- Media source whitelist and blacklist

<img src="./.github/usage.gif" alt="Orpheus Demo">

## Installation

Download the latest desktop installer for your platform from
[GitHub Releases](https://github.com/Tiakin/orpheus/releases/latest).

### Windows

Download and run **Orpheus-Setup.exe** (x64). The installer and application are not currently code-signed, so Windows may show a security warning.

### Linux

Download `linux-x64-Orpheus-Setup.tar.gz` or
`linux-arm64-Orpheus-Setup.tar.gz`, extract it and follow its included README
to run the installer. Media detection requires `playerctl` and a player that
supports MPRIS. On Debian or Ubuntu, install the runtime dependencies with:

```bash
sudo apt install playerctl libgtk-3-0 libwebkit2gtk-4.1-0 libayatana-appindicator3-1 librsvg2-2
```

Other distributions need the equivalent GTK 3, WebKitGTK 4.1, Ayatana
AppIndicator and librsvg packages. Your desktop environment must support a
notification-area icon for Orpheus to continue running after its window closes.
For private themes, you also need libsecret and an unlocked Secret Service keyring.

### macOS

Download the DMG for Apple Silicon (`macos-arm64-Orpheus.dmg`) or Intel
(`macos-x64-Orpheus.dmg`), open it and install Orpheus. macOS 14 or later is
required. The application is not currently signed or notarized, so macOS may
block it; review the warning in Privacy & Security before allowing it to open.
Media detection requires `media-control`, which can be installed with
[Homebrew](https://brew.sh/):

```bash
brew install media-control
```

## Usage

1. Launch Orpheus and start playing music. The server starts automatically.
2. Copy the URL shown next to the server button and add it as a **Browser
   Source** in OBS. The default is `http://localhost:4242/now-playing`.
3. Use the interface to start or stop the server, change its port, manage
   themes, or enable and disable the startup and exit animations. Stop the
   server before changing its port.

Closing the window keeps Orpheus running in the notification area. Use its
menu to reopen the interface, start or stop the server, copy the OBS URL, or
quit Orpheus. If the notification icon is unavailable, Orpheus warns you and
closing the window quits the application instead.

### Media sources

Windows lists system media sessions
Linux lists MPRIS players reported by `playerctl`, whose first player is treated as the main source.

On macOS, finding all media sources is harder. `media-control` can check a specific player if its app ID is known, but it cannot easily list all players.
For now, Orpheus only watches the current system source.
Other players appear only when they become the current source.
If that source is blocked, Orpheus cannot switch to another player.

The optional CLI builds are also available on the releases page; run
`orpheus --help` to see their commands.

## Themes

Browse the catalog in the desktop interface, or install a GitHub theme using
`@owner/repository`. You can select, update and remove installed themes there.

For private themes, enter a fine-grained GitHub token with **Contents:Read-only** access when asked.
Orpheus saves it in your system credential store, enter a new token if it expires.
Removing the theme deletes the token.

### Create a Theme

Use the [theme template](https://github.com/Collectif-Pixel/orpheus-theme-template) to get started:

```bash
gh repo create my-theme --template Collectif-Pixel/orpheus-theme-template
```

A theme has a `theme.html` file that connects to the SSE endpoint:

```html
<!DOCTYPE html>
<html>
<body>
  <div id="track"></div>
  <script>
    const es = new EventSource('/api/stream');
    es.addEventListener('track', (e) => {
      const track = JSON.parse(e.data);
      document.getElementById('track').textContent = track ? `${track.artist} - ${track.title}` : '';
    });
  </script>
</body>
</html>
```

If your installed theme includes local images, add `<meta name="orpheus-local-assets" content="true">` inside `<head>`.
Use relative paths such as `images/background.png` for the images. Orpheus loads
them from the installed theme, even when the overlay URL pins a theme.
Supported formats are PNG, JPEG, GIF, WebP, AVIF and ICO. Use absolute paths
such as `/api/stream` for Orpheus API requests, and do not add a separate
`<base>` element. The Orpheus server serves these images, so clients that can
reach it may be able to access them.

Orpheus provides default startup and Exit animations. Themes can replace
them by handling the `orpheus:start` and `orpheus:stop` window events and
calling `preventDefault()`.

Users can disable either animation in the desktop interface. When disabled,
the corresponding event is not sent to themes; disabling the Exit animation
clears the overlay immediately. Animations implemented independently by a theme
(such as track transitions) are not affected.

```javascript
window.addEventListener('orpheus:start', (event) => {
  event.preventDefault();
  document.querySelector('.container').animate(
    [{ opacity: 0 }, { opacity: 1 }],
    { duration: 400 },
  );
});

window.addEventListener('orpheus:stop', (event) => {
  event.preventDefault();
  const animation = document.querySelector('.container').animate(
    [{ opacity: 1 }, { opacity: 0 }],
    { duration: 1000 },
  );
  event.detail.waitUntil(animation.finished);
});
```

The default Exit lasts two seconds. Orpheus clears the overlay after a custom
stop animation finishes, or after one second if no promise is provided. Custom
animations are limited to ten seconds.

### Publish to Marketplace

1. Push your theme to GitHub
2. Submit a PR to [orpheus-themes](https://github.com/Tiakin/orpheus-themes) registry

## API

| Endpoint | Description |
|----------|-------------|
| `GET /now-playing` | Serve current theme |
| `GET /api/now-playing` | Current track JSON |
| `GET /api/stream` | SSE real-time updates |
| `GET /api/health` | Health check |

The `track` SSE event contains a track object or `null` when no eligible source is available.

## Development

```bash
git clone https://github.com/Tiakin/orpheus.git
cd orpheus
bun install
bunx electrobun sync
bun run desktop:dev
```

Use `bun run check` for TypeScript checks and `bun run desktop:build` for a
stable desktop build on the current platform. Windows also needs Inno Setup 6
to create the single-file installer with
`powershell -File scripts/build-windows-installer.ps1`.

## License

[MIT](LICENSE)

[typescript-image]: https://img.shields.io/badge/Typescript-294E80.svg?style=for-the-badge&logo=typescript
[typescript-url]: https://www.typescriptlang.org
[bun-image]: https://img.shields.io/badge/Bun-%23000000.svg?style=for-the-badge&logo=bun&logoColor=white
[bun-url]: https://bun.sh
[licence-image]: https://img.shields.io/badge/License-MIT-green?style=for-the-badge
[licence-url]: LICENSE
