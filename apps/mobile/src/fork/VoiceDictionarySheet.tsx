import { useAtomValue } from "@effect/atom-react";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../components/ui/AppText";
import { Button } from "../components/ui/Button";
import { Chip } from "../components/ui/Chip";
import * as Dialog from "../components/ui/Dialog";
import { EmptyState } from "../components/ui/EmptyState";
import { ListRow } from "../components/ui/ListRow";
import { ListSection } from "../components/ui/ListSection";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { Sheet } from "../components/ui/Sheet";
import { SheetScrollView } from "../components/ui/SheetScrollView";
import { ThreadSwipeable } from "../features/home/thread-swipe-actions";
import { SettingsSection } from "../features/settings/components/SettingsSection";
import { cn } from "../lib/cn";
import { uuidv4 } from "../lib/uuid";
import {
  addReplacementRule,
  addVocabularyWords,
  removeReplacementRule,
  removeReplacementTrigger,
  removeVocabularyWord,
  updateReplacementRule,
  type ForkVoiceDictionary,
  type ForkWordReplacement,
} from "./voiceDictionaryModel";
import {
  forkVoiceDictionaryAtom,
  resetForkVoiceDictionaryToVoiceInk,
  saveForkVoiceDictionary,
} from "./voiceDictionaryStorage";

type DictionaryTab = "replacements" | "vocabulary";

