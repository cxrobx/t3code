# CX fork server

The mini's background T3 service (`com.t3tools.t3code.service`, the server every T3 client talks
to) can run a fork build instead of the official release. A fork build is **the official release,
plus the fork's server patches**, nothing else. Today the one patch is quick side replies: a
message sent while Claude works gets a short reply from Claude Code's side question while it still
steers the turn ([claudeSideReply.ts](../../apps/server/src/fork/claudeSideReply.ts)).

> **Parked: the service stays on the official release.** On 2026-12-18 the build
> `0.1.16-preview.20261218.1` passed preflight and its smoke test, then stopped answering about a
> minute after each start on the live database, and the service had to be put back on official
> 0.1.16 by hand. Side replies alone don't justify running a self-built server and rebuilding it
> for every release, so the hang was not chased. Pick this up only for a server patch worth more,
> and find the hang first on a database copy, with a client connected and providers off.

## Commands

`cxserver` (this folder's [cxserver.sh](cxserver.sh), linked into `~/.local/bin`). **Run it in a
Herdr pane or Terminal, not in T3's terminal**: switching restarts the T3 server, which ends T3's
own terminals.

| Command                    | What it does                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------ |
| `cxserver status`          | Says whether the service runs the fork or the official release, and lists builds and runtimes    |
| `cxserver official`        | **Fall back**: back to the official release the fork build is based on. Loses nothing            |
| `cxserver official latest` | Move to the newest official stable release instead                                               |
| `cxserver fork [version]`  | Switch to a fork build (the newest one when no version is given)                                 |
| `cxserver build`           | Build a new fork release from the `cx-server` branch into `~/.local/share/cx-t3-server/releases` |

A switch goes through T3's own `t3 update`: it verifies the archive's checksum, checks that the
runtime can open the database, snapshots the database, trial-boots the new runtime and rolls back
if that fails. Open T3 windows reconnect on their own and turns that were running pick up again.
The T3 keeper (`~/.local/bin/t3-watchdog`) is paused for the switch so it can't restart the
server halfway through. It takes over again when the switch ends, or after 30 minutes if the switch
is killed: a stall gets one restart, then a recovery agent in a Rex session named `t3-keeper`.

## How it fits together

- **Branch `cx-server`**, checked out at `~/Projects/t3code-cxserver`: an official release tag
  (`v0.1.16` today) with the fork's server patches cherry-picked on top. `main` stays the fork's
  everyday branch.
- **Build from the release tag, never from `main`.** `main` runs ahead of the official release and
  carries database migrations that release doesn't have. A server built from it would migrate the
  database past the official release, and falling back would then mean restoring a snapshot and
  losing everything since the switch. On the release tag, the fork and the official build share a
  database, so switching either way is lossless.
- **Version `<release>-preview.<date>.<n>`**, for example `0.1.16-preview.20261218.1`. A preview
  version never stages updates on its own, so the official release can't quietly replace the fork.
  The flip side: the service won't move to a new official release until you rebuild or fall back.
  Moving from an official build onto a preview makes `t3 update` ask for a keypress in a terminal,
  even with `--yes`; `cxserver` answers it with `expect`, so the switch also runs unattended.
  `CXSERVER_PREVIEW_ANSWER=n cxserver fork` goes as far as that prompt and changes nothing.
- `t3 update` downloads releases from GitHub. `cxserver fork` points it at the local builds instead
  (`T3CODE_RELEASE_BASE_URL`, served on 127.0.0.1 only while the switch runs).
- The archive is the one release CI builds (`scripts/build-cli-archive.ts`), signed ad hoc, with
  the official release's resource monitor copied in because it is unchanged.

## When an official release ships

Move the patches onto the new tag, then switch through the official release so its runtime is
installed (the build takes its resource monitor from there):

```sh
cd ~/Projects/t3code-cxserver
git fetch upstream --tags
git rebase --onto v0.1.17 v0.1.16 cx-server   # resolve conflicts, run the side-reply tests
cxserver official 0.1.17
cxserver build
cxserver fork
```

## Adding or dropping a server patch

Land it on `main` first, with its tests, then `git cherry-pick` it onto `cx-server`, run its tests
there, `cxserver build` and `cxserver fork`. Drop a patch the same way in reverse, or entirely by
staying on `cxserver official` once upstream ships the behavior.

## Things to know

- If a T3 client offers a server update and you accept it, the service leaves the fork for that
  official release. `cxserver status` shows it; `cxserver fork` goes back.
- `cxserver build` needs Node `engines.node` from package.json, which it gets through
  `vp env exec`; the shell's Node is older.
- The CX Code iPhone app works with either server.
