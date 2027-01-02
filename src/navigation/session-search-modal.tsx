import { computed, effect, keymap, linkedSignal, List, signal, Text, View, windowSize, type InputRef, type ListRef } from "nsh";
import { Button, Dialog, Input } from "nsh/base";
import { AgentIcon, Icon } from "../design/icons";
import { FOCUS, ICON_BUTTON } from "../design/controls";
import { Hint } from "../design/hint";
import { dialogMotion, interactionMotion, spinnerClass } from "../design/motion";
import { StatusDot } from "../design/status-dot";
import { sessionIndicator, type SessionNotices } from "./notices";
import { isActive, isPrimarySession, sessionStatus } from "./navigation";
import type { Project, Session } from "../workbench";
import { locale, t } from "../i18n";

export interface SessionSearchModalProps {
  open: () => boolean;
  sessions: () => readonly Session[];
  projects: () => readonly Project[];
  selectedSessionId?: () => string | null | undefined;
  sessionNotices?: () => SessionNotices;
  hiddenSessionIds?: () => ReadonlySet<string> | undefined;
  onSelectSession(sessionId: string): void;
  onAcknowledgeSession?(sessionId: string): void;
  onClose(): void;
}

export function searchSessions(
  sessions: readonly Session[],
  query: string,
  projects: readonly Project[] = [],
  hiddenSessionIds?: ReadonlySet<string>,
): Session[] {
  const trimmed = query.trim().toLocaleLowerCase();
  if (!trimmed) return [];
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const projectNames = new Map(projects.map((project) => [project.id, project.name.toLocaleLowerCase()]));

  const scored: { session: Session; titleScore: number }[] = [];
  for (const session of sessions) {
    if (!isPrimarySession(session) || session.archived || hiddenSessionIds?.has(session.id)) continue;
    const title = session.title.toLocaleLowerCase();
    const projectName = projectNames.get(session.projectId) ?? "";
    const matched = tokens.every((token) => title.includes(token) || projectName.includes(token));
    if (!matched) continue;
    const titleScore = title.startsWith(trimmed) ? 3 : title.includes(trimmed) ? 2 : tokens.every((token) => title.includes(token)) ? 1 : 0;
    scored.push({ session, titleScore });
  }
  scored.sort((a, b) => b.titleScore - a.titleScore || b.session.updatedAt - a.session.updatedAt || a.session.id.localeCompare(b.session.id));
  return scored.map((entry) => entry.session);
}

function formatShortDate(timestamp: number): string {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (timestamp >= today.getTime()) return t("navigation.history.today");
  if (timestamp >= yesterday.getTime()) return t("navigation.history.yesterday");
  const date = new Date(timestamp);
  return new Intl.DateTimeFormat(locale(), { month: "short", day: "numeric" }).format(date);
}

