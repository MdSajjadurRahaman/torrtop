# Torrent

[![Tests](https://github.com/MdSajjadurRahaman/torrent-tui/actions/workflows/test.yml/badge.svg)](https://github.com/MdSajjadurRahaman/torrent-tui/actions/workflows/test.yml)

A torrent downloader for the terminal, with a live speed graph, a map of the pieces you
have, and five colour themes. It runs on macOS, Linux, and Windows 10 or newer.

![Two downloads with the speed graph, progress bars, piece map and file list](docs/screenshot.png)

<sub>Drawn by the app's own code with example data.</sub>

## Features

- Add magnet links, `.torrent` files and web addresses by pasting or dropping them
- Choose which files to download, and where to save them
- Play video and music while it still downloads
- See why a download is slow, and what to do about it
- Set speed limits, or switch on slow mode when you need the connection
- Keep downloading in the background, or on a server without a window

## Install

You need [Node.js](https://nodejs.org) 22 or newer, and Git.

```bash
git clone https://github.com/MdSajjadurRahaman/torrent-tui.git
cd torrent-tui
npm ci
npm start
```

To get a `torrent` command that works from any folder, run this once in the project folder:

```bash
npm link
```

The command runs the code in this folder, so keep the folder. To update, run `git pull` and
`npm ci` in it. To remove the command, run `npm uninstall -g torrent-tui`.

On Windows, use Windows Terminal for the best look.

## Use

```bash
torrent
torrent "magnet:?xt=..."
torrent ~/Downloads/file.torrent --output ~/Movies
```

Keep the quotes around magnet links. Without `npm link`, write `npm start --` instead of
`torrent`. Run `torrent --help` for all options.

### Keys

The bottom line shows the keys that suit the chosen torrent. Press `?` to see them all.

| Key | What it does |
|---|---|
| `a` | Add a link, file or web address |
| `up` / `down` | Move through the list |
| `/` | Filter the list by name (`esc` shows all again) |
| `enter` | Show or hide details |
| `p` or `space` | Pause or resume |
| `w` | Explain why a download is slow |
| `v` | Play a video or music |
| `f` | Choose files, and press `tab` there to change the folder |
| `s` | Keep sharing after it finishes, on or off |
| `o` | Show the files in your file manager |
| `r` | Remove from the list |
| `u` | Undo that, for 10 seconds |
| `l` | Change speed limits or slow mode |
| `t` | Change colours |
| `q` | Save and quit, or go on in the background |

Playing a file that is not finished needs mpv, VLC or, on macOS, IINA. Without them, the
browser plays common formats such as MP4.

### In the background

To close the window and keep downloading, press `q` and then `b`. Run `torrent` again to see
the list. It also works without a window from the start:

```bash
torrent --background "magnet:?xt=..."
torrent --status
torrent --stop
```

In the background it downloads every file of a torrent, and it stops by itself when
everything is done. After a restart of the computer, run `torrent` or
`torrent --background` to go on.

## Good to know

**Your files**

- Downloads go to `~/Downloads/torrents`. The list and progress are kept in `~/.torrent-tui`.
  (`~` is your user folder, for example `C:\Users\you`.)
- Progress is saved when you quit, and the next start carries on from there.
- When you remove a torrent and its files, the files are deleted after the 10 seconds for
  undo, or when you quit.

**Downloads**

- Three run at the same time. Change that with `--max`.
- One that gets no data for five minutes goes on looking, but lets the next in line start.
- When one finishes, the bell rings and the window title says so. iTerm2, Ghostty, WezTerm
  and kitty also show a notification.

**Privacy and safety**

- Other people in a torrent can see your IP address.
- It uploads while downloading, and stops when finished unless you press `s`.
- It may ask your router to open a port (UPnP), so more people can connect.
- Trackers and web addresses inside a torrent cannot point at devices on your own network.
- On macOS and Windows, finished files are marked as downloaded, so the system checks apps
  before they first open. That is not a virus scan: only open files you trust.

Only download and share what you have the right to.

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains
the setup, the tests, where things are in the code, and how a change gets in.

## License

MIT, see [LICENSE](LICENSE). Built on [WebTorrent](https://github.com/webtorrent/webtorrent).
