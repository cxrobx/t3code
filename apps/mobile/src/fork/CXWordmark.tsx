import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

/** CX fork: the header's "CX" in Montserrat Bold at T3Wordmark's scale, a drop-in for it. */
export function CXWordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 108.65 / 57.88;
  return (
    <Svg
      accessibilityLabel="CX"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="3.14 36.06 108.65 57.88"
    >
      <ThemedPath
        d="M33.47 93.94Q26.94 93.94 21.39 91.82Q15.84 89.7 11.76 85.81Q7.68 81.91 5.41 76.62Q3.14 71.34 3.14 65Q3.14 58.66 5.41 53.38Q7.68 48.09 11.79 44.19Q15.89 40.3 21.44 38.18Q26.99 36.06 33.52 36.06Q40.79 36.06 46.7 38.58Q52.6 41.09 56.56 45.95L48.26 53.65Q45.4 50.39 41.87 48.71Q38.34 47.04 34.14 47.04Q30.22 47.04 26.95 48.34Q23.68 49.64 21.28 52.03Q18.89 54.43 17.57 57.73Q16.24 61.03 16.24 65Q16.24 68.97 17.57 72.27Q18.89 75.57 21.28 77.97Q23.68 80.36 26.95 81.66Q30.22 82.96 34.14 82.96Q38.34 82.96 41.87 81.29Q45.4 79.61 48.26 76.3L56.56 84Q52.6 88.83 46.7 91.38Q40.79 93.94 33.47 93.94ZM55.2 93 79.24 59.76 79.21 69.24 56.21 37H70.89L86.8 59.44L80.66 59.52L96.4 37H110.44L87.54 68.67V59.41L111.79 93H96.85L80.36 69.26L86.28 69.23L70.06 93Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
