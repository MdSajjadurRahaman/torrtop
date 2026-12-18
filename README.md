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

## Code

- `src/engine.js`: the torrent list, queue, saving and resuming (uses WebTorrent)
- `src/view.js`: draws the screen; `src/theme.js` has the colours
- `src/app.js`: keys and the draw loop
- `src/cli.js`: command line options
- `stubs/webrtc-polyfill`: switches off browser peers, which need a native binary

Run the tests with `npm test`. They use only this computer, not the internet.

## License

MIT, see [LICENSE](LICENSE).
