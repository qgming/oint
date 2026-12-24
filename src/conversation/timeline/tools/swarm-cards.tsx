import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import { FOCUS } from "../../../design/controls";
import { AgentIcon, Icon, type IconName } from "../../../design/icons";
import { t } from "../../../i18n";
import { CopyButton } from "../code-block";
import { MarkdownView } from "../markdown-view";
import type { ToolBoardPostItem, ToolBoardPresentation, ToolSwarmPresentation } from "../tool-presentation";
import { ErrorBanner, StatusPill } from "./shared";

function kindPillClass(kind: string): string {
  const k = kind.trim().toLowerCase();
  if (k === "blocker" || k === "alert" || k === "error") return "bg-destructive/12 text-destructive";
  if (k === "decision" || k === "handoff" || k === "done") return "bg-[#157347]/12 text-[#157347] dark:bg-[#3fb950]/16 dark:text-[#3fb950]";
  if (k === "question" || k === "request") return "bg-[#b2802d]/15 text-[#b2802d] dark:text-[#d4ad67]";
  return "bg-muted text-muted-foreground";
}

function swarmActionIcon(action: string): IconName {
  if (action === "status") return "radar";
  if (action === "pause") return "pause";
  if (action === "resume") return "play";
  if (action === "shutdown") return "userMinus";
  if (action === "close") return "power";
  if (action.startsWith("task")) return "listChecks";
  if (action === "spawn" || action === "respawn") return "userPlus";
  return "usersRound";
}

export function BoardPostsList(props: { posts: ToolBoardPostItem[]; maxHeightClass?: string }) {
  return (
    <Scroll class={props.maxHeightClass ?? "max-h-72"} contentClass="gap-1.5">
      {props.posts.map((post) => (
        <View class="min-w-0 gap-1 rounded-md border border-border/50 bg-muted/25 px-2.5 py-2">
          <View class="min-w-0 flex-row flex-wrap items-center gap-1.5">
            {post.seq !== undefined && (
              <Text class="rounded bg-muted px-1 py-0.5 font-mono text-[10px] leading-3.5 text-muted-foreground">
                #{post.seq}
              </Text>
            )}
            <Text class="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] leading-3.5 font-medium text-primary">
              #{post.channel}
            </Text>
            {!!post.kind && (
              <Text class={`rounded-full px-1.5 py-0.5 text-[10px] leading-3.5 font-medium ${kindPillClass(post.kind)}`}>
                {post.kind}
              </Text>
            )}
            {!!post.author && (
              <Text class="min-w-0 truncate text-[11px] font-medium text-foreground">@{post.author}</Text>
            )}
            {post.mentioned && (
              <Text class="rounded-full bg-[#b2802d]/15 px-1.5 py-0.5 text-[10px] leading-3.5 font-medium text-[#b2802d] dark:text-[#d4ad67]">
                @you
              </Text>
            )}
            {post.mentions.map((mention) => (
              <Text class="rounded bg-muted/70 px-1 py-0.5 font-mono text-[10px] leading-3.5 text-muted-foreground">
                @{mention}
              </Text>
            ))}
          </View>
          {!!post.text && <MarkdownView markdown={post.text} muted />}
        </View>
      ))}
    </Scroll>
  );
}

