import { colorScheme, computed, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Icon } from "../design/icons";
import { FOCUS } from "../design/controls";
import { STYLES, themeTokens, type ThemeMode, type ThemeSelection, type ThemeStyle } from "../design/theme";
import { t, type TranslationKey } from "../i18n";

const LABELS: Record<ThemeStyle, TranslationKey> = { classic: "settings.theme.classic", blue: "settings.theme.blue", green: "settings.theme.green", sand: "settings.theme.sand" };

function Preview(props: { style: ThemeStyle }) {
  const palette = computed(() => themeTokens(colorScheme(), props.style));
  return <View testID={"theme-preview-" + props.style} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" class="h-[86px] w-full flex-row overflow-hidden rounded-md border"
    style={{ backgroundColor: palette().background, borderColor: palette().border }}>
    <View class="w-[29%] gap-1.5 border-r px-1 pt-2" style={{ backgroundColor: palette().sidebar, borderColor: palette().border }}>
      <View class="mb-0.5 h-[3px] w-[55%] rounded-full" style={{ backgroundColor: palette()["sidebar-foreground"] }} />
      <View class="h-2.5 justify-center rounded-sm px-[3px]" style={{ backgroundColor: palette().accent }}>
        <View class="h-0.5 w-[70%] rounded-full" style={{ backgroundColor: palette()["accent-foreground"] }} />
      </View>
      <View class="mx-[3px] h-0.5 w-[54%] rounded-full opacity-60" style={{ backgroundColor: palette()["muted-foreground"] }} />
      <View class="mx-[3px] h-0.5 w-[40%] rounded-full opacity-60" style={{ backgroundColor: palette()["muted-foreground"] }} />
    </View>
    <View class="min-w-0 flex-1">
      <View class="h-4 flex-row items-center gap-1.5 px-1.5 pt-1">
        <View class="h-2.5 w-[44%] justify-center rounded-sm px-[3px]" style={{ backgroundColor: palette().accent }}>
          <View class="h-0.5 w-[70%] rounded-full" style={{ backgroundColor: palette()["accent-foreground"] }} />
        </View>
        <View class="h-0.5 w-[17%] rounded-full opacity-60" style={{ backgroundColor: palette()["muted-foreground"] }} />
      </View>
      <View class="min-h-0 flex-1 gap-1.5 p-1.5">
        <View class="h-2.5 w-[52%] justify-center self-end rounded-sm px-[3px]" style={{ backgroundColor: palette()["message-user"] }}>
          <View class="h-0.5 w-[74%] rounded-full opacity-70" style={{ backgroundColor: palette().foreground }} />
        </View>
        <View class="h-0.5 w-[84%] rounded-full opacity-70" style={{ backgroundColor: palette().foreground }} />
        <View class="flex-row items-center gap-1">
          <View class="h-0.5 w-[27%] rounded-full opacity-65" style={{ backgroundColor: palette()["muted-foreground"] }} />
          <View class="h-0.5 w-[33%] rounded-full" style={{ backgroundColor: palette().link }} />
        </View>
        <View class="mt-auto">
          <View class="h-3.5 flex-row items-center justify-between rounded-[3px] border px-[3px]" style={{ backgroundColor: palette().composer, borderColor: palette().input }}>
            <View class="h-px w-[28%] rounded-full opacity-60" style={{ backgroundColor: palette()["muted-foreground"] }} />
            <View class="h-2.5 w-2.5 items-center justify-center rounded-sm" style={{ backgroundColor: palette()["primary-fill"] }}>
              <Text class="text-[8px] leading-none" style={{ color: palette()["primary-foreground"] }}>↑</Text>
            </View>
          </View>
          <View class="mx-1 h-1.5 flex-row items-center justify-between rounded-b-sm px-[3px]" style={{ backgroundColor: palette()["composer-status"] }}>
            <View class="h-px w-[26%] rounded-full opacity-65" style={{ backgroundColor: palette()["muted-foreground"] }} />
            <View class="h-px w-[18%] rounded-full opacity-65" style={{ backgroundColor: palette()["muted-foreground"] }} />
          </View>
        </View>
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
    <View class="flex-row flex-wrap gap-2.5">
      {[STYLES.slice(0, 2), STYLES.slice(2)].map((styles) => <View class="min-w-[208px] flex-1 flex-row gap-2.5">
        {styles.map((style) => <Button testID={"theme-" + style} accessibilityLabel={t(LABELS[style])}
          selected={current() === style} disabled={props.disabled}
          class={`min-w-0 flex-1 gap-2 rounded-[9px] border-0 p-1.5 pb-2 ${current() === style ? "bg-accent text-accent-foreground" : "bg-muted-surface text-foreground hover:bg-hover"} disabled:opacity-40 ${FOCUS}`}
          onPress={() => props.onChange(colorScheme(), style)}>
          <View class="relative w-full">
            <Preview style={style} />
            {current() === style && <View class="absolute right-1 top-1 h-4 w-4 items-center justify-center rounded-full bg-primary-fill text-primary-foreground">
              <Icon name="check" size={11} />
            </View>}
          </View>
          <Text class="text-center text-xs leading-4">{t(LABELS[style])}</Text>
        </Button>)}
      </View>)}
    </View>
  </View>;
}
