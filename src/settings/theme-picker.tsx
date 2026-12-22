import { colorScheme, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Icon } from "../design/icons";
import { FOCUS } from "../design/controls";
import { PALETTES, STYLES, type ThemeMode, type ThemeSelection, type ThemeStyle } from "../design/theme";
import { t, type TranslationKey } from "../i18n";

const LABELS: Record<ThemeStyle, TranslationKey> = { classic: "settings.theme.classic", blue: "settings.theme.blue", green: "settings.theme.green", sand: "settings.theme.sand" };

function Preview(props: { style: ThemeStyle }) {
  const palette = () => PALETTES[props.style][colorScheme()];
  return <View accessible={false} class="h-[86px] w-full flex-row overflow-hidden rounded border"
    style={{ backgroundColor: palette().bg, borderColor: palette().line }}>
    <View class="w-[27%] gap-1.5 border-r px-1 py-[9px]" style={{ backgroundColor: palette().sidebar, borderColor: palette().line }}>
      <View class="mb-1 h-1.5 w-1.5 rounded-sm" style={{ backgroundColor: palette().text }} />
      <View class="h-2 rounded-sm" style={{ backgroundColor: palette().accent }} />
      <View class="h-[3px] opacity-40" style={{ backgroundColor: palette().muted }} />
      <View class="h-[3px] opacity-40" style={{ backgroundColor: palette().muted }} />
    </View>
    <View class="min-w-0 flex-1 gap-1 px-1.5 pt-2 pb-[5px]">
      <View class="mb-0.5 h-[3px] w-[38%] opacity-80" style={{ backgroundColor: palette().text }} />
      <View class="h-[9px] w-1/2 self-end rounded-sm" style={{ backgroundColor: palette()["accent-soft"] }} />
      <View class="h-0.5 w-[90%] opacity-55" style={{ backgroundColor: palette().muted }} />
      <View class="h-0.5 w-[62%] opacity-55" style={{ backgroundColor: palette().muted }} />
      <View class="h-2.5 border-l-2" style={{ backgroundColor: palette().soft, borderColor: palette().accent }} />
      <View class="mt-auto h-3.5 flex-row items-center justify-end rounded-[3px] border p-[3px]" style={{ backgroundColor: palette().panel, borderColor: palette().line }}>
        <View class="h-1.5 w-1.5 rounded-sm" style={{ backgroundColor: palette().accent }} />
      </View>
    </View>
  </View>;
}

export function ThemePicker(props: {
  value: ThemeSelection;
  disabled: boolean;
  onChange(mode: ThemeMode, style: ThemeStyle): void;
}) {
  const current = () => props.value[colorScheme()];
  return <View class="gap-3">
    <View class="gap-1">
      <Text class="text-[13px]">{t("settings.theme.title")}</Text>
      <Text class="text-xs leading-5 text-muted-foreground">{t("settings.theme.hint")}</Text>
    </View>
    <View class="flex-row gap-2.5">
      {STYLES.map((style) => <Button testID={"theme-" + style} accessibilityLabel={t(LABELS[style])}
        selected={current() === style} disabled={props.disabled}
        class={"min-w-0 flex-1 gap-2.5 rounded-[9px] border-0 bg-muted-surface p-1.5 pb-[9px] hover:bg-accent dark:hover:bg-muted/50 selected:bg-muted-surface " + FOCUS}
        onPress={() => props.onChange(colorScheme(), style)}>
        <Preview style={style} />
        <View class="flex-row items-center justify-between px-[3px]">
          <Text class="text-xs leading-[18px]">{t(LABELS[style])}</Text>
          {current() === style && <Icon name="check" size={14} />}
        </View>
      </Button>)}
    </View>
  </View>;
}
