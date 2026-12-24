import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import * as Atom from "effect/reactivity/Atom";
import * as Haptics from "expo-haptics";
import { getMessages, msg } from "gt-react-native";

import { selectWorkspaceDetail } from "../features/layout/workspace/workspace-detail-selection";
import type { IncomingShareDraft } from "../features/sharing/incoming-share-model";
import { isComposerImageAttachment } from "../lib/composerImages";
import { rootNavigationRef } from "../lib/rootNavigation";
import { appAtomRegistry } from "../state/atom-registry";
import { scheduleUnusedComposerAttachmentCleanup } from "../state/use-composer-drafts";
import { forkInboxUrl } from "./serviceUrls";
import {
  isInboxRefused,
  previewItem,
  readDestinations,
  sendItem,
  uploadImage,
  type InboxChoice,
  type InboxDestinations,
  type InboxItem,
  type InboxPreview,
} from "./shareInbox";

const MAX_IMAGES = 8;
const PREVIEW_AFTER_TYPING_MS = 1_200;

export type ShareTarget =
  | { readonly kind: "suggested" }
  | { readonly kind: "project"; readonly key: string }
  | { readonly kind: "thread"; readonly threadId: string };

export interface ShareSession {
  readonly share: IncomingShareDraft;
  readonly destinations: InboxDestinations | null;
  /** The router's pick for the item and the note as they stand, null while it decides. */
  readonly preview: InboxPreview | "failed" | null;
  readonly note: string;
  readonly target: ShareTarget;
  readonly sending: boolean;
  readonly error: string | null;
}

type ConsumeShare = (shareId: string) => Promise<void>;

/** CX fork: the shared item whose sheet is open. */
export const forkShareSessionAtom = Atom.make<ShareSession | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:fork-share-session"),
);

// What the open session does outside the screen; replaced with each share.
let consume: ConsumeShare = async () => {};
let images: Promise<ReadonlyArray<string>> = Promise.resolve([]);
let previewRun = 0;
let typing: ReturnType<typeof setTimeout> | undefined;

function update(shareId: string, change: Partial<ShareSession>): void {
  appAtomRegistry.update(forkShareSessionAtom, (session) =>
    session?.share.id === shareId ? { ...session, ...change } : session,
  );
}

const current = () => appAtomRegistry.get(forkShareSessionAtom);

const uploadImages = (share: IncomingShareDraft) =>
  Promise.all(share.attachments.filter(isComposerImageAttachment).map(uploadImage));

async function item(session: ShareSession): Promise<InboxItem> {
  return { content: session.share.text, images: await images, prompt: session.note.trim() };
}

async function refreshPreview(session: ShareSession): Promise<void> {
  const run = ++previewRun;
  const { id } = session.share;
  update(id, { preview: null });
  try {
    const preview = await previewItem(await item(session));
    if (run === previewRun) update(id, { preview });
  } catch (error) {
    console.warn("[cx-fork] share preview failed", error);
    if (run === previewRun) update(id, { preview: "failed" });
  }
}

async function loadDestinations(shareId: string): Promise<void> {
  try {
    update(shareId, { destinations: await readDestinations() });
  } catch (error) {
    console.warn("[cx-fork] share destinations failed", error);
  }
}

/**
 * Hook in IncomingShareProvider.tsx. Takes a share over from the new-task draft when the T3 Inbox
 * can carry it: text, links and up to eight images. Other files keep the draft flow.
 */
export function presentForkShare(
  share: IncomingShareDraft | undefined,
  consumeShare: ConsumeShare,
): boolean {
  if (!share || forkInboxUrl() === null || share.destination !== undefined) return false;
  const { attachments } = share;
  if (attachments.length > MAX_IMAGES || !attachments.every(isComposerImageAttachment))
    return false;
  if (attachments.length === 0 && share.text.trim().length === 0) return false;
  consume = consumeShare;
  clearTimeout(typing);
  images = uploadImages(share);
  // Reported where the images are used.
  images.catch(() => {});
  const session: ShareSession = {
    share,
    destinations: null,
    preview: null,
    note: "",
    target: { kind: "suggested" },
    sending: false,
    error: null,
  };
  appAtomRegistry.set(forkShareSessionAtom, session);
  void loadDestinations(share.id);
  void refreshPreview(session);
  return true;
}

export function setForkShareNote(note: string): void {
  const session = current();
  if (!session || session.note === note) return;
  // A pick made without the words in the note no longer stands.
  previewRun += 1;
  update(session.share.id, { note, preview: null });
  clearTimeout(typing);
  typing = setTimeout(() => {
    const latest = current();
    if (latest && !latest.sending) void refreshPreview(latest);
  }, PREVIEW_AFTER_TYPING_MS);
}

export function setForkShareTarget(target: ShareTarget): void {
  const session = current();
  if (session) update(session.share.id, { target, error: null });
}

function close(): void {
  clearTimeout(typing);
  previewRun += 1;
  appAtomRegistry.set(forkShareSessionAtom, null);
}

async function finish(share: IncomingShareDraft): Promise<void> {
  close();
  await consume(share.id).catch((error: unknown) => {
    console.warn("[cx-fork] could not remove the handled share", error);
  });
  scheduleUnusedComposerAttachmentCleanup(share.attachments);
}

/** Closing the sheet drops the share, as a share sheet's cancel does. */
export function cancelForkShare(): void {
  const session = current();
  if (session && !session.sending) void finish(session.share);
}

/** Upstream's flow: the share becomes a new-task draft, with every composer option. */
export function editForkShareAsDraft(): void {
  const session = current();
  if (!session || session.sending) return;
  close();
  rootNavigationRef.dispatch(
    selectWorkspaceDetail({
      name: "Thread",
      params: { draft: { incomingShareId: session.share.id } },
    }),
  );
}

function choice({ target, preview }: ShareSession): InboxChoice | null {
  const shown = preview === null || preview === "failed" ? null : preview;
  if (target.kind === "thread") return { thread: target.threadId };
  if (target.kind === "project") {
    return {
      project: target.key,
      ...(shown ? { title: shown.title, source: shown.source } : {}),
    };
  }
  return shown
    ? {
        project: shown.project,
        title: shown.title,
        source: shown.source,
        reason: shown.reason,
      }
    : null;
}

export async function sendForkShare(): Promise<void> {
  const session = current();
  if (!session || session.sending) return;
  const { share } = session;
  clearTimeout(typing);
  previewRun += 1;
  update(share.id, { sending: true, error: null });
  let reached = false;
  try {
    const shared = await item(session);
    reached = true;
    const sent = await sendItem(shared, choice(session));
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    await finish(share);
    if (sent.threadId !== null) {
      rootNavigationRef.dispatch(
        selectWorkspaceDetail({
          name: "Thread",
          params: { environmentId: sent.environmentId, threadId: sent.threadId },
        }),
      );
    }
  } catch (error) {
    console.warn("[cx-fork] share failed", error);
    const m = await getMessages();
    if (!reached) images = uploadImages(share);
    images.catch(() => {});
    update(share.id, {
      sending: false,
      error: isInboxRefused(error)
        ? (errorDisplayMessage(error, m) ?? error.message)
        : reached
          ? m(msg("No answer from the Mac mini. Check your threads before sending this again."))
          : m(msg("Could not reach the Mac mini. Check Tailscale, then try again.")),
    });
  }
}