export function BoardPostCard(props: { id: string; board: ToolBoardPresentation; errorText?: string }) {
  return (
    <View testID={`tool-board-post-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row flex-wrap items-center gap-1.5 border-b border-border/50 px-2.5 py-1.5">
        <Icon name="megaphone" size={14} class="text-primary" />
        <Text class="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] leading-3.5 font-medium text-primary">
          #{props.board.channel || "general"}
        </Text>
        {!!props.board.kind && (
          <Text class={`rounded-full px-1.5 py-0.5 text-[10px] leading-3.5 font-medium ${kindPillClass(props.board.kind)}`}>
            {props.board.kind}
          </Text>
        )}
        {props.board.seq !== undefined && (
          <Text class="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-3.5 text-muted-foreground">
            #{props.board.seq}
          </Text>
        )}
        <View class="min-w-0 flex-1" />
        {!!props.board.text && <CopyButton value={props.board.text} class="-my-1 -mr-1" />}
      </View>

      <View class="min-w-0 gap-2 px-2.5 py-2">
        {!!props.errorText && <ErrorBanner message={props.errorText} />}
        {!!props.board.text && <MarkdownView markdown={props.board.text} muted />}
        {(props.board.mentions.length > 0 || props.board.woken.length > 0) && (
          <View class="min-w-0 flex-row flex-wrap items-center gap-1.5 border-t border-border/40 pt-1.5">
            {props.board.mentions.length > 0 && (
              <View class="flex-row flex-wrap items-center gap-1">
                <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.boardMentions")}:</Text>
                {props.board.mentions.map((mention) => (
                  <Text class="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-3.5 text-foreground">@{mention}</Text>
                ))}
              </View>
            )}
            {props.board.woken.length > 0 && (
              <View class="flex-row flex-wrap items-center gap-1">
                <Icon name="bell" size={11} class="text-primary" />
                <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.swarmWoken")}:</Text>
                {props.board.woken.map((target) => (
                  <Text class="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] leading-3.5 text-primary">@{target}</Text>
                ))}
              </View>
            )}
          </View>
        )}
      </View>
    </View>
  );
}

export function BoardReadCard(props: { id: string; board: ToolBoardPresentation; errorText?: string }) {
  return (
    <View testID={`tool-board-read-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name={props.board.mode === "wake" ? "bell" : "inbox"} size={14} class="text-primary" />
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {props.board.mode === "wake"
            ? t("timeline.tool.swarmWake")
            : props.board.channel
              ? `#${props.board.channel}`
              : t("timeline.tool.boardRead")}
        </Text>
        <Text class="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 tabular-nums text-muted-foreground">
          {t("timeline.detail.boardPostsCount", { count: props.board.posts.length })}
        </Text>
        {props.board.latestSeq !== undefined && (
          <Text class="shrink-0 rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] leading-3.5 text-muted-foreground">
            #{props.board.latestSeq}
          </Text>
        )}
      </View>

      <View class="min-w-0 gap-2 p-2">
        {!!props.errorText && <ErrorBanner message={props.errorText} />}
        {props.board.posts.length > 0 ? (
          <BoardPostsList posts={props.board.posts} />
        ) : (
          <Text class="px-0.5 text-xs text-muted-foreground">{t("timeline.detail.boardEmpty")}</Text>
        )}
        {props.board.hasMore && (
          <Text class="px-0.5 text-[11px] text-muted-foreground">{t("timeline.detail.boardHasMore")}</Text>
        )}
      </View>
    </View>
  );
}

export function SwarmSpawnBody(props: {
  swarm: ToolSwarmPresentation;
  brief: string;
  streaming: boolean;
  onInspectAgent?(id: string): void;
}) {
  return (
    <View class="min-w-0 gap-2">
      {props.swarm.members.length > 0 && (
        <View class="min-w-0 flex-row flex-wrap items-center gap-1.5">
          {props.swarm.members.map((member) => (
            <View class="flex-row items-center gap-1.5 rounded-md border border-border/60 bg-muted/35 px-2 py-1">
              {!!member.backend && <AgentIcon backend={member.backend} size={13} />}
              <Text class="text-[11px] font-medium text-foreground">@{member.name}</Text>
              {!!member.role && (
                <Text class="rounded bg-muted px-1 py-0.5 text-[10px] leading-3 text-muted-foreground">{member.role}</Text>
              )}
            </View>
          ))}
        </View>
      )}
      {!!props.brief && <MarkdownView markdown={props.brief} streaming={props.streaming} muted />}
    </View>
  );
}

export function SwarmCard(props: {
  id: string;
  swarm: ToolSwarmPresentation;
  errorText?: string;
  onInspectAgent?(id: string): void;
}) {
  const icon = () => swarmActionIcon(props.swarm.action);
  const headerTitle = () => props.swarm.action === "status"
    ? t("timeline.tool.swarmStatus")
    : props.swarm.action.startsWith("task")
      ? t("timeline.tool.swarmTasks")
      : t("timeline.agent.swarmControl", { action: props.swarm.action });

  return (
    <View testID={`tool-swarm-${props.id}`} class="w-full min-w-0 overflow-hidden rounded-lg border border-input bg-card/60 dark:bg-input/30">
      <View class="min-w-0 flex-row items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        <Icon name={icon()} size={14} class="text-primary" />
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{headerTitle()}</Text>
        {props.swarm.unreadCount !== undefined && props.swarm.unreadCount > 0 && (
          <Text class="shrink-0 rounded-full bg-primary/12 px-1.5 py-0.5 text-[10px] leading-3.5 font-medium text-primary">
            {t("timeline.detail.swarmUnread", { count: props.swarm.unreadCount })}
          </Text>
        )}
        {!!props.swarm.status && <StatusPill text={props.swarm.status} />}
      </View>

      <View class="min-w-0 gap-2 p-2">
        {!!props.errorText && <ErrorBanner message={props.errorText} />}

        {!!props.swarm.goal && (
          <View class="min-w-0 gap-0.5 rounded-md bg-muted/40 px-2.5 py-1.5">
            <Text class="text-[10px] font-medium text-muted-foreground">{t("timeline.detail.checkpointGoal")}</Text>
            <Text class="text-xs leading-5 text-foreground">{props.swarm.goal}</Text>
          </View>
        )}

        {!!props.swarm.text && !props.swarm.members.length && !props.swarm.tasks.length && (
          <Text class="px-0.5 text-xs leading-5 text-foreground">{props.swarm.text}</Text>
        )}

        {props.swarm.members.length > 0 && (
          <View class="min-w-0 gap-1">
            <Text class="text-[10px] font-medium text-muted-foreground">
              {`${t("timeline.detail.swarmMembers")} · ${props.swarm.members.length}`}
            </Text>
            <View class="min-w-0 gap-1">
              {props.swarm.members.map((member) => (
                <View class="min-w-0 flex-row items-center gap-2 rounded-md border border-border/50 bg-muted/25 px-2 py-1.5">
                  {member.backend ? <AgentIcon backend={member.backend} size={14} /> : <Icon name="inspectorAgents" size={14} class="text-muted-foreground" />}
                  <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">@{member.name}</Text>
                  {!!member.role && (
                    <Text class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] leading-3.5 text-muted-foreground">{member.role}</Text>
                  )}
                  <StatusPill text={member.status} />
                  {!!member.id && !!props.onInspectAgent && (
                    <Button
                      class={`h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground ${FOCUS}`}
                      accessibilityLabel={t("timeline.viewExecution", { title: member.name })}
                      onPress={() => props.onInspectAgent?.(member.id)}
                    >
                      <Icon name="arrowUpRight" size={12} />
                    </Button>
                  )}
                </View>
              ))}
            </View>
          </View>
        )}

        {props.swarm.tasks.length > 0 && (
          <View class="min-w-0 gap-1">
            <Text class="text-[10px] font-medium text-muted-foreground">
              {`${t("timeline.detail.swarmTasks")} · ${props.swarm.tasks.length}`}
            </Text>
            <Scroll class="max-h-56" contentClass="gap-1">
              {props.swarm.tasks.map((task) => (
                <View class="min-w-0 gap-0.5 rounded-md border border-border/50 bg-muted/25 px-2 py-1.5">
                  <View class="min-w-0 flex-row items-center gap-1.5">
                    <Icon
                      name={task.status === "completed" || task.status === "done" ? "completed" : task.status === "in_progress" || task.status === "running" ? "circleDot" : "circle"}
                      size={13}
                      class={task.status === "completed" || task.status === "done" ? "text-[#157347] dark:text-[#3fb950]" : task.status === "in_progress" || task.status === "running" ? "text-primary" : "text-muted-foreground"}
                    />
                    <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{task.title}</Text>
                    {!!task.assignee && (
                      <Text class="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-3.5 text-muted-foreground">@{task.assignee}</Text>
                    )}
                    <StatusPill text={task.status} />
                  </View>
                  {!!task.description && (
                    <Text class="line-clamp-2 pl-[18px] text-[11px] leading-4 text-muted-foreground">{task.description}</Text>
                  )}
                </View>
              ))}
            </Scroll>
          </View>
        )}

        {props.swarm.recentPosts.length > 0 && (
          <View class="min-w-0 gap-1">
            <Text class="text-[10px] font-medium text-muted-foreground">
              {`${t("timeline.detail.swarmRecentPosts")} · ${props.swarm.recentPosts.length}`}
            </Text>
            <BoardPostsList posts={props.swarm.recentPosts} maxHeightClass="max-h-56" />
          </View>
        )}
      </View>
    </View>
  );
}
