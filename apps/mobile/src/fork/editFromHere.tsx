import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage, translatableError } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { findRevertCheckpoint } from "@t3tools/client-runtime/state/thread-checkpoints";
import { rewindFileRestore } from "@t3tools/client-runtime/state/thread-repositories";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, EnvironmentId, type MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
} from "@t3tools/contracts/chatAttachment";
import {
  type ComposerContextRecord,
  ComposerContextId,
  type OrchestrationMessageContext,
} from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Haptics from "expo-haptics";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { getMessages, msg, part, plural, useGT } from "gt-react-native";
import { type RefObject, useEffect, useState } from "react";
import { Alert, type ColorValue, Pressable } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import * as Dialog from "../components/ui/Dialog";
import { importAttachment } from "../lib/composerContextClipboard";
import { reidentifyComposerContext } from "../lib/composerContext";
import {
  type DraftComposerAttachment,
  removePersistedComposerAttachmentFile,
} from "../lib/composerImages";
import { scopedThreadKey } from "../lib/scopedEntities";
import { uuidv4 } from "../lib/uuid";
import { appAtomRegistry } from "../state/atom-registry";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import {
  flushComposerDrafts,
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
  waitForComposerDraftsLoaded,
} from "../state/use-composer-drafts";
import {
  deriveForkRewindState,
  EMPTY_FORK_REWIND_STATE,
  type ForkRewindMessage,
  forkRecalledPromptText,
  forkRewindTargetForMessage,
  forkSupportsConversationRollback,
  sameForkRewindState,
} from "./editFromHereModel";

// CX fork: web's "Edit from here" on mobile. A pencil on a sent user message rewinds the thread
// to before it (optionally reverting files) and puts its text and attachments back in the
// composer. Like web, it is offered only once the run is stopped or finished.

const rewindStateFamily = Atom.family((key: string) => {
  const [environmentId = "", threadId = ""] = key.split("\u0000");
  const ref = scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId));
  let previous = EMPTY_FORK_REWIND_STATE;
  return Atom.make((get) => {
    const projection = get(environmentThreadDetails.quietThreadAtom(ref))?.projection ?? null;
    const providers = get(serverEnvironment.configValueAtom(ref.environmentId))?.providers ?? [];
    const next = deriveForkRewindState(
      projection,
      projection !== null && forkSupportsConversationRollback(projection, providers),
    );
    if (!sameForkRewindState(previous, next)) previous = next;
    return previous;
  }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`cx-fork-rewind-state:${key}`));
});

let rewindingThreads: ReadonlySet<string> = new Set();
const rewindingListeners = new Set<() => void>();
function setRewinding(threadKey: string, rewinding: boolean) {
  const next = new Set(rewindingThreads);
  if (rewinding) next.add(threadKey);
  else next.delete(threadKey);
  rewindingThreads = next;
  for (const listener of rewindingListeners) listener();
}

const focusListeners = new Map<string, Set<() => void>>();

/** Focuses the thread's composer after an edit puts a message back in it. */
export function useForkComposerFocusRequests(
  threadKey: string,
  editorRef: RefObject<{ focus: () => void } | null>,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to focus requests from the fork's edit flow, outside React
  useEffect(() => {
    const listener = () => requestAnimationFrame(() => editorRef.current?.focus());
    const listeners = focusListeners.get(threadKey) ?? new Set();
    listeners.add(listener);
    focusListeners.set(threadKey, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) focusListeners.delete(threadKey);
    };
  }, [threadKey, editorRef]);
}

export interface ForkEditableMessage extends ForkRewindMessage {
  readonly id: MessageId;
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}

function attachmentRecord(
  attachment: ChatAttachment,
  context: OrchestrationMessageContext | undefined,
): Extract<ComposerContextRecord, { attachmentId: string }> | null {
  if (attachment.type !== "image" && attachment.type !== "file") return null;
  const chip = context?.records.find(
    (record): record is Extract<ComposerContextRecord, { attachmentId: string }> =>
      "attachmentId" in record && record.attachmentId === attachment.id,
  );
  if (chip) return chip;
  const binding = {
    version: 1 as const,
    contextId: ComposerContextId.make(uuidv4()),
    label: attachment.name,
    attachmentId: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
  };
  if (attachment.type === "file") return { ...binding, kind: "file" };
  return { ...binding, kind: "image" };
}

