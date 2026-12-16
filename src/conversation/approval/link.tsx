import { openUrl, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { QUIET_BUTTON } from "../../design/controls";
import { Icon } from "../../design/icons";

export function authorizationUrl(value: string): string | null {
  if (!value || /[\u0000-\u0020\u007f]/.test(value)) return null;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function ApprovalLink(props: { url: string; disabled: boolean; id: string }) {
  const error = signal("");
  const url = () => authorizationUrl(props.url);
  const open = async () => {
    const target = url();
    if (!target) return;
    error.set("");
    try {
      const result = await openUrl(target);
      if (!result.opened) error.set("无法打开链接，请复制地址到浏览器打开。");
    } catch {
      error.set("无法打开链接，请复制地址到浏览器打开。");
    }
  };
  return <View class="gap-1">
    {!!url() && <Button testID={`approval-link-${props.id}`} class={QUIET_BUTTON + " self-start"}
      disabled={props.disabled} onPress={() => { void open(); }}>
      <Text>打开授权链接</Text><Icon name="external" size={14} />
    </Button>}
    {!!error() && <Text accessibilityLiveRegion="polite" class="text-xs text-destructive">{error()}</Text>}
  </View>;
}
