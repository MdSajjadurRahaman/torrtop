# torrtop

[![Tests](https://github.com/MdSajjadurRahaman/torrtop/actions/workflows/test.yml/badge.svg)](https://github.com/MdSajjadurRahaman/torrtop/actions/workflows/test.yml)

A torrent client for your terminal that tells you in plain words why a download is slow, and
plays the video while you wait. It runs on macOS, Linux, and Windows 10 or newer.

```bash
npx torrtop
```

![A download with its speed graph and piece map, the reason for its speed, and other colours](docs/demo.gif)

<sub>Downloading [Sintel](https://durian.blender.org), a free film by the Blender Foundation.</sub>

## Features

- **Ask why it is slow.** Press `w` to read the reason in plain words, and what to do about it
- **Watch while it downloads.** Press `v` to play video and music before they are finished
- **Change your mind.** Removing a torrent can be undone for 10 seconds, files included
- **See what happens.** A live speed graph, a map of the pieces you have, and eight colour themes, two of them for light backgrounds
- Add magnet links, `.torrent` files and web addresses by pasting or dropping them
- Choose which files to download, and where to save them
- Set speed limits, or switch on slow mode when you need the connection
- Keep downloading in the background, or on a server without a window

## Install

You need [Node.js](https://nodejs.org) 22 or newer. Try it without installing:

```bash
npx torrtop
```

Or install it, to get a `torrtop` command that works from any folder:

```bash
npm install -g torrtop
```

Run the same command again to update. To remove it, run `npm uninstall -g torrtop`.

On Windows, use Windows Terminal for the best look.

## Use

```bash
torrtop
torrtop "magnet:?xt=..."
torrtop ~/Downloads/file.torrent --output ~/Movies
```

Keep the quotes around magnet links. Run `torrtop --help` for all options.

### Keys

The bottom line shows the keys that suit the chosen torrent. Press `?` to see them all.

| Key | What it does |
|---|---|
| `a` | Add a link, file or web address |
| `up` / `down` | Move through the list |
| `/` | Filter the list by name (`esc` shows all again) |
| `enter` | Show or hide details |
| `p` or `space` | Pause or resume |
| `n` | Start it now, without waiting for a free place |
| `shift` + `up` / `down` | Move it up or down in line (`K` and `J` do the same) |
| `w` | Explain why a download is slow |
| `v` | Play a video or music |
| `f` | Choose files, and press `tab` there to change the folder |
| `s` | Choose whether it shares after it finishes, and until when |
| `o` | Show the files in your file manager |
| `r` | Remove from the list |
| `u` | Undo that, for 10 seconds |
| `l` | Change speed limits or slow mode |
| `t` | Change colours |
| `q` | Save and quit, or go on in the background |

Playing a file that is not finished needs mpv, VLC or, on macOS, IINA. Without them, the
browser plays common formats such as MP4.

If your terminal has a light background, press `t` until you see dawn or paper, the two themes
made for it. torrtop starts with dawn by itself when the terminal says that its background is
light, as some do in `COLORFGBG`. The colours you choose are kept for next time.

### Sharing

A torrent stops sharing as soon as it has finished. Press `s` to choose something else for
the chosen torrent:

- **No**: stop sharing when it finishes, which is the usual.
- **Until**: share until it has uploaded a number of times what it downloaded. `1x` gives back
  as much as it took.
- **For**: share for a number of hours. Only the time it spends sharing counts.
- **Always**: keep sharing until you press `s` again.

To choose for every torrent you add, start with one of these:

```bash
torrtop --share-until 1x "magnet:?xt=..."   # until it has uploaded as much as it downloaded
torrtop --share-until 24h "magnet:?xt=..."  # for 24 hours (2d is two days)
torrtop --share "magnet:?xt=..."            # always
```

Once the goal is met, it stops sharing and says so. In the background, it stops by itself when
everything is downloaded and every goal is met.

### In the background

To close the window and keep downloading, press `q` and then `b`. Run `torrtop` again to see
the list. It also works without a window from the start:

```bash
torrtop --background "magnet:?xt=..."
torrtop --status
torrtop --stop
```

In the background it downloads every file of a torrent, and it stops by itself when
everything is done, including sharing that has a goal. After a restart of the computer, run `torrtop` or
`torrtop --background` to go on.

What it did, and what went wrong, is written to `background.log` in `~/.torrtop`, with the
newest at the end. Each start adds to it. Once it is over 1 MB, the next start moves it to
`background.log.old` and begins a new one.

## Good to know

**Your files**

- Downloads go to `~/Downloads/torrents`. The list and progress are kept in `~/.torrtop`.
  (`~` is your user folder, for example `C:\Users\you`.) To keep them somewhere else, set
  `TORRTOP_HOME` to that folder.
- Progress is saved when you quit, and the next start carries on from there.
- When you remove a torrent and its files, the files are deleted after the 10 seconds for
  undo, or when you quit.

**Downloads**

- Three run at the same time. Change that with `--max`.
- The others wait in the order of the list. Press `shift` and `up` or `down` to move one, and
  `n` to start one now. With a filter, it moves past the ones you can see, and the hidden ones
  stay where they are. The order is kept for next time.
- One that gets no data for five minutes goes on looking, but lets the next in line start.
- When one finishes, the bell rings and the window title says so. iTerm2, Ghostty, WezTerm
  and kitty also show a notification.

**Privacy and safety**

- Other people in a torrent can see your IP address.
- It uploads while downloading, and stops when finished unless you press `s` or start it with
  `--share` or `--share-until`.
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
