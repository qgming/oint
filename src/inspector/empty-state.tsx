import { Scroll, Text, View, type JSX } from "nsh";
import { Icon, type IconName } from "../design/icons";

export function InspectorEmptyState(props: {
  icon: IconName;
  message: string;
  testID?: string;
  messageTestID?: string;
  liveRegion?: "polite" | "assertive" | "none";
  children?: JSX.Element;
}) {
  return (
    <Scroll class="min-h-0 flex-1" contentClass="grow">
      <View testID={props.testID} class="min-h-full items-center justify-center p-5">
        <View class="max-w-[260px] items-center gap-3">
          <Icon name={props.icon} size={24} class="text-muted-foreground" />
          <Text
            testID={props.messageTestID}
            accessibilityLiveRegion={props.liveRegion}
            class="text-center text-xs leading-5 text-muted-foreground"
          >
            {props.message}
          </Text>
          {props.children}
        </View>
      </View>
    </Scroll>
  );
}
