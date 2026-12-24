import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useMemo, useState } from "react";
import { type ColorValue, Pressable, View } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../components/ui/AppText";
import { Button } from "../components/ui/Button";
import { ListChoiceRow } from "../components/ui/ListChoiceRow";
import { ListSection } from "../components/ui/ListSection";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { Sheet } from "../components/ui/Sheet";
import { SheetScrollView } from "../components/ui/SheetScrollView";
import { appAtomRegistry } from "../state/atom-registry";
import { forkVoiceRewriteUrl } from "./serviceUrls";
import { findVoiceDrafts, MAX_DRAFT_LENGTH } from "./voiceDrafts";
import { rewriteInVoice, type VoiceChannel } from "./voiceRewrite";

const voiceDraftsAtom = Atom.make<ReadonlyArray<string> | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:fork-voice-drafts"),
);

/** CX fork: on a reply that holds a drafted message, opens it in Voice Rewrite. */
export function VoiceDraftButton(props: {
  readonly markdown: string;
  readonly iconColor: ColorValue;
  readonly buttonSize: number;
  readonly iconSize: number;
}) {
  const gt = useGT();
  const drafts = useMemo(
    () => (forkVoiceRewriteUrl() === null ? [] : findVoiceDrafts(props.markdown)),
    [props.markdown],
  );
  if (drafts.length === 0) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Make it sound like me`}
      hitSlop={6}
      onPress={() => {
        void Haptics.selectionAsync();
        appAtomRegistry.set(voiceDraftsAtom, drafts);
      }}
      className="items-center justify-center"
      style={{ width: props.buttonSize, height: props.buttonSize }}
    >
      <SymbolView
        name="quote.bubble"
        size={props.iconSize}
        tintColor={props.iconColor}
        type="monochrome"
      />
    </Pressable>
  );
}

export function VoiceDraftHost() {
  const drafts = useAtomValue(voiceDraftsAtom);
  return drafts ? <VoiceDraftSheet drafts={drafts} /> : null;
}

function VoiceDraftSheet({ drafts }: { readonly drafts: ReadonlyArray<string> }) {
  const gt = useGT();
  const [draft, setDraft] = useState(drafts.at(-1) ?? "");
  const [channel, setChannel] = useState<VoiceChannel>("casual text");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // The text before the last rewrite, to go back to.
  const [before, setBefore] = useState<string | null>(null);
  const text = draft.trim();

  const replace = (next: string) => {
    setDraft(next);
    setCopied(false);
  };
  const rewrite = async () => {
    setBusy(true);
    setMessage(null);
    const result = await rewriteInVoice(text, channel);
    setBusy(false);
    switch (result.kind) {
      case "rewritten":
        setBefore(draft);
        replace(result.text);
        setMessage(result.notice);
        return;
      case "kept":
        setMessage(result.notice ?? gt`It kept your wording.`);
        return;
      case "busy":
        setMessage(gt`It is rewriting something else. Try again in a moment.`);
        return;
      case "failed":
        setMessage(gt`Could not reach Voice Rewrite. Check Tailscale, then try again.`);
        return;
    }
  };

  return (
    <Sheet
      title={gt`Make it sound like me`}
      onClose={() => appAtomRegistry.set(voiceDraftsAtom, null)}
    >
      <SheetScrollView
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-2"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {drafts.length > 1 ? (
          <ListSection title={gt`Drafts in this reply`}>
            {drafts.map((option, index) => (
              <ListChoiceRow
                key={option}
                label={option.length > 70 ? `${option.slice(0, 70).trimEnd()}…` : option}
                separated={index > 0}
                selected={option === draft}
                disabled={busy}
                onPress={() => {
                  replace(option);
                  setBefore(null);
                  setMessage(null);
                }}
              />
            ))}
          </ListSection>
        ) : null}
        <SegmentedControl<VoiceChannel>
          options={[
            { value: "casual text", label: gt`Text` },
            { value: "outreach DM", label: gt`DM` },
          ]}
          selected={channel}
          onSelect={setChannel}
        />
        <TextInput
          accessibilityLabel={gt`Draft`}
          value={draft}
          onChangeText={replace}
          editable={!busy}
          multiline
        />
        {message !== null ? (
          <Text
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            textRole="footnote"
            className="text-foreground-muted"
          >
            {message}
          </Text>
        ) : null}
        {text.length > MAX_DRAFT_LENGTH ? (
          <Text textRole="footnote" className="text-danger-foreground">
            {gt`Voice Rewrite takes up to 1,200 characters.`}
          </Text>
        ) : null}
        <View className="gap-3">
          <Button
            label={before === null ? gt`Rewrite` : gt`Rewrite again`}
            tone="primary"
            fullWidth
            loading={busy}
            disabled={text.length === 0 || text.length > MAX_DRAFT_LENGTH}
            onPress={() => void rewrite()}
          />
          <Button
            label={copied ? gt`Copied` : gt`Copy`}
            icon="doc.on.doc"
            fullWidth
            disabled={text.length === 0 || busy}
            onPress={() => {
              void Clipboard.setStringAsync(text).then(() => setCopied(true));
              void Haptics.selectionAsync();
            }}
          />
          {before !== null ? (
            <Button
              label={gt`Go back to the earlier version`}
              tone="text"
              fullWidth
              disabled={busy}
              onPress={() => {
                replace(before);
                setBefore(null);
                setMessage(null);
              }}
            />
          ) : null}
        </View>
      </SheetScrollView>
    </Sheet>
  );
}
