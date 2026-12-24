import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  reportAtomCommandResult,
  settleAsyncResult,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Notifications from "expo-notifications";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { Linking, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../components/ui/AppText";
import * as Dialog from "../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../components/ui/ScreenScrollView";
import { supportsAgentAwarenessPush } from "../features/agent-awareness/capabilities";
import { requestAgentNotificationPermission } from "../features/agent-awareness/notificationPermissions";
import {
  agentAwarenessNotificationsReady,
  getAgentAwarenessRegistrationStatus,
  refreshAgentAwarenessRegistration,
  subscribeAgentAwarenessRegistrationStatus,
  updateAgentAwarenessRegistrationPreferences,
} from "../features/agent-awareness/remoteRegistration";
import { SettingsScreen } from "../features/settings/components/SettingsScreen";
import { SettingsSection } from "../features/settings/components/SettingsSection";
import { SettingsSwitchRow } from "../features/settings/components/SettingsSwitchRow";
import { makePermissionStatusAtom } from "../lib/permissionStatusAtom";
import { runtime } from "../lib/runtime";
import type { Preferences } from "../persistence/mobile-preferences";
import { mobilePreferencesAtom, saveMobilePreferences } from "../state/preferences";
import { useAtomCommand } from "../state/use-atom-command";
import { forkPushBridgeConfig } from "./pushBridge";

type NotificationStatus = "checking" | "enabled" | "disabled" | "unsupported";

const notificationStatusAtom = makePermissionStatusAtom<NotificationStatus>({
  label: "mobile:fork-push-bridge-notification-permission",
  initial: "checking",
  read: async () => {
    if (Platform.OS !== "ios") return "unsupported";
    const result = await settlePromise(() => Notifications.getPermissionsAsync());
    if (result._tag === "Failure") {
      reportAtomCommandResult(result, { label: "notification permission refresh" });
      return "disabled";
    }
    return result.value.granted ? "enabled" : "disabled";
  },
});

/**
 * CX fork: Settings → Notifications for a build that gets push from the CX Code push bridge rather
 * than T3 Connect. There is no account or environment linking: the bridge reads every thread on the
 * Mac mini's server, so the screen only holds this device's permission and choices.
 */
export function PushBridgeNotificationsSettings() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const notificationStatus = useAtomValue(notificationStatusAtom);
  const setNotificationStatus = useAtomSet(notificationStatusAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const [saving, setSaving] = useState(false);
  const registrationStatus = useSyncExternalStore(
    subscribeAgentAwarenessRegistrationStatus,
    getAgentAwarenessRegistrationStatus,
    () => "unknown" as const,
  );
  const notificationsReady = useSyncExternalStore(
    subscribeAgentAwarenessRegistrationStatus,
    agentAwarenessNotificationsReady,
    () => false,
  );
  const pushAvailable = supportsAgentAwarenessPush();
  const preferences = AsyncResult.isSuccess(preferencesResult) ? preferencesResult.value : null;
  const preferencesReady = preferences !== null && !preferencesResult.waiting;

  const requestNotifications = async () => {
    const result = await settleAsyncResult(() =>
      runtime.runPromiseExit(
        requestAgentNotificationPermission.pipe(
          Effect.tap((permission) =>
            permission.type === "granted" ? refreshAgentAwarenessRegistration() : Effect.void,
          ),
        ),
      ),
    );
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Notifications unavailable`,
        error instanceof Error
          ? (errorDisplayMessage(error, m) ?? error.message)
          : gt`Could not request notification permission.`,
      );
      return;
    }
    if (result.value.type === "granted") {
      setNotificationStatus("enabled");
      if (!agentAwarenessNotificationsReady()) {
        Dialog.alert(
          gt`Couldn't finish enabling notifications`,
          gt`Notification access was granted, but the push bridge on the Mac mini could not be reached. Notifications will start once it is.`,
        );
      }
      return;
    }
    setNotificationStatus(result.value.type === "unsupported" ? "unsupported" : "disabled");
    if (result.value.type === "denied" && !result.value.canAskAgain) {
      Dialog.alert(
        gt`Notifications disabled`,
        gt`Notifications were denied for this app. Open Settings to enable them.`,
        [
          { text: gt`Cancel`, style: "cancel" },
          { text: gt`Open Settings`, onPress: () => void Linking.openSettings() },
        ],
      );
    }
  };

  const handleNotificationsChange = (enabled: boolean) => {
    if (enabled) {
      void requestNotifications();
      return;
    }
    Dialog.alert(
      gt`Disable notifications`,
      gt`Open system Settings to disable notifications for this app.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Open Settings`, onPress: () => void Linking.openSettings() },
      ],
    );
  };

  const savePreference = async (change: Partial<Preferences>) => {
    setSaving(true);
    const saved = await savePreferences(change);
    if (saved._tag === "Success") {
      const registered = await runtime.runPromiseExit(
        updateAgentAwarenessRegistrationPreferences(change),
      );
      if (Exit.isFailure(registered) && !Cause.hasInterruptsOnly(registered.cause)) {
        Dialog.alert(
          gt`Couldn't update notifications`,
          gt`Your choice is saved, but the push bridge on the Mac mini could not be reached. It will apply the next time you open the app.`,
        );
      }
    }
    setSaving(false);
  };

  const statusText =
    registrationStatus === "registered"
      ? gt`Connected to the push bridge on the Mac mini.`
      : registrationStatus === "failed"
        ? gt`Could not reach the push bridge on the Mac mini. Check that it is running and that this device is on the tailnet.`
        : gt`Connecting to the push bridge on the Mac mini…`;

  return (
    <SettingsScreen title={gt`Notifications`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection title={gt`Agent activity`}>
          <SettingsSwitchRow
            icon="bell.badge"
            label={gt`Device Notifications`}
            disabled={
              !pushAvailable ||
              notificationStatus === "checking" ||
              notificationStatus === "unsupported"
            }
            value={pushAvailable && notificationStatus === "enabled" && notificationsReady}
            onValueChange={handleNotificationsChange}
          />
          <SettingsSwitchRow
            icon="person.badge.clock"
            label={gt`Only when a thread needs you`}
            subtitle={gt`Approvals, questions and failures. Finished turns stay quiet.`}
            disabled={!pushAvailable || !preferencesReady || saving}
            value={preferences?.notificationsOnlyWhenNeeded === true}
            onValueChange={(value) => void savePreference({ notificationsOnlyWhenNeeded: value })}
          />
          <SettingsSwitchRow
            icon="bolt.circle"
            label={gt`Live Activity Updates`}
            disabled={!pushAvailable || !preferencesReady || saving}
            value={preferences !== null && preferences.liveActivitiesEnabled !== false}
            onValueChange={(value) => void savePreference({ liveActivitiesEnabled: value })}
          />
          <SettingsSwitchRow
            icon="checkmark.circle"
            label={gt`Show finished threads`}
            subtitle={gt`Threads that finished and you haven't opened. Off, the Live Activity shows only threads that need you and failures.`}
            disabled={
              !pushAvailable ||
              !preferencesReady ||
              saving ||
              preferences?.liveActivitiesEnabled === false
            }
            value={preferences !== null && preferences.liveActivityShowsFinished !== false}
            onValueChange={(value) => void savePreference({ liveActivityShowsFinished: value })}
          />
        </SettingsSection>
        <Text className="text-sm text-foreground-muted">{statusText}</Text>
      </ScrollView>
    </SettingsScreen>
  );
}

/** The Settings list row for this screen, which upstream lists only in builds with T3 Connect. */
export function forkPushBridgeSettingsRows(label: string) {
  if (forkPushBridgeConfig() === null) return [];
  return [
    {
      id: "SettingsNotifications",
      icon: "bell.badge",
      label,
      target: "SettingsNotifications",
    } as const,
  ];
}
