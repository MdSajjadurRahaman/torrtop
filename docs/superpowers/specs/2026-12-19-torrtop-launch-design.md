# torrtop: name, package and launch

**Why:** people cannot easily find, try or remember the project. Fix that before promoting it.

## Decisions

- The project, npm package and command are all called `torrtop`. The `torrent` command goes away.
- `npx torrtop` must run the app on macOS, Linux and Windows with Node 22 or newer.
- Data moves from `~/.torrent-tui` to `~/.torrtop`. An existing list carries over.
- The README opens with a real recording and the two unusual features: explaining why a
  download is slow, and playing video while it downloads.
- Renaming the GitHub repository, pushing, publishing and posting each need the owner's yes.

## Approaches to packaging

1. **Bundle the app (chosen).** The local replacements in `stubs/` are built in. Packages with
   native parts stay ordinary dependencies.
2. Ship `node_modules` inside the package. Large, and npm handles linked local packages poorly.
3. Publish as is. Unsafe: npm ignores `overrides` in an installed package, so the check that
   keeps torrents off the local network could be missing.

## Steps

1. Add the bundle step and package settings, with a test that installs the packed file in an
   empty folder, runs it, and proves local addresses are refused.
2. Rename, and carry over old data, with a test.
3. Record the demo, then update the README and CONTRIBUTING.
4. Write release notes, a preview image, starter issues and launch posts.

Not included: Homebrew, which follows the npm release.
