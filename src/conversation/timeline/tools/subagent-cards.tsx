import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import { FOCUS } from "../../../design/controls";
import { AgentIcon, Icon } from "../../../design/icons";
import { t } from "../../../i18n";
import { MarkdownView } from "../markdown-view";
import type { ToolAgentPresentation, ToolCapabilities, ToolDelegateList } from "../tool-presentation";
import { StatusPill } from "./shared";

function looksLikeLaunchReceipt(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  return /^(?:async agent launched|started the background subagent)/i.test(trimmed) || /^\s*[\[{]/.test(trimmed);
}

export function CapabilitiesCard(props: { id: string; capabilities: ToolCapabilities }) {
  return (
    <View testID={`tool-capabilities-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="cpu" size={14} class="text-primary" />
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{t("timeline.detail.capabilitiesTitle")}</Text>
        <Text class="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
          {`${props.capabilities.backends.filter((b) => b.enabled && b.available).length}/${props.capabilities.backends.length}`}
        </Text>
      </View>

      <View class="min-w-0 gap-1.5 p-2">
        {props.capabilities.backends.map((backend) => {
          const stateText = !backend.enabled
            ? t("timeline.detail.capabilitiesDisabled")
            : backend.available
              ? t("timeline.detail.capabilitiesReady")
              : t("timeline.detail.capabilitiesUnavailable");
          const stateKey = !backend.enabled ? "disabled" : backend.available ? "ready" : "unavailable";
          return (
            <View class="min-w-0 gap-1 rounded-md border border-border/50 bg-muted/25 px-2.5 py-1.5">
              <View class="min-w-0 flex-row items-center gap-2">
                <AgentIcon backend={backend.id} size={14} />
                <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{backend.label}</Text>
                {backend.liveSteering && (
                  <Text class="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] leading-3.5 font-medium text-primary">
                    {t("timeline.detail.capabilitiesSteer")}
                  </Text>
                )}
                {backend.modelCount > 0 && (
                  <Text class="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
                    {t("timeline.detail.capabilitiesModels", { count: backend.modelCount })}
                  </Text>
                )}
                <StatusPill text={stateText} status={stateKey} />
              </View>
              {(!!backend.defaultModel || !!backend.error) && (
                <View class="min-w-0 flex-row flex-wrap items-center gap-1.5 pl-[22px]">
                  {!!backend.defaultModel && (
                    <Text class="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] leading-3.5 text-muted-foreground">
                      {backend.defaultModel}
                    </Text>
                  )}
                  {!!backend.error && (
                    <Text class="min-w-0 flex-1 truncate text-[11px] text-destructive">{backend.error}</Text>
                  )}
                </View>
              )}
            </View>
          );
        })}

        {(props.capabilities.sendModes.length > 0 || props.capabilities.workspaces.length > 0) && (
          <View class="min-w-0 flex-row flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/40 pt-1.5">
            {props.capabilities.sendModes.length > 0 && (
              <View class="flex-row items-center gap-1">
                <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.capabilitiesModes")}:</Text>
                <Text class="font-mono text-[10px] text-foreground">{props.capabilities.sendModes.join(" · ")}</Text>
              </View>
            )}
            {props.capabilities.workspaces.length > 0 && (
              <View class="flex-row items-center gap-1">
                <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.capabilitiesWorkspaces")}:</Text>
                <Text class="font-mono text-[10px] text-foreground">{props.capabilities.workspaces.join(" · ")}</Text>
              </View>
            )}
          </View>
        )}
      </View>
    </View>
  );
}

export function DelegateListCard(props: {
  id: string;
  list: ToolDelegateList;
  onInspectAgent?(id: string): void;
}) {
  const empty = () => !props.list.agents.length && !props.list.tasks.length;
  return (
    <View testID={`tool-delegate-list-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="listChecks" size={14} class="text-primary" />
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{t("timeline.tool.delegateList")}</Text>
        {props.list.agents.length > 0 && (
          <Text class="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
            {`${props.list.agents.length} ${t("timeline.detail.delegateAgents")}`}
          </Text>
        )}
        {props.list.tasks.length > 0 && (
          <Text class="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
            {`${props.list.tasks.length} ${t("timeline.detail.delegateTasks")}`}
          </Text>
        )}
      </View>

      <View class="min-w-0 gap-2 p-2">
        {empty() ? (
          <Text class="px-0.5 text-xs text-muted-foreground">{t("timeline.detail.delegateEmpty")}</Text>
        ) : (
          <>
            {props.list.agents.length > 0 && (
              <View class="min-w-0 gap-1">
                <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.delegateAgents")}</Text>
                <View class="min-w-0 gap-1">
                  {props.list.agents.map((agent) => (
                    <View class="min-w-0 flex-row items-center gap-2 rounded-md border border-border/50 bg-muted/25 px-2 py-1.5">
                      <AgentIcon backend={agent.backend} size={14} />
                      <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">@{agent.name}</Text>
                      {!!agent.role && <Text class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 text-muted-foreground">{agent.role}</Text>}
                      <StatusPill text={agent.status} />
                      {!!agent.id && !!props.onInspectAgent && (
                        <Button
                          class={`h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground ${FOCUS}`}
                          accessibilityLabel={t("timeline.viewExecution", { title: agent.name })}
                          onPress={() => props.onInspectAgent?.(agent.id)}
                        >
                          <Icon name="arrowUpRight" size={12} />
                        </Button>
                      )}
                    </View>
                  ))}
                </View>
              </View>
            )}

            {props.list.tasks.length > 0 && (
              <View class="min-w-0 gap-1">
                <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.delegateTasks")}</Text>
                <Scroll class="max-h-60" contentClass="gap-1">
                  {props.list.tasks.map((task) => (
                    <View class="min-w-0 gap-1 rounded-md border border-border/50 bg-muted/25 px-2 py-1.5">
                      <View class="min-w-0 flex-row items-center gap-1.5">
                        {!!task.backend && <AgentIcon backend={task.backend} size={13} />}
                        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                          {task.name ? `@${task.name}` : task.taskId}
                        </Text>
                        <StatusPill text={task.status} />
                        {!!task.childSessionId && !!props.onInspectAgent && (
                          <Button
                            class={`h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground ${FOCUS}`}
                            accessibilityLabel={t("timeline.viewExecution", { title: task.name || task.taskId })}
                            onPress={() => props.onInspectAgent?.(task.childSessionId)}
                          >
                            <Icon name="arrowUpRight" size={12} />
                          </Button>
                        )}
                      </View>
                      {!!task.task && <Text class="line-clamp-2 text-[11px] leading-4 text-muted-foreground">{task.task}</Text>}
                    </View>
                  ))}
                </Scroll>
              </View>
            )}
          </>
        )}
      </View>
    </View>
  );
}

export function SubagentStepBody(props: {
  action: "dispatch" | "sent" | "received" | "other";
  taskText: string;
  replyText: string;
  agent?: ToolAgentPresentation;
  streaming: boolean;
}) {
  const showDualSections = () => props.action === "dispatch"
    && !!props.taskText.trim()
    && !!props.replyText.trim()
    && props.replyText.trim() !== props.taskText.trim()
    && !looksLikeLaunchReceipt(props.replyText);

  const primaryText = () => props.action === "dispatch" ? props.taskText : (props.replyText || props.taskText);

  return (
    <View class="min-w-0 gap-2">
      {showDualSections() ? (
        <View class="min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
          <View class="min-w-0 gap-1 px-2.5 py-2">
            <View class="flex-row items-center gap-1.5">
              <Icon name="send" size={11} class="text-muted-foreground" />
              <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.agentTask")}</Text>
            </View>
            <MarkdownView markdown={props.taskText} streaming={props.streaming} muted />
          </View>
          <View class="min-w-0 gap-1 border-t border-border/50 bg-muted/15 px-2.5 py-2">
            <View class="flex-row items-center gap-1.5">
              <Icon name="mail" size={11} class="text-primary" />
              <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.agentReply")}</Text>
            </View>
            <MarkdownView markdown={props.replyText} streaming={props.streaming} muted />
          </View>
        </View>
      ) : !!primaryText() ? (
        <MarkdownView markdown={primaryText()} streaming={props.streaming} muted />
      ) : null}

      {!!props.agent?.note && (
        <Text class="text-[11px] leading-4 text-muted-foreground">{props.agent.note}</Text>
      )}
    </View>
  );
}

export function AgentSummaryCard(props: { id: string; agent: ToolAgentPresentation }) {
  const showReply = () => !!props.agent.result
    && props.agent.result.trim() !== props.agent.task.trim()
    && !looksLikeLaunchReceipt(props.agent.result);

  return (
    <View testID={`tool-agent-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        {props.agent.backend ? <AgentIcon backend={props.agent.backend} size={14} /> : <Icon name="inspectorAgents" size={14} class="text-primary" />}
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {props.agent.name ? `@${props.agent.name}` : t("timeline.agent.fallback")}
        </Text>
        {!!props.agent.status && <StatusPill text={props.agent.status} />}
      </View>
      <View class="min-w-0 gap-2 px-2.5 py-2">
        {!!props.agent.task && (
          <View class="min-w-0 gap-1">
            <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.agentTask")}</Text>
            <MarkdownView markdown={props.agent.task} muted />
          </View>
        )}
        {showReply() && (
          <View class={`min-w-0 gap-1 ${props.agent.task ? "border-t border-border/50 pt-2" : ""}`}>
            <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.agentReply")}</Text>
            <MarkdownView markdown={props.agent.result} muted />
          </View>
        )}
      </View>
    </View>
  );
}