/** CX fork: VoiceInk-style dictionary row in Settings → Voice. */
export function ForkVoiceDictionarySection() {
  const gt = useGT();
  const dictionary = useAtomValue(forkVoiceDictionaryAtom);
  const [open, setOpen] = useState(false);
  const count = dictionary.replacements.length + dictionary.vocabulary.length;

  return (
    <>
      <SettingsSection>
        <ListRow
          icon="textformat"
          label={gt`Dictionary`}
          description={gt`Word replacements and custom vocabulary`}
          detail={String(count)}
          onPress={() => setOpen(true)}
        />
      </SettingsSection>
      {open ? (
        <VoiceDictionarySheet dictionary={dictionary} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function VoiceDictionarySheet(props: {
  readonly dictionary: ForkVoiceDictionary;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { dictionary } = props;
  const [tab, setTab] = useState<DictionaryTab>("replacements");
  const [originalsDraft, setOriginalsDraft] = useState("");
  const [replacementDraft, setReplacementDraft] = useState("");
  const [replacementError, setReplacementError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editOriginals, setEditOriginals] = useState("");
  const [editReplacement, setEditReplacement] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [vocabularyDraft, setVocabularyDraft] = useState("");
  const [vocabularyNotice, setVocabularyNotice] = useState<string | null>(null);

  const handleAddReplacement = () => {
    const result = addReplacementRule(dictionary, originalsDraft, replacementDraft, uuidv4());
    if (!result.ok) {
      setReplacementError(
        result.reason === "duplicate-trigger"
          ? gt`“${{ trigger: result.trigger ?? "" }}” already has a replacement rule.`
          : result.reason === "empty-original"
            ? gt`Enter at least one original word or phrase.`
            : gt`Enter the replacement text.`,
      );
      return;
    }
    saveForkVoiceDictionary(result.dictionary);
    setOriginalsDraft("");
    setReplacementDraft("");
    setReplacementError(null);
    void Haptics.selectionAsync();
  };

  const startEditing = (rule: ForkWordReplacement) => {
    setEditingId(rule.id);
    setEditOriginals(rule.originals.join(", "));
    setEditReplacement(rule.replacement);
    setEditError(null);
  };

  const cancelEditing = () => {
    setEditingId(null);
    setEditError(null);
  };

  const saveEdit = (id: string) => {
    const result = updateReplacementRule(dictionary, id, editOriginals, editReplacement);
    if (!result.ok) {
      setEditError(
        result.reason === "duplicate-trigger"
          ? gt`“${{ trigger: result.trigger ?? "" }}” already belongs to another rule.`
          : result.reason === "empty-original"
            ? gt`Enter at least one original word or phrase.`
            : gt`Enter the replacement text.`,
      );
      return;
    }
    saveForkVoiceDictionary(result.dictionary);
    setEditingId(null);
    setEditError(null);
    void Haptics.selectionAsync();
  };

  const deleteReplacement = (id: string) => {
    saveForkVoiceDictionary(removeReplacementRule(dictionary, id));
    if (editingId === id) cancelEditing();
    void Haptics.selectionAsync();
  };

  const removeTrigger = (rule: ForkWordReplacement, trigger: string) => {
    const next = removeReplacementTrigger(dictionary, rule.id, trigger);
    saveForkVoiceDictionary(next);
    const updated = next.replacements.find((item) => item.id === rule.id);
    if (editingId === rule.id) {
      if (updated) setEditOriginals(updated.originals.join(", "));
      else cancelEditing();
    }
    void Haptics.selectionAsync();
  };

  const handleAddVocabulary = () => {
    const { dictionary: next, added } = addVocabularyWords(dictionary, vocabularyDraft);
    if (added === 0) {
      setVocabularyNotice(
        vocabularyDraft.trim().length === 0
          ? gt`Enter one or more words separated by commas.`
          : gt`Already in your vocabulary.`,
      );
      return;
    }
    saveForkVoiceDictionary(next);
    setVocabularyDraft("");
    setVocabularyNotice(null);
    void Haptics.selectionAsync();
  };

  const handleRemoveVocabulary = (word: string) => {
    saveForkVoiceDictionary(removeVocabularyWord(dictionary, word));
    void Haptics.selectionAsync();
  };

  const confirmReset = () => {
    Dialog.confirm({
      title: gt`Restore ${{ product: "VoiceInk" }} defaults?`,
      message: gt`This replaces your current word replacements and vocabulary with the copied ${{ product: "VoiceInk" }} dictionary.`,
      confirmText: gt`Restore`,
      onConfirm: () => {
        resetForkVoiceDictionaryToVoiceInk();
        cancelEditing();
        setReplacementError(null);
        setVocabularyNotice(null);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      },
    });
  };

  const canAddReplacement = originalsDraft.trim().length > 0 && replacementDraft.trim().length > 0;
  const canAddVocabulary = vocabularyDraft.trim().length > 0;

  return (
    <Sheet title={gt`Dictionary`} onClose={props.onClose}>
      <SheetScrollView
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-2"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <View className="gap-2">
          <SegmentedControl<DictionaryTab>
            options={[
              {
                value: "replacements",
                label: gt`Replacements (${{ count: dictionary.replacements.length }})`,
              },
              {
                value: "vocabulary",
                label: gt`Vocabulary (${{ count: dictionary.vocabulary.length }})`,
              },
            ]}
            selected={tab}
            onSelect={(next) => {
              setTab(next);
              cancelEditing();
            }}
          />
          <Text textRole="footnote" className="px-1 text-foreground-muted">
            {tab === "replacements"
              ? gt`Replaces misheard words or phrases after dictation. Separate multiple triggers with commas.`
              : gt`Helps transcription models and phonetic matching spell names and technical terms your way.`}
          </Text>
        </View>

        {tab === "replacements" ? (
          <>
            <View className="gap-2.5">
              <TextInput
                accessibilityLabel={gt`Original words or phrases`}
                placeholder={gt`Original (comma-separated, e.g. clog code, Cloud Code)`}
                value={originalsDraft}
                onChangeText={(value) => {
                  setOriginalsDraft(value);
                  setReplacementError(null);
                }}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="next"
              />
              <TextInput
                accessibilityLabel={gt`Replacement text`}
                placeholder={gt`Replacement (e.g. Claude Code)`}
                value={replacementDraft}
                onChangeText={(value) => {
                  setReplacementDraft(value);
                  setReplacementError(null);
                }}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="done"
                onSubmitEditing={handleAddReplacement}
              />
              {replacementError !== null ? (
                <Text textRole="footnote" className="px-1 text-danger-foreground">
                  {replacementError}
                </Text>
              ) : null}
              <Button
                label={gt`Add replacement`}
                icon="plus"
                tone="primary"
                fullWidth
                disabled={!canAddReplacement}
                onPress={handleAddReplacement}
              />
            </View>

            {dictionary.replacements.length > 0 ? (
              <ListSection title={gt`Word replacements`}>
                {dictionary.replacements.map((rule, index) => (
                  <ReplacementRuleRow
                    key={rule.id}
                    rule={rule}
                    separated={index > 0}
                    editing={editingId === rule.id}
                    editOriginals={editOriginals}
                    editReplacement={editReplacement}
                    editError={editingId === rule.id ? editError : null}
                    onEditStart={() => startEditing(rule)}
                    onEditCancel={cancelEditing}
                    onEditOriginalsChange={(value) => {
                      setEditOriginals(value);
                      setEditError(null);
                    }}
                    onEditReplacementChange={(value) => {
                      setEditReplacement(value);
                      setEditError(null);
                    }}
                    onEditSave={() => saveEdit(rule.id)}
                    onDelete={() => deleteReplacement(rule.id)}
                    onRemoveTrigger={(trigger) => removeTrigger(rule, trigger)}
                  />
                ))}
              </ListSection>
            ) : (
              <EmptyState
                title={gt`No word replacements`}
                detail={gt`Add misheard words above to automatically rewrite them after dictation.`}
                variant="plain"
              />
            )}
          </>
        ) : (
          <>
            <View className="gap-2.5">
              <TextInput
                accessibilityLabel={gt`Vocabulary words`}
                placeholder={gt`Add words separated by commas`}
                value={vocabularyDraft}
                onChangeText={(value) => {
                  setVocabularyDraft(value);
                  setVocabularyNotice(null);
                }}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="done"
                onSubmitEditing={handleAddVocabulary}
              />
              {vocabularyNotice !== null ? (
                <Text textRole="footnote" className="px-1 text-foreground-muted">
                  {vocabularyNotice}
                </Text>
              ) : null}
              <Button
                label={gt`Add to vocabulary`}
                icon="plus"
                tone="primary"
                fullWidth
                disabled={!canAddVocabulary}
                onPress={handleAddVocabulary}
              />
            </View>

            {dictionary.vocabulary.length > 0 ? (
              <ListSection title={gt`Vocabulary words`}>
                <View className="flex-row flex-wrap gap-2 bg-grouped-card p-3.5">
                  {dictionary.vocabulary.map((word) => (
                    <Chip
                      key={word}
                      label={word}
                      trailingIcon="xmark"
                      accessibilityLabel={gt`Remove ${{ word }}`}
                      onPress={() => handleRemoveVocabulary(word)}
                    />
                  ))}
                </View>
              </ListSection>
            ) : (
              <EmptyState
                title={gt`No vocabulary words`}
                detail={gt`Add names, products, or technical terms to help dictation spell them correctly.`}
                variant="plain"
              />
            )}
          </>
        )}

        <Button
          label={gt`Restore ${{ product: "VoiceInk" }} defaults`}
          tone="text"
          fullWidth
          onPress={confirmReset}
        />
      </SheetScrollView>
    </Sheet>
  );
}

function ReplacementRuleRow(props: {
  readonly rule: ForkWordReplacement;
  readonly separated: boolean;
  readonly editing: boolean;
  readonly editOriginals: string;
  readonly editReplacement: string;
  readonly editError: string | null;
  readonly onEditStart: () => void;
  readonly onEditCancel: () => void;
  readonly onEditOriginalsChange: (value: string) => void;
  readonly onEditReplacementChange: (value: string) => void;
  readonly onEditSave: () => void;
  readonly onDelete: () => void;
  readonly onRemoveTrigger: (trigger: string) => void;
}) {
  const gt = useGT();
  const { width: windowWidth } = useWindowDimensions();
  const { rule } = props;

  if (props.editing) {
    return (
      <View
        className={cn(
          "gap-2.5 bg-grouped-card p-3.5",
          props.separated && "border-t border-border-subtle",
        )}
      >
        {rule.originals.length > 1 ? (
          <View className="flex-row flex-wrap gap-1.5">
            {rule.originals.map((trigger) => (
              <Chip
                key={trigger}
                size="small"
                label={trigger}
                trailingIcon="xmark"
                accessibilityLabel={gt`Remove trigger ${{ trigger }}`}
                onPress={() => props.onRemoveTrigger(trigger)}
              />
            ))}
          </View>
        ) : null}
        <TextInput
          accessibilityLabel={gt`Original words or phrases`}
          placeholder={gt`Original (comma-separated)`}
          value={props.editOriginals}
          onChangeText={props.onEditOriginalsChange}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="next"
        />
        <TextInput
          accessibilityLabel={gt`Replacement text`}
          placeholder={gt`Replacement`}
          value={props.editReplacement}
          onChangeText={props.onEditReplacementChange}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={props.onEditSave}
        />
        {props.editError !== null ? (
          <Text textRole="footnote" className="text-danger-foreground">
            {props.editError}
          </Text>
        ) : null}
        <View className="flex-row flex-wrap items-center gap-2 pt-0.5">
          <Button label={gt`Save`} tone="primary" size="compact" onPress={props.onEditSave} />
          <Button label={gt`Cancel`} tone="secondary" size="compact" onPress={props.onEditCancel} />
          <Button label={gt`Delete`} tone="danger" size="compact" onPress={props.onDelete} />
        </View>
      </View>
    );
  }

  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`${{ replacement: rule.replacement }}, from ${{ triggers: rule.originals.join(", ") }}`}
      accessibilityHint={gt`Edit replacement`}
      onPress={props.onEditStart}
      className={cn(
        "gap-1.5 bg-grouped-card px-4 py-3 active:opacity-70",
        props.separated && "border-t border-border-subtle",
      )}
    >
      <View className="flex-row items-center justify-between gap-2">
        <Text className="min-w-0 flex-1 font-t3-medium text-base text-foreground">
          {rule.replacement}
        </Text>
        <SymbolView
          name="pencil"
          size={15}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      </View>
      <View className="flex-row flex-wrap items-center gap-1.5">
        <SymbolView
          name="arrow.left.arrow.right"
          size={12}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
        {rule.originals.map((trigger) => (
          <View key={trigger} className="rounded-lg bg-subtle px-2 py-0.5">
            <Text textRole="caption" className="text-foreground-muted">
              {trigger}
            </Text>
          </View>
        ))}
      </View>
    </Pressable>
  );

  return (
    <ThreadSwipeable
      backgroundColor="transparent"
      fullSwipeAction="primary"
      fullSwipeWidth={windowWidth - 40}
      onDelete={props.onDelete}
      primaryAction={{
        accessibilityLabel: gt`Delete ${{ replacement: rule.replacement }}`,
        destructive: true,
        icon: "trash",
        label: gt`Delete`,
        onPress: props.onDelete,
      }}
      secondaryAction={null}
      threadKey={`fork-dict:${rule.id}`}
      threadTitle={rule.replacement}
    >
      {() => row}
    </ThreadSwipeable>
  );
}
