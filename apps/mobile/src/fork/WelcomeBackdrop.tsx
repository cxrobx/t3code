// The full-screen nebula behind Welcome. It is the launch splash's image without CX, drawn the same
// way (cover, centred), so Welcome opens exactly on the splash; then a fade to the background rises
// under the buttons so their text stays readable. fork/welcome-art.py draws both images.
import { Image, type ImageRef } from "expo-image";
import { useEffect } from "react";
import { StyleSheet } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";

import { useControlTheme } from "../components/ui/useControlTheme";
import { useLaunchSplashHidden } from "../lib/launch-splash";

type Scheme = "light" | "dark";
const sources = {
  dark: {
    backdrop: require("../../assets/fork/welcome-backdrop-dark.jpg"),
    scrim: require("../../assets/fork/welcome-scrim-dark.png"),
  },
  light: {
    backdrop: require("../../assets/fork/welcome-backdrop-light.jpg"),
    scrim: require("../../assets/fork/welcome-scrim-light.png"),
  },
} satisfies Record<Scheme, Record<"backdrop" | "scrim", number>>;

const decoded: Partial<Record<Scheme, { backdrop: ImageRef; scrim: ImageRef }>> = {};

/** Decodes the backdrop with the rest of the welcome art, so it draws in Welcome's first frame. */
export async function preloadWelcomeBackdrop(scheme: Scheme) {
  if (decoded[scheme]) return;
  const [backdrop, scrim] = await Promise.all([
    Image.loadAsync(sources[scheme].backdrop),
    Image.loadAsync(sources[scheme].scrim),
  ]);
  decoded[scheme] = { backdrop, scrim };
}

export function WelcomeBackdrop() {
  const { colorScheme } = useControlTheme();
  const splashHidden = useLaunchSplashHidden();
  const scrim = useSharedValue(0);
  const scrimStyle = useAnimatedStyle(() => ({ opacity: scrim.get() }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The fade starts once the launch splash is gone, so Welcome's first frame still matches it.
  useEffect(() => {
    if (splashHidden) {
      scrim.set(withDelay(250, withTiming(1, { duration: 700, easing: Easing.out(Easing.cubic) })));
    }
  }, [scrim, splashHidden]);

  const art = decoded[colorScheme];
  return (
    <>
      <Image
        accessible={false}
        pointerEvents="none"
        source={art?.backdrop ?? sources[colorScheme].backdrop}
        contentFit="cover"
        allowDownscaling={false}
        transition={null}
        style={StyleSheet.absoluteFill}
      />
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, scrimStyle]}>
        <Image
          accessible={false}
          source={art?.scrim ?? sources[colorScheme].scrim}
          contentFit="fill"
          transition={null}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
    </>
  );
}