/** Copies the message's files to the device before the rewind, which may discard them. */
async function restoreMessageAttachments(
  environmentId: EnvironmentId,
  message: ForkEditableMessage,
  signal: AbortSignal,
) {
  const m = await getMessages();
  const restored: DraftComposerAttachment[] = [];
  const idByAttachment = new Map<string, string>();
  try {
    for (const attachment of message.attachments) {
      const record = attachmentRecord(attachment, message.context);
      if (record === null) {
        throw new Error(m(msg("This message has an attachment that cannot be restored.")));
      }
      let file: DraftComposerAttachment;
      try {
        file = await importAttachment(record, environmentId, signal);
      } catch {
        throw new Error(m(msg`Could not restore attachment: ${{ name: attachment.name }}`));
      }
      restored.push(file);
      idByAttachment.set(attachment.id, file.id);
    }
  } catch (error) {
    await discardAttachments(restored);
    throw error;
  }
  return { attachments: restored, idByAttachment };
}

function discardAttachments(attachments: ReadonlyArray<DraftComposerAttachment>) {
  return Promise.all(
    attachments.map((attachment) =>
      attachment.fileUri
        ? removePersistedComposerAttachmentFile(attachment.fileUri)
        : Promise.resolve(),
    ),
  );
}

/** Port of web's waitForRevertedMessage: resolves once the rewind lands in the projection. */
async function waitForRewind(
  threadRef: ScopedThreadRef,
  turnCount: number,
  requestId: CommandId,
  revert: () => Promise<void>,
  timeoutMs = 120_000,
): Promise<ReadonlyArray<string>> {
  const threadAtom = environmentThreadDetails.stateAtom(threadRef);
  const readProjection = () => Option.getOrNull(appAtomRegistry.get(threadAtom).data);
  const initial = readProjection();
  const providerThreadId = initial?.thread.activeProviderThreadId;
  const initialProviderThread = initial?.providerThreads.find(
    (providerThread) => providerThread.id === providerThreadId,
  );
  const initialProviderThreadIds = new Set(initial?.providerThreads.map((thread) => thread.id));
  const witness = initial?.runs.reduce<(typeof initial.runs)[number] | undefined>((latest, run) => {
    if (
      run.ordinal <= turnCount ||
      (run.status !== "completed" &&
        run.status !== "interrupted" &&
        run.status !== "failed" &&
        run.status !== "cancelled")
    )
      return latest;
    return latest === undefined || run.ordinal > latest.ordinal ? run : latest;
  }, undefined);
  if (witness === undefined) {
    throw new Error(
      (await getMessages())(msg("The thread has changed. Select a message to rewind again.")),
    );
  }
  return new Promise<ReadonlyArray<string>>((resolve, reject) => {
    let settled = false;
    let accepted = false;
    let unsubscribe = () => {};
    let timeout: ReturnType<typeof globalThis.setTimeout> | undefined;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      if (timeout !== undefined) globalThis.clearTimeout(timeout);
      unsubscribe();
      if (error !== undefined) return reject(error);
      const unrestored = readProjection()?.thread.rollbackUnrestored;
      resolve(unrestored?.requestId === requestId ? unrestored.repositories : []);
    };
    const inspect = () => {
      const thread = readProjection();
      if (!thread) return;
      const failure = thread.thread.rollbackFailure;
      if (failure?.requestId === requestId) {
        finish(new Error(failure.message));
        return;
      }
      if (
        accepted &&
        thread.providerThreads.some(
          (providerThread) =>
            (providerThread.id === providerThreadId ||
              // Claude resets to a fresh root session when rewinding to thread start.
              ((turnCount === 0 || initialProviderThread?.firstRunOrdinal === turnCount + 1) &&
                providerThread.ownerNodeId === null &&
                providerThread.appThreadId === initial?.thread.id &&
                providerThread.providerInstanceId === initialProviderThread?.providerInstanceId &&
                !initialProviderThreadIds.has(providerThread.id))) &&
            providerThread.lastRunOrdinal === (turnCount === 0 ? null : turnCount),
        ) &&
        thread.runs.some((run) => run.id === witness.id && run.status === "rolled_back")
      )
        finish();
    };
    unsubscribe = appAtomRegistry.subscribe(threadAtom, inspect);
    timeout = globalThis.setTimeout(() => {
      finish(translatableError(msg("Timed out waiting for the thread to rewind.")));
    }, timeoutMs);
    Promise.resolve()
      .then(revert)
      .then(() => {
        accepted = true;
        inspect();
      }, finish);
  });
}

