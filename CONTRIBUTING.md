# Contributing

Thank you for helping. Small fixes can go straight to a pull request. For a new feature or a
bigger change, open an issue first, so we agree on it before you spend time on it.

## Report a problem

[Open an issue](https://github.com/MdSajjadurRahaman/torrtop/issues/new/choose) and say
what you did, what you expected and what happened. Your system, terminal and Node version
help a lot. Leave out magnet links and file names that you want to keep private.

If you found a security problem, do not open a public issue.
[Report it privately](https://github.com/MdSajjadurRahaman/torrtop/security/advisories/new)
instead.

## Set up

You need Git and Node 22 or newer. Fork the repository on GitHub, then:

```bash
git clone https://github.com/YOUR-NAME/torrtop.git
cd torrtop
npm ci
npm start
```

Changes work the next time you start the app. Only the npm package is built, see below.

To try things without touching your own list, use another folder for the app's data:

```bash
TORRTOP_HOME=/tmp/torrent-dev npm start -- --output /tmp/torrent-dev/files
```

In PowerShell, set it first with `$env:TORRTOP_HOME = "$env:TEMP\torrent-dev"`. Add
`TORRTOP_OFFLINE=1` in the same way to keep the app off the internet. The older names
`TORRENT_HOME` and `TORRENT_OFFLINE` still work.

## Make a change

1. Start a branch from `main`: `git switch -c short-name`
2. Make one change per pull request, and keep it small.
3. Add a test that fails without your change.
4. Run the tests.
5. Update `README.md` if people will notice the difference. A new key also goes in `HELP` in
   `src/view.js`, and a new option in `USAGE` in `src/cli.js`.
6. Push the branch to your fork and open a pull request against `main`.

GitHub runs the tests on macOS, Windows and Linux, with Node 22 and 24. They must pass before
a change is merged.

### Tests

```bash
npm test
node --test test/view.test.js
```

The first runs everything, the second a single file. The tests use only your own computer, not
the internet. One test runs the app in a real terminal and is skipped unless `node-pty` is
installed. GitHub always runs it. To run it yourself:

```bash
npm install --no-save node-pty@1.1.0
```

On macOS, also make its helper runnable:

```bash
chmod +x node_modules/node-pty/prebuilds/darwin-*/spawn-helper
```

On Linux, it has to be built, which needs Python and a C++ compiler:

```bash
(cd node_modules/node-pty && npx --yes node-gyp rebuild)
```

### Style

- Plain JavaScript modules, with two spaces, single quotes and no semicolons. There is no
  linter, so follow the code around your change.
- Comments say why, not what.
- Text in the app uses short, everyday words: "people", not "peers".
- The screen must fit every window from 50 columns by 14 rows. The tests check this.
- Think of all three systems. What differs between them belongs in `src/system.js`.
- Ask before adding a dependency, above all one with native parts.
- Names and paths inside a torrent come from strangers. Pass them through `clean` before
  they reach the screen.

### Commit messages

Start with a verb and say what changes for people, for example "Filter the list by name with
/". Explain the reason below it when it is not obvious.

## Where things are

| File | What it does |
|---|---|
| `src/cli.js` | Command line options, and starting the app |
| `src/app.js` | Keys and the draw loop |
| `src/view.js` | Draws the screen |
| `src/theme.js` | Colours |
| `src/engine.js` | The torrent list, queue, saving and resuming (uses WebTorrent) |
| `src/why.js` | Finds the reason for a slow download |
| `src/limits.js` | Speed limits and slow mode |
| `src/goal.js` | When sharing stops: after uploading enough, or after some hours |
| `src/background.js` | Downloading without a window |
| `src/lock.js`, `src/inbox.js` | Keep two copies from using the list at once, and pass links between them |
| `src/media.js`, `src/player.js` | Let a player read a file that is not finished, and find a player |
| `src/notify.js` | The bell, notifications and window title |
| `src/network.js` | Keeps torrents away from this computer and the local network |
| `src/quarantine.js` | Marks finished files as downloaded on macOS and Windows |
| `src/system.js` | Other differences between macOS, Windows and Linux |
| `src/home.js` | Where the data is kept, and moving it from the older name |
| `src/format.js` | Sizes, times, and text that fits its place |

Three packages are replaced by small local ones:

- `stubs/cross-fetch-ponyfill` sends WebTorrent's web requests through the check in
  `src/network.js`.
- `stubs/webrtc-polyfill` switches off browser peers, which need a native binary.
- `stubs/ip` stands in for a package that only the unused tracker server needs.

## The npm package

`npm pack` runs `build.js`, which puts the app and its packages into `dist/`. They are built
in because npm ignores `overrides` in an installed package, so people would otherwise get the
original packages instead of the three above. `npm run check-package` installs the result in
an empty folder and proves that it still refuses local addresses. Run it after changing a
dependency. It needs the internet.

`docs/demo.gif` is recorded with [VHS](https://github.com/charmbracelet/vhs) from
`docs/demo.tape`.

## License

By contributing, you agree that your work is shared under the [MIT license](LICENSE).
