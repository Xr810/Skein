import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 94.3941 / 56.96;
  return (
    <Svg
      accessibilityLabel="T3"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="15.5309 37 94.3941 56.96"
    >
      <ThemedPath
        d="M62.73 37.00L74.23 47.00L74.23 59.00L62.73 49.00L51.23 59.00L51.23 47.00ZM44.88 54.50L56.38 64.50L56.38 76.50L44.88 66.50L33.38 76.50L33.38 64.50ZM80.58 54.50L92.08 64.50L92.08 76.50L80.58 66.50L69.08 76.50L69.08 64.50ZM27.03 72.00L38.53 82.00L38.53 94.00L27.03 84.00L15.53 94.00L15.53 82.00ZM98.43 72.00L109.93 82.00L109.93 94.00L98.43 84.00L86.93 94.00L86.93 82.00Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