type ForkRevertInput = {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly turnCount: number;
  readonly restoreFiles: boolean;
  readonly checkpointId?: NonNullable<ReturnType<typeof findRevertCheckpoint>>["id"];
  readonly scopeId?: NonNullable<ReturnType<typeof findRevertCheckpoint>>["scopeId"];
};

type RestoredAttachments = Awaited<ReturnType<typeof restoreMessageAttachments>>;

/** Puts the message's text and restored files back in the composer and focuses it. */
async function recallIntoComposer(
  threadKey: string,
  message: ForkEditableMessage,
  restored: RestoredAttachments,
  sourceShareId: string,
) {
  const records = (message.context?.records ?? []).map((record) => {
    const fileId =
      "attachmentId" in record ? restored.idByAttachment.get(record.attachmentId) : undefined;
    return fileId === undefined ? record : { ...record, attachmentId: fileId };
  });
  const recalled = reidentifyComposerContext(forkRecalledPromptText(message.text), records, uuidv4);
  await mergeComposerDraftContent(threadKey, {
    text: recalled.text,
    ...(recalled.context.records.length > 0 ? { context: recalled.context } : {}),
    attachments: restored.attachments,
    // Marks the merge as an import, so restored files that had no chip get one.
    sourceShareId,
  });
  await flushComposerDrafts();
  for (const listener of focusListeners.get(threadKey) ?? []) listener();
}

// Outside the component: React Compiler can't lower try/finally, and this runs from a handler.
async function runEditFromHere(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly message: ForkEditableMessage;
  readonly threadKey: string;
  readonly turnCount: number;
  readonly restoreFiles: boolean;
  readonly revert: (revertInput: ForkRevertInput) => Promise<void>;
}) {
  const m = await getMessages();
  const { environmentId, threadId, message, threadKey, turnCount, restoreFiles } = input;
  if (
    rewindingThreads.has(threadKey) ||
    !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
  )
    return;
  const threadRef = scopeThreadRef(environmentId, threadId);
  setRewinding(threadKey, true);
  let restored: RestoredAttachments | null = null;
  try {
    await waitForComposerDraftsLoaded();
    if (
      getComposerDraftSnapshot(threadKey).attachments.length + message.attachments.length >
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS
    ) {
      throw new Error(
        m(msg("Make room for this message's attachments in the composer before rewinding.")),
      );
    }
    restored = await restoreMessageAttachments(
      environmentId,
      message,
      new AbortController().signal,
    );
    const projection = Option.getOrNull(
      appAtomRegistry.get(environmentThreadDetails.stateAtom(threadRef)).data,
    );
    const checkpoint = findRevertCheckpoint(projection, turnCount);
    const commandId = CommandId.make(uuidv4());
    const unrestored = await waitForRewind(threadRef, turnCount, commandId, () =>
      input.revert({
        commandId,
        threadId,
        turnCount,
        restoreFiles,
        ...(checkpoint === undefined
          ? {}
          : { checkpointId: checkpoint.id, scopeId: checkpoint.scopeId }),
      }),
    );
    await recallIntoComposer(threadKey, message, restored, `cx-edit-from-here:${commandId}`);
    restored = null;
    if (unrestored.length > 0) {
      Dialog.alert(
        m(msg("Some repositories were not rewound")),
        m(
          msg`${plural(
            { count: unrestored.length },
            {
              one: part`${{ repositories: unrestored.join(", ") }} had no snapshot from before these turns, so it keeps the changes. Check the uncommitted changes there.`,
              other: part`${{ repositories: unrestored.join(", ") }} had no snapshot from before these turns, so they keep the changes. Check the uncommitted changes there.`,
            },
          )}`,
        ),
      );
    }
  } catch (error) {
    const kept = restored;
    restored = null;
    const reason = errorDisplayMessage(error, m) ?? m(msg("Please try again."));
    if (kept === null) {
      Dialog.alert(m(msg("Could not edit from here")), reason);
      return;
    }
    // The thread was not rewound, so offer the message back as a new one rather than a dead end.
    Dialog.alert(m(msg("Could not edit from here")), reason, [
      {
        text: m(msg("Cancel")),
        style: "cancel",
        onPress: () => void discardAttachments(kept.attachments),
      },
      {
        text: m(msg("Edit as new message")),
        onPress: () =>
          void recallIntoComposer(threadKey, message, kept, `cx-edit-as-new:${uuidv4()}`).catch(
            () => discardAttachments(kept.attachments),
          ),
      },
    ]);
  } finally {
    setRewinding(threadKey, false);
  }
}