export function SessionSearchModal(props: SessionSearchModalProps) {
  const query = linkedSignal(() => {
    props.open();
    return "";
  });
  const activeIndex = linkedSignal(() => {
    props.open();
    query();
    return 0;
  });
  let searchInput: InputRef | undefined;
  let composing = false;
  const resultList = signal<ListRef>();
  const inputFocused = signal(false);
  let viewable = { first: 0, last: -1 };

  const projectNames = computed(() => new Map(props.projects().map((project) => [project.id, project.name])));
  const hasQuery = computed(() => query().trim().length > 0);
  const matches = computed(() => searchSessions(props.sessions(), query(), props.projects(), props.hiddenSessionIds?.()));
  const highlightedIndex = computed(() => Math.min(Math.max(activeIndex(), 0), Math.max(0, matches().length - 1)));
  effect(() => {
    const list = resultList();
    const index = highlightedIndex();
    if (props.open() && matches().length && (index < viewable.first || index > viewable.last)) {
      list?.scrollToIndex({ index, animated: false, viewPosition: index < viewable.first ? 0 : 1 });
    }
  });

  const close = () => {
    composing = false;
    query.set("");
    activeIndex.set(0);
    props.onClose();
  };

  const openSession = (sessionId: string) => {
    props.onSelectSession(sessionId);
    props.onAcknowledgeSession?.(sessionId);
    close();
  };

  const submitActive = () => {
    if (composing) return;
    const list = matches();
    if (list.length === 0) return;
    openSession(list[highlightedIndex()]!.id);
  };

  const moveActive = (direction: number) => {
    if (composing) return;
    const list = matches();
    if (list.length) activeIndex.set((highlightedIndex() + direction + list.length) % list.length);
  };
  effect(() => {
    if (!props.open() || !inputFocused() || !matches().length) return;
    return keymap.bind({ up: () => moveActive(-1), down: () => moveActive(1) }, { forFocus: true, when: "always", repeat: true });
  });

  const topOffset = () => Math.round(Math.max(56, Math.min(140, windowSize().height * 0.16)));
  const maxResultsHeight = () => Math.max(160, Math.min(360, windowSize().height * 0.48));

  return (
    <Dialog
      testID="session-search-modal"
      backdropTestID="session-search-backdrop"
      open={props.open()}
      role="dialog"
      accessibilityLabel={t("navigation.searchSessions")}
      animation={dialogMotion()}
      autoFocus={false}
      closeOnEscape
      closeOnBackdropPress
      onOpen={() => { searchInput?.focus(); }}
      onOpenChange={({ open }) => { if (!open) close(); }}
      backdropClass="bg-black/30"
      class="mx-auto mb-auto w-[92%] max-w-[540px]"
      style={{ marginTop: topOffset() }}
    >
      <View
        testID="session-search-surface"
        class="w-full overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
      >
        <View class="h-12 flex-row items-center gap-2.5 bg-composer px-3.5">
          <Icon name="search" size={16} class="shrink-0 text-muted-foreground" />
          <Input
            ref={(node) => { searchInput = node; }}
            testID="session-search-input"
            autoFocus
            autoCorrect={false}
            autoCapitalize="none"
            class="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground"
            accessibilityLabel={t("navigation.searchPlaceholder")}
            placeholder={t("navigation.searchPlaceholder")}
            value={query()}
            onChange={({ value }) => {
              query.set(value);
              activeIndex.set(0);
            }}
            onCompositionChange={({ composing: value }) => { composing = value; }}
            onFocus={() => inputFocused.set(true)}
            onBlur={() => inputFocused.set(false)}
            onSubmit={submitActive}
          />
          {query().length > 0 && (
            <Button
              testID="session-search-clear"
              class={`${ICON_BUTTON} h-6 w-6`}
              accessibilityLabel={t("navigation.clearSearch")}
              tooltip={<Hint text={t("navigation.clearSearch")} />}
              onPress={() => {
                query.set("");
                activeIndex.set(0);
                searchInput?.focus();
              }}
            >
              <Icon name="close" size={13} />
            </Button>
          )}
        </View>

        {hasQuery() && (
          <View testID="session-search-results-container" class="border-t border-border">
            {matches().length === 0 ? (
              <Text testID="session-search-empty" class="px-4 py-6 text-center text-xs text-muted-foreground">
                {t("navigation.noMatchingSessions")}
              </Text>
            ) : (
              <List
                testID="session-search-results"
                ref={(list) => resultList.set(list)}
                each={matches()}
                keyExtractor={(session) => session.id}
                estimatedItemSize={40}
                class="min-h-0"
                style={{ height: Math.min(maxResultsHeight(), matches().length * 42 + 10) }}
                contentClass="gap-0.5 p-1.5"
                onViewableItemsChange={({ viewableItems }) => {
                  viewable = { first: viewableItems[0]?.index ?? 0, last: viewableItems.at(-1)?.index ?? -1 };
                }}
              >
                  {(row, index) => <Each of={[row().id]}>{() => {
                    const session = () => row();
                    const projectName = () => projectNames().get(session().projectId);
                    const selected = () => props.selectedSessionId?.() === session().id;
                    const highlighted = () => index() === highlightedIndex();
                    const notice = () => selected() ? undefined : props.sessionNotices?.()[session().id];
                    const indicator = () => sessionIndicator(session().status, notice(), selected());
                    const active = () => isActive(session().status);
                    const description = () => [projectName(), active() ? sessionStatus(session().status) : undefined].filter(Boolean).join(" · ");
                    return (
                      <Button
                        testID={`session-search-item-${session().id}`}
                        class={`h-10 w-full flex-row items-center gap-2.5 rounded-lg px-2.5 py-2 text-left ${interactionMotion()} ${FOCUS} ${highlighted() ? "bg-accent text-accent-foreground" : "hover:bg-hover focus-visible:bg-hover"}`}
                        accessibilityLabel={session().title}
                        accessibilityDescription={description() || undefined}
                        accessibilityState={{ selected: highlighted() }}
                        onPress={() => openSession(session().id)}
                      >
                        <AgentIcon backend={session().backend} size={16} />
                        <Text class="min-w-0 flex-1 truncate text-[13px] font-medium">{session().title}</Text>
                        <View class="shrink-0 flex-row items-center gap-2">
                          {!!projectName() && (
                            <Text class="max-w-[140px] truncate text-[11px] text-muted-foreground">{projectName()}</Text>
                          )}
                          {indicator() && (
                            <View class="h-3.5 w-3.5 items-center justify-center">
                              {indicator() === "loading"
                                ? <Icon name="loader" size={12} class={`${spinnerClass()} text-muted-foreground`} />
                                : <StatusDot status={indicator()!} size={6} />}
                            </View>
                          )}
                          <Text class="text-[11px] text-muted-foreground">{formatShortDate(session().updatedAt)}</Text>
                        </View>
                      </Button>
                    );
                  }}</Each>}
              </List>
            )}
          </View>
        )}
      </View>
    </Dialog>
  );
}
