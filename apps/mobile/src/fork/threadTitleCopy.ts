import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { formatHostedThreadLink } from "@t3tools/shared/threadLinks";
import { msg, type useMessages } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import type { AppBarMenuItem } from "../components/ui/AppBar.types";
import { copyTextWithHaptic } from "../lib/copyTextWithHaptic";
import { copyThreadReference } from "../lib/copyThreadReference";

type Messages = ReturnType<typeof useMessages>;

/**
 * CX fork: a "Copy" submenu in the thread title's menu, so a thread can be pointed at from
 * another thread. "Link" is upstream's own thread copy: it pastes into a T3 composer as a thread
 * chip and anywhere else as the link agents write. "Markdown link" is `[Title](link)` for notes.
 */
export function forkThreadTitleCopyMenu(
  thread: EnvironmentThreadShell,
  m: Messages,
): AppBarMenuItem {
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  return {
    id: `fork-copy:${thread.environmentId}:${thread.id}`,
    title: m(msg({ context: "submenu of things to copy" })`Copy`),
    icon: "doc.on.doc",
    items: [
      {
        id: "copy-thread-link",
        title: m(msg("Link")),
        icon: "link",
        onPress: () => {
          const target = threadChipCopyTarget(ref, thread.title, undefined, m);
          void copyThreadReference(target).then((didCopy) => {
            if (!didCopy)
              Dialog.alert(target.failureTitle, m(msg("Try copying this thread again.")));
          });
        },
      },
      {
        id: "copy-thread-markdown",
        title: m(msg("Markdown link")),
        icon: "text.badge.plus",
        onPress: () =>
          copyTextWithHaptic(formatHostedThreadLink(ref, thread.title), { target: "thread-link" }),
      },
      {
        id: "copy-thread-title",
        title: m(msg("Title")),
        icon: "textformat",
        onPress: () => copyTextWithHaptic(thread.title, { target: "thread-title" }),
      },
      {
        id: "copy-thread-id",
        title: m(msg("Thread ID")),
        icon: "number",
        onPress: () => copyTextWithHaptic(thread.id, { target: "thread-id" }),
      },
    ],
  };
}