export function ForkEditFromHereButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly message: ForkEditableMessage;
  readonly tintColor: ColorValue;
}) {
  const gt = useGT();
  const threadKey = scopedThreadKey(props.environmentId, props.threadId);
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const state = useAtomValue(rewindStateFamily(`${props.environmentId}\u0000${props.threadId}`));
  const revertCheckpoint = useAtomCommand(threadEnvironment.revertCheckpoint, {
    label: "edit from here",
    reportFailure: false,
  });
  const [rewinding, setRewindingState] = useState(() => rewindingThreads.has(threadKey));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the module-level set of threads mid-rewind, which lives outside React
  useEffect(() => {
    const listener = () => setRewindingState(rewindingThreads.has(threadKey));
    rewindingListeners.add(listener);
    listener();
    return () => {
      rewindingListeners.delete(listener);
    };
  }, [threadKey]);

  const turnCount = forkRewindTargetForMessage(state, props.message);
  if (!canOperate || turnCount === null) return null;
  const disabled = state.working || rewinding;

  const run = (restoreFiles: boolean) =>
    runEditFromHere({
      environmentId: props.environmentId,
      threadId: props.threadId,
      message: props.message,
      threadKey,
      turnCount,
      restoreFiles,
      revert: async (revertInput) => {
        const result = await revertCheckpoint({
          environmentId: props.environmentId,
          input: revertInput,
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      },
    });

  const onPress = () => {
    if (state.working) {
      Dialog.alert(gt`Stop the agent first`, gt`You can edit from here once the agent stops.`);
      return;
    }
    void Haptics.selectionAsync();
    const projection = appAtomRegistry.get(
      environmentThreadDetails.quietThreadAtom(scopeThreadRef(props.environmentId, props.threadId)),
    )?.projection;
    const canRestoreFiles =
      projection != null &&
      projection.thread.worktreePath !== null &&
      rewindFileRestore({
        projection,
        checkpoint: findRevertCheckpoint(projection, turnCount),
        taskFolder: undefined,
      }) === "files";
    Alert.alert(
      gt`Edit from here?`,
      canRestoreFiles
        ? gt`Rewind chat to before this message. Your prompt and attachments return to the composer. “Revert files too” also undoes your own edits.`
        : gt`Rewind chat to before this message. Your prompt and attachments return to the composer.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        ...(canRestoreFiles
          ? [
              {
                text: gt`Revert files too`,
                style: "destructive" as const,
                onPress: () => void run(true),
              },
            ]
          : []),
        { text: gt`Revert and keep changes`, onPress: () => void run(false) },
      ],
    );
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Edit from here`}
      accessibilityState={{ disabled }}
      hitSlop={8}
      className="size-7 items-center justify-center"
      style={disabled ? { opacity: 0.4 } : undefined}
      disabled={rewinding}
      onPress={onPress}
    >
      <SymbolView name="pencil" size={14} tintColor={props.tintColor} />
    </Pressable>
  );
}
