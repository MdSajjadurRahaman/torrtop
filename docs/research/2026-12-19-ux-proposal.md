# User research and UX proposal

19 December 2026, based on version 0.1.0 (commit 97a4c5c). Part 1, the space check from part 2,
"Why is it slow?", stalled downloads giving up their place, live speed limits, the folder choice,
undo, the finish signal, the quit note, play while downloading, background mode and the filter have
been built since. Undo waits 10 seconds before it deletes files, instead of using the system bin.
That is everything proposed here, apart from what "Leave out for now" lists.

## Summary

Build this app for people who download a few things at a time and do not want to learn a
torrent client. Their biggest unmet need is knowing why a download is not moving. Fix the five
defects first, then build "Why is it slow?" as the main new feature, then "Play while
downloading".

## Who uses terminal torrent apps

No source measures the size of these groups. Most of the evidence is single comments, some of
them from 2013 and 2014. The "fit" column is a judgement.

| Group | What they want | Fit today |
|---|---|---|
| One-off downloader | Paste a link, get the file, leave. [One asks for a proper TUI for several torrents](https://news.ycombinator.com/item?id=46032886) | Best |
| Open content user (Linux images, datasets) | Large files, sharing afterwards. [Debian asks people to keep the client running](https://www.debian.org/CD/torrent-cd/) | Good |
| Viewer | [Play before the download ends](https://news.ycombinator.com/item?id=43727678) | Missing one feature |
| Server or NAS user | [Transfers that run elsewhere](https://news.ycombinator.com/item?id=8729707) | Poor, needs background mode |
| Private tracker member | [Protect the upload ratio](https://news.ycombinator.com/item?id=8732125) | Poor |
| Automation user | RSS, watch folders, schedules | Poor |

## What they ask for

Votes were read on 19 December 2026. They come mostly from large projects, so they show how
strongly people feel, not how common a need is.

| Need | Evidence | In the app today |
|---|---|---|
| Check disk space first | qBittorrent [10645](https://github.com/qbittorrent/qBittorrent/issues/10645): 111 votes, still open | No, and a full disk can crash it |
| Change speed limits | webtorrent-desktop [435](https://github.com/webtorrent/webtorrent-desktop/issues/435): 72 votes | Only when starting |
| Bind to a VPN | Transmission [338](https://github.com/transmission/transmission/issues/338): 58 votes | No |
| Watch while downloading | qBittorrent [164](https://github.com/qbittorrent/qBittorrent/issues/164): 55 votes, 126 comments, disputed | No |
| Understand a stall | qBittorrent [7620](https://github.com/qbittorrent/qBittorrent/issues/7620) "What does Stalled mean?": 8 votes, 29 comments; webtorrent-cli [319](https://github.com/webtorrent/webtorrent-cli/issues/319) | Only says "stalled" |
| Keep running | qBittorrent [17507](https://github.com/qbittorrent/qBittorrent/issues/17507): 17 votes | No |
| Choose the folder when adding | rqbit [599](https://github.com/ikatson/rqbit/issues/599): 8 votes | Only with `--output` |

A full disk is also a cause of unexplained stalls
([11677](https://github.com/qbittorrent/qBittorrent/issues/11677), 78 comments).

## Competition

- [torrentTUI](https://github.com/thijsvos/torrentTUI) (Rust, 25 stars, started March 2026, all three
  systems) already lists a "Why is it slow?" view, live limits, a folder picker with free space,
  streaming, background mode and mouse support. Matching its list is not a way to stand out.
- [superseedr](https://github.com/Jagalite/superseedr) (695 stars) serves power users.
- The npm name `torrent-tui` [belongs to another project](https://www.npmjs.com/package/torrent-tui).
  That matters only if this app is published there.
- What is still open: no client reviewed documents undo for removing a torrent, and none combines
  an npm install, no background service to understand, Windows support and plain-word
  explanations.

## Part 1: fix first

1. **A full disk can crash the app.** Reproduced with a simulated full disk: `fail()` saves the list,
   that write fails too, and the error escapes (`src/engine.js:462`). It happens when `~/.torrent-tui`
   is on the full disk. Keep the app open and show the message.
2. **Time left is cut off at 80 columns**, and peers at 60 (`src/view.js:138`). Put speed, time left
   and amount first. Drop upload speed and peers when space is short.
3. **Details show no files or piece map at 80x24.** While details are open, hide the graph and the
   other cards (`src/view.js:277`).
4. **Help is cut off in short windows**, including the line that says how to close it. Let it scroll.
5. **Help says "Finder" on Windows and Linux** (`src/view.js:25`). Use the right name for each system.

## Part 2: everyday improvements

| Change | What people see | Size |
|---|---|---|
| Space check | "Needs 4.0 GB, 2.1 GB free" in the file picker, as a warning | Small |
| Folder when adding | A "Save in" line in the file picker, remembering recent folders | Small |
| Live speed limits | `l` opens limits, with a "slow mode" switch. Saved for next time | Small |
| Stalled downloads give up their place | After some idle minutes the next in line starts. Today three dead torrents block everything | Small |
| Undo remove | "Removed. Press u to undo" for a few seconds. Deleted files go to the system bin | Small for the list, medium for the bin |
| Clear finish signal | Count in the window title, and a desktop notification where the terminal supports it | Small |
| Honest quit | If downloads are running, say that they stop until the app is opened again | Small |
| Filter with `/` | Only useful with longer lists | Small, later |

Speed limits apply to the whole app, because WebTorrent has no limit per torrent. Do not offer an
upload limit of 0: that limiter also carries requests for data, so downloads would probably stop.

## Part 3: new features

### 1. Why is it slow? (recommended, medium)

The card replaces "stalled" with a reason, and `w` opens the explanation:

```
  debian-13-dvd.iso                                              40%
  Not moving: the 6 people connected do not have the parts you need

  ╭─ Why is it slow? ───────────────────────────────────────────╮
  │ Nobody connected has the missing 60%.                       │
  │                                                             │
  │ People     6 connected, 0 with parts you need               │
  │ Trackers   2 of 3 answered, last one 4 minutes ago          │
  │ Disk       212 GB free                                      │
  │                                                             │
  │ Try: leave it open. It continues when someone has the rest. │
  ╰─────────────────────────────────────────────────────────────╯
```

Reasons to cover: nobody found, nobody has the missing parts, everyone is making us wait, trackers
not answering, your own speed limit, disk nearly full, and a magnet link whose details nobody has
sent. WebTorrent exposes what is needed, but some of it through internals that may change, and the
app hides warnings today. When the cause is unclear, say so.

### 2. Play while downloading (medium)

Press `v` on a video or audio file to open it in mpv, VLC or the default player.

- Serve only on 127.0.0.1 with a random address. WebTorrent listens on every network interface and
  allows any website by default.
- Keep the torrent open until playback ends. Today it closes when the download finishes
  (`src/engine.js:431`).
- Ask for parts in order only while playing, because some users say this harms sharing.
- Seeking works in VLC 3.0.24 on macOS, tested with MKV and MP4 files that were still downloading.
  mpv, IINA, Windows and Linux have not been tested.

### 3. Keep downloading after closing (large, later)

Opens the door to server users. It needs a separate engine process, two-way messages, a safer lock
and a stop command on three systems. Until then, suggest tmux on macOS and Linux.

## Leave out for now

- **Built-in torrent search:** brings legal risk, and people already arrive with a link.
- **A VPN promise:** demand is strong, but a half-working version is dangerous. How to do it was not
  investigated.
- **RSS and ratio rules:** for groups this app does not serve yet.

## Order

1. Part 1, with the space check.
2. Why is it slow?, with stalled downloads giving up their place.
3. Live limits, folder when adding, undo, finish signal, honest quit.
4. Play while downloading.
5. Decide on background mode after hearing from real users.

## Limits of this research

- Nobody who uses this app was interviewed. Talking to five people would test the main assumption.
- Reddit refused automated access, and some forums were not searched.
- Competitor features come from their own documentation. No other client was run.
- Terminal notifications and free space on Windows and Linux were checked in documentation only.
- Sizes are estimates.
