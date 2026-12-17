# CX fork

An unofficial personal build of the T3 Code iOS app (`apps/mobile`), installed as **CX Code**
(`app.cxcode`) on the iPhone Duo next to the official app. It is not affiliated with T3 Tools
(see [TRADEMARK.md](../TRADEMARK.md)); keep it a private install, never a store listing.

## The patches

Keep each patch's code in a fork-owned file and touch upstream files only with a small hook, so
upstream merges rarely conflict. Every hook has a line in [patch-markers.txt](patch-markers.txt),
and `sync.sh` fails if a merge loses one.

| Patch                                                                                                                                                                                                                                                                                                                                                                           | Fork-owned code                                                                                     | Hook in upstream files                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build identity: bundle ID, team, name; OTA updates off; no associated domains                                                                                                                                                                                                                                                                                                   | `apps/mobile/fork.config.ts`, `fork/cx.env`                                                         | `apps/mobile/app.config.ts` (import plus the default export)                                                                                                |
| Side chats stay one tap away: a persistent "Side chats · N" pill above the composer that expands and collapses (starts collapsed; a dot marks chats waiting on you). Upstream PR #55062 moved them behind the thread menu                                                                                                                                                       | `apps/mobile/src/fork/sideChatsRow.ts`, `apps/mobile/src/fork/SideChatsBar.tsx`                     | `ThreadRouteScreen.tsx` (four lines), `ThreadDetailScreen.tsx` (import + one element)                                                                       |
| CX Vault theme on mobile (Settings → Appearance), from `~/.t3/userdata/themes/cx-vault.json`; light warning text one shade darker for contrast                                                                                                                                                                                                                                  | `packages/shared/src/forkThemes.ts`, `fork/regen-themes.sh`                                         | `packages/shared/src/themePalettes.ts` (import, ID list, theme list); the three generated `apps/mobile` theme files                                         |
| Inline HTML pages (`html_render`) can send text to their thread: the page calls `window.t3.sendMessage(text)`, the app shows the exact text with Send/Cancel, and Send queues it as the user's message (the same outbox MCP Apps use). The promise resolves when queued and rejects on Cancel. Official apps lack it, so pages feature-detect it and fall back to copyable text | `apps/mobile/src/fork/htmlRenderSend.ts`, `apps/mobile/src/fork/htmlRenderSendProtocol.ts` (+ test) | `HtmlRenderWebView.tsx` (prop, script, one `onMessage` line), `AttachmentDocumentBody.tsx` and `AttachmentFileScreen.tsx` (pass the thread for full screen) |
| Several windows of the app side by side (iPhone Duo inner display, iPad), each its own React root on the shared JS runtime; New Window from the home screen quick action or `t3code://new-window`                                                                                                                                                                               | `apps/mobile/plugins/withForkMultipleWindows.cjs`, `apps/mobile/src/fork/windowNavigation.ts`       | `apps/mobile/src/lib/rootNavigation.ts` (one line in `attachRootNavigation`); the plugin is added in `fork.config.ts`                                       |
| "Edit from here" on a sent message, like web: once the run is stopped or finished, a pencil rewinds the thread to before it (optionally reverting files) and puts its text and attachments back in the composer                                                                                                                                                                 | `apps/mobile/src/fork/editFromHere.tsx`, `apps/mobile/src/fork/editFromHereModel.ts` (+ test)       | `ThreadFeed.tsx` (the pencil), `ThreadDetailScreen.tsx` (composer focus), `composerContextClipboard.ts` (exports `importAttachment`)                        |
| CX instead of T3 on the launch splash and the welcome intro's mark (dark and light). `sync.sh` redraws it when upstream changes that art                                                                                                                                                                                                                                        | `fork/welcome-art.py`, `apps/mobile/assets/fork/welcome-cx-mark-*-source.png`                       | The four images, replaced in place: `assets/splash/welcome-{dark,light}.png`, `assets/welcome-motion/{,light/}mark.png`                                     |

`fork.config.ts` does nothing unless `CXFORK_IOS_BUNDLE_ID` is set, so upstream's own config tests
still pass. OTA updates must stay off: upstream's Expo updates would replace the fork's JavaScript
with the official bundle and silently undo every patch.

Drop a patch when upstream ships the same behavior: delete its fork-owned file, revert its hook
and remove its marker line.

## Taking upstream updates

```sh
fork/sync.sh           # merge upstream/main, reinstall deps, verify the patches
fork/sync.sh --build   # the same, then build and install on the Duo
```

It merges (never rebases), so `main` only moves forward and pushes never need force. `git rerere`
is on, so a conflict resolved once is replayed on the next merge. Exit codes: 0 merged and
verified, 2 conflicts left in progress (resolve, then `git commit`), 3 checks failed (merge left
uncommitted). The checks are `vp run check` on every file the fork changes, the mobile config
tests, a canary that the resolved app config carries only fork identifiers with OTA off, and the
patch markers.

Upstream ships the mobile app from `main` several times a day; syncing weekly is enough.

## Building

`fork/build-ios.sh` runs `vp i`, `expo prebuild`, `pod install`, a signed Release `xcodebuild` for
the Duo and a `devicectl` install. Logs and build products go to a scratch folder on cxb.
Provisioning uses the App Store Connect API key (no Apple ID is signed in to Xcode on the mini).
`--no-install` stops after the build.

## Reduced capabilities (for now)

`cx.env` turns on upstream's Personal Team mode, so the build has no widget, share extension,
push, Sign in with Apple or App Group. Provisioning runs on the App Store Connect API key, which
cannot create the `group.app.cxcode` App Group; that needs the developer portal once. Create it
there, drop the two `T3CODE_IOS_PERSONAL_TEAM` lines and rebuild to get the full app back.

## Notifications

Push and Live Activities come from T3's relay, which only signs for the official app, so the fork
gets none yet. The relay source is in `infra/relay` and can be self-hosted; the mini's server
reads `T3CODE_RELAY_URL` at runtime.
