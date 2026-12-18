# Torrent

A torrent downloader for the terminal, with a live speed graph, a map of the
pieces you have, and five colour themes. Runs on macOS, Windows 10 or newer, and
Linux. Needs Node 22 or newer.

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

Keep the quotes around magnet links. On Windows, use Windows Terminal for the best
look. Run `torrent --help` for all options and
press `?` in the app for all keys. If a download is slow or stands still, press `w` to
see why and what to do.

Three downloads run at the same time (change it with `--max`). One that gets no data for
five minutes goes on looking, but lets the next in line start.

Press `l` to change the speed limits while the app runs, or to switch on slow mode when
you need the connection for something else. They are kept for the next time.

Press `v` to play a video or music, also before it has finished. That needs mpv or VLC;
without them, the browser plays common formats such as MP4.

Press `/` to filter a long list by name, and `esc` to see everything again.

To close the window and keep downloading, press `q` and then `b`. Run `torrent` again to
see it. It also works without a window from the start, for example on a server:

```bash
torrent --background "magnet:?xt=..."
torrent --status
torrent --stop
```

In the background it downloads every file of a torrent, and it stops by itself when
everything is done. It does not survive a restart of the computer: run `torrent` or
`torrent --background` again to go on.

## Good to know

- Files go to `~/Downloads/torrents`. Press `tab` in the file list to save a torrent somewhere else.
  The list and progress live in `~/.torrent-tui`.
  (`~` is your user folder, for example `C:\Users\you`.)
- After removing a torrent, `u` brings it back for 10 seconds. Files are only deleted after
  that, or when you quit.
- Downloads stop while the app is closed, unless you chose the background. Progress is saved when you quit, and the next start
  carries on from there.
- When a download finishes, the bell rings and the window title says so until you press a key.
  iTerm2, Ghostty, WezTerm and kitty also show a notification.
- It uploads while downloading and stops when finished. Press `s` to keep sharing.
- Other people in a torrent can see your IP address.
- It may ask your router to open a port (UPnP) so more peers can connect.
- On macOS and Windows, finished files are marked as downloaded, so the system checks apps
  before they first open. That is not a virus scan: only open files you trust.
- Trackers and web addresses inside a torrent cannot point at devices on your
  own network.

## Code

- `src/engine.js`: the torrent list, queue, saving and resuming (uses WebTorrent)
- `src/view.js`: draws the screen; `src/theme.js` has the colours
- `src/app.js`: keys and the draw loop
- `src/cli.js`: command line options
- `src/background.js`: downloading without a window; `src/lock.js` and `src/inbox.js` keep
  two copies from using the list at once and pass links between them
- `src/media.js`: lets a player read a file that is not finished; `src/player.js` finds one
- `src/network.js`: keeps torrents away from this computer and the local network
- `src/quarantine.js`: marks finished files as downloaded for macOS and Windows
- `src/system.js`: the other differences between macOS, Windows and Linux
- `stubs/cross-fetch-ponyfill`: sends WebTorrent's web requests through that check
- `stubs/webrtc-polyfill`: switches off browser peers, which need a native binary
- `stubs/ip`: stands in for a package that only the unused tracker server needs

Run the tests with `npm test`. They use only this computer, not the internet. The
test that runs the app in a real terminal is skipped unless `node-pty` is installed.
GitHub runs everything on macOS, Windows and Linux.

## License

MIT, see [LICENSE](LICENSE).
