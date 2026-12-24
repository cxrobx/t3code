import { useAtomValue } from "@effect/atom-react";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput as TextInput } from "../components/ui/AppText";
import { Button } from "../components/ui/Button";
import { ErrorBanner } from "../components/ui/ErrorBanner";
import { ListActionRow } from "../components/ui/ListActionRow";
import { ListChoiceRow } from "../components/ui/ListChoiceRow";
import { ListSection } from "../components/ui/ListSection";
import { Sheet } from "../components/ui/Sheet";
import { SheetScrollView } from "../components/ui/SheetScrollView";
import { composerAttachmentInlineUri, isComposerImageAttachment } from "../lib/composerImages";
import { steadyNavigationThreadShellsAtom } from "../state/threads";
import {
  cancelForkShare,
  editForkShareAsDraft,
  forkShareSessionAtom,
  sendForkShare,
  setForkShareNote,
  setForkShareTarget,
  type ShareSession,
} from "./shareSession";

const THREADS_SHOWN = 5;

/** The app sends through `t3 thread send`, which would answer an open question with the share. */
const takesShares = (thread: EnvironmentThreadShell) =>
  thread.archivedAt === null &&
  isListedThreadLineage(thread.lineage) &&
  !thread.hasPendingApprovals &&
  !thread.hasPendingUserInput &&
  !thread.pendingSubagentRequest;

const lastUsed = (thread: EnvironmentThreadShell) => thread.latestUserMessageAt ?? thread.createdAt;

function matchingThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: string | undefined,
  query: string,
): ReadonlyArray<EnvironmentThreadShell> {
  if (environmentId === undefined) return [];
  const words = query.trim().toLowerCase();
  return threads
    .filter(
      (thread) =>
        thread.environmentId === environmentId &&
        takesShares(thread) &&
        (words.length === 0 || thread.title.toLowerCase().includes(words)),
    )
    .sort((left, right) => lastUsed(right).localeCompare(lastUsed(left)))
    .slice(0, THREADS_SHOWN);
}

export function ForkShareHost() {
  const session = useAtomValue(forkShareSessionAtom);
  return session ? <ForkShareSheet key={session.share.id} session={session} /> : null;
}

function SharedItem({ session }: { readonly session: ShareSession }) {
  const read = session.preview === null || session.preview === "failed" ? null : session.preview;
  const images = session.share.attachments.filter(isComposerImageAttachment);
  const title = read?.item.title || read?.title;
  const body = read?.item.excerpt || session.share.text;
  return (
    <View className="gap-3 rounded-2xl bg-grouped-card p-4">
      {images.length > 0 ? (
        <View className="flex-row flex-wrap gap-2">
          {images.map((image) => (
            <Image
              key={image.id}
              source={{
                uri: image.fileUri ?? composerAttachmentInlineUri(image) ?? image.previewUri,
              }}
              style={{ width: 72, height: 96, borderRadius: 10 }}
              contentFit="cover"
              accessibilityIgnoresInvertColors
            />
          ))}
        </View>
      ) : null}
      {title ? (
        <Text textRole="body" className="font-t3-medium text-foreground" numberOfLines={2}>
          {title}
        </Text>
      ) : null}
      {body.trim().length > 0 ? (
        <Text textRole="footnote" className="text-foreground-muted" numberOfLines={5}>
          {body.trim()}
        </Text>
      ) : null}
    </View>
  );
}

function ForkShareSheet({ session }: { readonly session: ShareSession }) {
  const gt = useGT();
  const [allProjects, setAllProjects] = useState(false);
  const [query, setQuery] = useState("");
  const shells = useAtomValue(steadyNavigationThreadShellsAtom);
  const { destinations, preview, target } = session;
  const threads = matchingThreads(shells, destinations?.environmentId, query);
  const projects = destinations?.projects ?? [];
  const titleOf = (key: string) => projects.find((project) => project.key === key)?.title ?? key;
  const suggested = preview === null || preview === "failed" ? null : preview;
  const others = projects.filter((project) => project.key !== suggested?.project);

  return (
    <Sheet title={gt`Send to CX Code`} onClose={cancelForkShare} dismissDisabled={session.sending}>
      <SheetScrollView
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-2"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <SharedItem session={session} />
        <TextInput
          accessibilityLabel={gt`Note`}
          placeholder={gt`Add a note (optional)`}
          value={session.note}
          onChangeText={setForkShareNote}
          editable={!session.sending}
          multiline
        />
        {session.error !== null ? <ErrorBanner message={session.error} /> : null}
        <Button
          label={gt`Send`}
          icon="arrow.up"
          tone="primary"
          fullWidth
          loading={session.sending}
          onPress={() => void sendForkShare()}
        />
        <ListSection title={gt`New thread`}>
          <ListChoiceRow
            label={
              suggested
                ? titleOf(suggested.project)
                : preview === "failed"
                  ? gt`Pick when it is sent`
                  : gt`Choosing a project…`
            }
            description={
              suggested
                ? gt`Suggested: ${{ reason: suggested.reason }}`
                : preview === "failed"
                  ? gt`The suggestion did not load. You can still send, or pick a project.`
                  : gt`You can send now and it goes to the best match.`
            }
            meta={
              preview === null ? (
                <View className="items-start pt-1">
                  <AppActivityIndicator colorClassName="accent-icon" />
                </View>
              ) : undefined
            }
            selected={target.kind === "suggested"}
            disabled={session.sending}
            onPress={() => setForkShareTarget({ kind: "suggested" })}
          />
          {others
            .filter(
              (project) => allProjects || (target.kind === "project" && target.key === project.key),
            )
            .map((project) => (
              <ListChoiceRow
                key={project.key}
                label={project.title}
                separated
                selected={target.kind === "project" && target.key === project.key}
                disabled={session.sending}
                onPress={() => setForkShareTarget({ kind: "project", key: project.key })}
              />
            ))}
          {others.length > 0 ? (
            <ListActionRow
              icon={allProjects ? "chevron.up" : "chevron.down"}
              label={allProjects ? gt`Show fewer projects` : gt`Another project`}
              disabled={session.sending}
              onPress={() => setAllProjects((open) => !open)}
            />
          ) : null}
        </ListSection>
        {destinations ? (
          <View className="gap-3">
            <TextInput
              accessibilityLabel={gt`Find a thread`}
              placeholder={gt`Find a thread`}
              value={query}
              onChangeText={setQuery}
              autoCorrect={false}
              autoCapitalize="none"
              clearButtonMode="while-editing"
            />
            {threads.length > 0 ? (
              <ListSection title={gt`Or add to a thread`}>
                {threads.map((thread, index) => (
                  <ListChoiceRow
                    key={thread.id}
                    label={thread.title}
                    separated={index > 0}
                    selected={target.kind === "thread" && target.threadId === thread.id}
                    disabled={session.sending}
                    onPress={() => setForkShareTarget({ kind: "thread", threadId: thread.id })}
                  />
                ))}
              </ListSection>
            ) : (
              <Text textRole="footnote" className="px-4 text-foreground-muted">
                {gt`No matching threads`}
              </Text>
            )}
          </View>
        ) : null}
        <Button
          label={gt`Edit as a draft instead`}
          tone="text"
          fullWidth
          disabled={session.sending}
          onPress={editForkShareAsDraft}
        />
      </SheetScrollView>
    </Sheet>
  );
}
