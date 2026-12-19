import { Text } from "nsh";
import { Tooltip } from "nsh/base";

export function Hint(props: { text?: string }) {
  return <Tooltip disabled={!props.text} class="max-w-80 rounded-md border border-border bg-popover px-2.5 py-1.5 shadow-sm">
    <Text class="text-xs leading-4 text-popover-foreground">{props.text}</Text>
  </Tooltip>;
}
