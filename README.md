# Torrent

A torrent downloader for the terminal, with a live speed graph, a map of the
pieces you have, and five colour themes. Needs Node 22 or newer.

## Start

```bash
npm install
npm start
```

To get a `torrent` command that works from any folder, run `npm link` here once.
Then:

```bash
torrent
torrent "magnet:?xt=..."
torrent ~/Downloads/file.torrent --output ~/Movies
```

Keep the quotes around magnet links. Run `torrent --help` for all options and
press `?` in the app for all keys.

## Good to know

- Files go to `~/Downloads/torrents`. The list and progress live in `~/.torrent-tui`.
- Progress is saved when you quit, and the next start carries on from there.
- It uploads while downloading and stops when finished. Press `s` to keep sharing.
- Other people in a torrent can see your IP address.
- It may ask your router to open a port (UPnP) so more peers can connect.

- On macOS, finished files are marked as downloaded, so the system checks apps
  before they first open. That is not a virus scan: only open files you trust.
- Trackers and web addresses inside a torrent cannot point at devices on your
  own network.

## Code

- `src/engine.js`: the torrent list, queue, saving and resuming (uses WebTorrent)
- `src/view.js`: draws the screen; `src/theme.js` has the colours
- `src/app.js`: keys and the draw loop
- `src/cli.js`: command line options
- `src/network.js`: keeps torrents away from this computer and the local network
- `src/quarantine.js`: marks finished files as downloaded for macOS
- `stubs/cross-fetch-ponyfill`: sends WebTorrent's web requests through that check
- `stubs/webrtc-polyfill`: switches off browser peers, which need a native binary

Run the tests with `npm test`. They use only this computer, not the internet.

## License

MIT, see [LICENSE](LICENSE).
