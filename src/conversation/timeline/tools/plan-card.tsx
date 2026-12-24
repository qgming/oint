import { Text, View } from "nsh";
import { Icon } from "../../../design/icons";
import { t } from "../../../i18n";
import type { ToolPlan } from "../tool-presentation";
import { Trace, TraceCollapsible, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "../trace";
import { detailOpen } from "./shared";

export function PlanDetails(props: { id: string; steps: ToolPlan; explanation: string; streaming: boolean }) {
  const open = detailOpen(`plan-${props.id}`);
  const completed = () => props.steps.filter((step) => step.status === "completed").length;
  const active = () => props.steps.some((step) => step.status === "in_progress");
  const percent = () => props.steps.length ? Math.round((completed() / props.steps.length) * 100) : 0;

  return (
    <Trace testID={`tool-plan-${props.id}`}>
      <TraceCollapsible
        testID={`tool-plan-toggle-${props.id}`}
        open={open() ?? false}
        onToggle={() => open.set(!open())}
        accessibilityLabel={t("timeline.detail.plan")}
        status={active() ? (props.streaming ? "running" : "pending") : undefined}
        trigger={
          <>
            <TraceIcon><Icon name="route" size={16} /></TraceIcon>
            <TraceTitle running={active() && props.streaming}>{t("timeline.detail.plan")}</TraceTitle>
            <TraceDescription>{`${completed()}/${props.steps.length}`}</TraceDescription>
          </>
        }
        contentClass="gap-2"
      >
        <View class="min-w-0 gap-2 rounded-lg border border-input bg-card/60 px-2.5 py-2 dark:bg-input/30">
          <View class="h-1 w-full overflow-hidden rounded-full bg-muted/80">
            <View class="h-full rounded-full bg-[#157347] dark:bg-[#3fb950]" style={{ width: `${percent()}%` }} />
          </View>
          {!!props.explanation && <Text class="text-xs leading-5 text-muted-foreground">{props.explanation}</Text>}
          <View class="gap-1.5">
            {props.steps.map((step) => {
              const stepStatus = step.status === "in_progress"
                ? (props.streaming ? "running" : "pending")
                : step.status === "pending"
                  ? "pending"
                  : undefined;
              const icon = step.status === "completed" ? "completed" : step.status === "in_progress" ? "circleDot" : "circle";
              const iconTone = step.status === "completed"
                ? "text-[#157347] dark:text-[#3fb950]"
                : step.status === "in_progress"
                  ? "text-primary"
                  : "text-muted-foreground/70";
              return (
                <TraceLine status={stepStatus}>
                  <TraceIcon><Icon name={icon} size={14} class={iconTone} /></TraceIcon>
                  <TraceTitle wrap running={stepStatus === "running"}>{step.text}</TraceTitle>
                </TraceLine>
              );
            })}
          </View>
        </View>
      </TraceCollapsible>
    </Trace>
  );
}
