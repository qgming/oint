import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  Team,
  TeamDetail,
  WorkbenchApi,
  WorkbenchSession,
  WorkbenchSnapshot,
} from "@/shared/workbench";
import { strings } from "./strings";
import { TeamPanel } from "./TeamPanel";

const text = strings("en-US");
const team: Team = {
  id: "team",
  projectId: "project",
  leadSessionId: "lead-session",
  name: "Team",
  status: "active",
  createdAt: 1,
  updatedAt: 1,
  members: ["lead", "worker", "reviewer"].map((name, index) => ({
    id: name,
    name,
    sessionId: `${name}-session`,
    role: index ? "teammate" : "lead",
    backend: index ? "codex" : "claude",
    model: "test-model",
    status: "idle",
    joinedAt: 1,
    lastActiveAt: 1,
  })),
};
const session = { id: "lead-session", teamId: "team" } as WorkbenchSession;
const snapshot = { teams: [team], settings: { language: "en-US" } } as WorkbenchSnapshot;
const detail: TeamDetail = {
  tasks: [],
  messages: [
    {
      id: "first",
      teamId: "team",
      from: "lead",
      to: "worker",
      kind: "text",
      text: "Inspect the parser",
      createdAt: 1,
      deliveredAt: 2,
    },
    {
      id: "second",
      teamId: "team",
      from: "lead",
      to: "worker",
      kind: "text",
      text: "Include the tests",
      createdAt: 3,
      deliveredAt: 4,
    },
    {
      id: "reply",
      teamId: "team",
      from: "worker",
      to: "lead",
      kind: "text",
      text: "Review is ready",
      createdAt: 5,
    },
  ],
};
function fixture() {
  const teamDetail = vi.fn(async () => structuredClone(detail));
  return {
    teamDetail,
    props: {
      visible: true,
      session,
      snapshot,
      text,
      api: { teamDetail } as unknown as WorkbenchApi,
      onSelect: vi.fn(),
      reportError: vi.fn(),
    },
  };
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("loads only the visible team's mailbox and ignores a response after hiding the page", async () => {
  const { props, teamDetail } = fixture();
  let resolve!: (detail: TeamDetail) => void;
  teamDetail.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const view = render(<TeamPanel {...props} visible={false} />);
  expect(teamDetail).not.toHaveBeenCalled();
  view.rerender(<TeamPanel {...props} />);
  expect(teamDetail).toHaveBeenCalledExactlyOnceWith(team.id);
  view.rerender(<TeamPanel {...props} visible={false} />);
  await act(async () => resolve(detail));
  expect(document.querySelectorAll(".wb-team-edge-line")).toHaveLength(0);
  view.rerender(<TeamPanel {...props} />);
  await waitFor(() => expect(document.querySelectorAll(".wb-team-edge-line")).toHaveLength(3));
  expect(teamDetail).toHaveBeenCalledTimes(2);
});

it("shows a conversation's closed team and its minutes when the session link is missing", async () => {
  const { props, teamDetail } = fixture();
  render(
    <TeamPanel
      {...props}
      session={{ ...session, teamId: undefined }}
      snapshot={{
        ...snapshot,
        teams: [{ ...team, status: "closed", minutes: "## Closed team notes\n\nAll done." }],
      }}
    />,
  );
  await waitFor(() => expect(teamDetail).toHaveBeenCalledWith(team.id));
  expect(screen.getByRole("article", { name: text.teamMinutes })).toBeTruthy();
  expect(
    screen.getByRole("list", { name: text.teamActivity }).firstElementChild?.textContent,
  ).toContain("Closed team notes");
  expect(screen.queryByRole("button", { name: text.teamMinutes })).toBeNull();
  expect(screen.getByRole("heading", { name: "Closed team notes" })).toBeTruthy();
});

it("shows the empty page without loading a mailbox for a conversation without a team", () => {
  const { props, teamDetail } = fixture();
  const view = render(<TeamPanel {...props} snapshot={{ ...snapshot, teams: [] }} />);
  expect(screen.getByText(text.teamAskLead)).toBeTruthy();
  view.rerender(<TeamPanel {...props} session={undefined} />);
  expect(screen.getByText(text.teamSelectSession)).toBeTruthy();
  expect(teamDetail).not.toHaveBeenCalled();
});

it("renders one directed line per message in the sidebar page and opens member conversations", async () => {
  const { props } = fixture();
  render(<TeamPanel {...props} />);
  const panel = screen.getByRole("region", { name: text.teamPanelTitle });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: text.teamPanelTitle })).toBeNull();
  await waitFor(() => expect(panel.querySelectorAll(".wb-team-edge-line")).toHaveLength(3));
  expect(within(panel).queryByRole("tab")).toBeNull();
  const lines = panel.querySelectorAll(".wb-team-edge-line");
  expect(lines).toHaveLength(3);
  expect(new Set([...lines].map((line) => line.getAttribute("d"))).size).toBe(3);
  expect([...lines].every((line) => line.getAttribute("marker-end"))).toBe(true);
  expect(panel.querySelector('[data-message-id="reply"]')?.getAttribute("data-to")).toBe("lead");
  expect(panel.querySelectorAll('.wb-team-edges [role="button"]')).toHaveLength(3);
  const graph = within(panel).getByRole("group", { name: text.teamGraph });
  expect(within(graph).getAllByRole("button", { name: /Open member conversation:/ })).toHaveLength(
    team.members.length,
  );
  expect(within(graph).queryByText("lead")).toBeNull();
  expect(within(graph).queryByText("worker")).toBeNull();
  const feed = within(panel).getByRole("region", { name: text.teamActivity });
  for (const message of detail.messages) expect(feed.textContent).toContain(message.text);
  fireEvent.click(within(graph).getByRole("button", { name: /Open member conversation: worker/ }));
  expect(props.onSelect).toHaveBeenCalledWith("worker-session");
  expect(screen.getByRole("region", { name: text.teamPanelTitle })).toBe(panel);
});

it("pins available minutes above messages and expands and locates graph selections in the shared scroll area", async () => {
  const { props, teamDetail } = fixture();
  teamDetail.mockResolvedValue({
    ...detail,
    minutes:
      "# Team minutes\n\n## Decisions\n\n- Keep **independent agents**\n\n| Owner | Work |\n| --- | --- |\n| worker | Review |",
    messages: [
      {
        ...detail.messages[0]!,
        text: "## Parser review\n\nInspect **edge cases** and `parse()`.\n\n- Empty input\n- Unicode\n\n```ts\nconst result = parse(input);\n```\n\n[Reference](https://example.com)",
      },
      ...detail.messages.slice(1),
    ],
  });
  const view = render(<TeamPanel {...props} />);
  const panel = screen.getByRole("region", { name: text.teamPanelTitle });
  await waitFor(() => expect(panel.querySelectorAll(".wb-team-edge-line")).toHaveLength(3));
  const edges = within(panel).getByRole("group", { name: text.teamActivity });
  const messageButtons = within(edges).getAllByRole("button", { name: /View message:/ });
  const reading = within(panel).getByRole("region", { name: text.teamActivity });
  const messages = within(reading).getByRole("list", { name: text.teamActivity });
  const items = within(messages)
    .getAllByRole("listitem")
    .filter((item) => item.parentElement === messages);
  expect(items).toHaveLength(4);
  const minutes = within(items[0]!).getByRole("article", { name: text.teamMinutes });
  expect(within(minutes).getByRole("heading", { name: "Team minutes" })).toBeTruthy();
  expect(within(minutes).getByRole("table")).toBeTruthy();
  expect(
    items.every(
      (item) =>
        item.querySelector(".wb-team-message-content")?.getAttribute("data-expanded") === "false",
    ),
  ).toBe(true);
  const scroll = panel.querySelector<HTMLDivElement>(".wb-team-body")!;
  expect(scroll.contains(edges)).toBe(true);
  expect(scroll.contains(messages)).toBe(true);
  Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 1200 });
  Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 300 });
  vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue({ top: 400 } as DOMRect);
  vi.spyOn(items[1]!, "getBoundingClientRect").mockReturnValue({ top: 850 } as DOMRect);
  scroll.scrollTop = 0;
  const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
  fireEvent.keyDown(messageButtons[0]!, { key: "Enter" });
  expect(scroll.scrollTop).toBe(438);
  expect(reading.scrollTop).toBe(0);
  expect(scrollIntoView).not.toHaveBeenCalled();
  expect(items[1]?.querySelector(".wb-team-message-content")?.getAttribute("data-expanded")).toBe(
    "true",
  );
  expect(within(items[1]!).getByRole("heading", { level: 2, name: "Parser review" })).toBeTruthy();
  expect(items[1]?.querySelector('[data-streamdown="strong"]')?.textContent).toBe("edge cases");
  expect(within(items[1]!).getAllByRole("listitem")).toHaveLength(2);
  expect(items[1]?.querySelector('[data-slot="code-block"]')?.textContent).toContain(
    "const result = parse(input);",
  );
  expect(within(reading).getByRole("button", { name: "Reference" })).toBeTruthy();
  expect(reading.querySelector("time")?.getAttribute("datetime")).toBe(new Date(1).toISOString());
  expect(items[1]?.getAttribute("data-selected")).toBe("true");
  expect(messageButtons[0]?.getAttribute("aria-controls")).toBe(items[1]?.id);
  expect(messageButtons[0]?.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(
    within(items[1]!).getByRole("button", { name: "Open member conversation: worker" }),
  );
  expect(props.onSelect).toHaveBeenCalledWith("worker-session");
  expect(items[1]?.querySelector(".wb-team-message-content")?.getAttribute("data-expanded")).toBe(
    "true",
  );
  const copyButton = items[1]?.querySelector<HTMLButtonElement>('[data-slot="code-block"] button');
  expect(copyButton).toBeTruthy();
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    await act(async () => fireEvent.click(copyButton!));
    expect(writeText).toHaveBeenCalledWith("const result = parse(input);\n");
    expect(items[1]?.querySelector(".wb-team-message-content")?.getAttribute("data-expanded")).toBe(
      "true",
    );
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
  fireEvent.click(items[1]!.querySelector(".wb-team-message-time")!);
  expect(items[1]?.querySelector(".wb-team-message-content")?.getAttribute("data-expanded")).toBe(
    "false",
  );
  // Clicking the same edge reopens the message after a manual collapse.
  fireEvent.click(messageButtons[0]!);
  expect(items[1]?.querySelector(".wb-team-message-content")?.getAttribute("data-expanded")).toBe(
    "true",
  );
  fireEvent.keyDown(messageButtons[2]!, { key: " " });
  expect(items[3]?.querySelector(".wb-team-message-content")?.getAttribute("data-expanded")).toBe(
    "true",
  );
  expect(items[1]?.getAttribute("data-selected")).toBe("false");
  view.rerender(<TeamPanel {...props} visible={false} />);
  view.rerender(<TeamPanel {...props} />);
  expect(
    panel.querySelector('.wb-team-message[data-selected="true"]')?.getAttribute("data-message-id"),
  ).toBe("reply");
  expect(items[3]?.querySelector(".wb-team-message-content")?.getAttribute("data-expanded")).toBe(
    "true",
  );
});

it("refreshes new mail while open and ignores stale responses after switching teams", async () => {
  const { props, teamDetail } = fixture();
  const pending: Array<(value: TeamDetail) => void> = [];
  teamDetail.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  const view = render(<TeamPanel {...props} />);
  await waitFor(() => expect(pending).toHaveLength(1));
  const nextTeam = { ...team, id: "other-team" };
  view.rerender(
    <TeamPanel
      {...props}
      session={{ ...session, teamId: nextTeam.id }}
      snapshot={{ ...snapshot, teams: [nextTeam] }}
    />,
  );
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => pending[1]?.({ tasks: [], messages: [] }));
  await act(async () => pending[0]?.(detail));
  expect(document.querySelectorAll(".wb-team-edge-line")).toHaveLength(0);
  view.rerender(
    <TeamPanel
      {...props}
      session={{ ...session, teamId: nextTeam.id }}
      snapshot={{ ...snapshot, teams: [{ ...nextTeam, updatedAt: 2 }] }}
    />,
  );
  await waitFor(() => expect(pending).toHaveLength(3));
  await act(async () => pending[2]?.(detail));
  expect(document.querySelectorAll(".wb-team-edge-line")).toHaveLength(3);
  fireEvent.click(document.querySelector('.wb-team-edge[role="button"]')!);
  expect(screen.getByRole("region", { name: text.teamActivity })).toBeTruthy();
  view.rerender(<TeamPanel {...props} />);
  expect(screen.getByRole("region", { name: text.teamActivity }).textContent).not.toContain(
    "Inspect the parser",
  );
  expect(document.querySelector('.wb-team-message[data-selected="true"]')).toBeNull();
});

it("offers expansion only for content beyond three lines, including pinned minutes", async () => {
  const callbacks = new Set<ResizeObserverCallback>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        callbacks.add(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const { props, teamDetail } = fixture();
  teamDetail.mockResolvedValue({ ...detail, minutes: "# Summary\n\nFirst item\n\nMore details" });
  const view = render(<TeamPanel {...props} />);
  await waitFor(() => expect(document.querySelectorAll(".wb-team-message")).toHaveLength(4));
  const minutes = screen.getByRole("article", { name: text.teamMinutes });
  const content = minutes.querySelector<HTMLElement>(".wb-team-message-content")!;
  const markdown = content.querySelector<HTMLElement>(".wb-team-markdown")!;
  content.style.lineHeight = "20px";
  Object.defineProperty(content, "clientWidth", { value: 250 });
  Object.defineProperty(markdown, "scrollHeight", { configurable: true, value: 140 });
  act(() => {
    for (const callback of callbacks) callback([], {} as ResizeObserver);
  });
  const expand = within(minutes).getByRole("button", { name: "Expand: Minutes" });
  expect(expand.getAttribute("aria-expanded")).toBe("false");
  expect(expand.getAttribute("aria-controls")).toBe(content.id);
  expect(screen.queryByRole("button", { name: "Expand: worker → lead" })).toBeNull();
  fireEvent.click(minutes.querySelector(".wb-team-message-avatar")!);
  expect(content.getAttribute("data-expanded")).toBe("true");
  fireEvent.click(markdown);
  expect(content.getAttribute("data-expanded")).toBe("false");
  fireEvent.click(within(minutes).getByRole("button", { name: "Expand: Minutes" }));
  expect(content.getAttribute("data-expanded")).toBe("true");
  fireEvent.click(within(minutes).getByRole("button", { name: "Collapse: Minutes" }));
  expect(content.getAttribute("data-expanded")).toBe("false");
  Object.defineProperty(markdown, "scrollHeight", { configurable: true, value: 40 });
  act(() => {
    for (const callback of callbacks) callback([], {} as ResizeObserver);
  });
  expect(within(minutes).queryByRole("button", { name: "Expand: Minutes" })).toBeNull();
  view.rerender(
    <TeamPanel {...props} snapshot={{ ...snapshot, teams: [{ ...team, minutes: "  \n" }] }} />,
  );
  expect(screen.queryByRole("article", { name: text.teamMinutes })).toBeNull();
});

it("sorts messages without date groups and displays the complete timestamp below the participants", async () => {
  const { props, teamDetail } = fixture();
  const firstDay = new Date(2026, 11, 7, 23, 59).getTime();
  const secondDay = new Date(2026, 11, 8, 9).getTime();
  const mailbox: TeamDetail = {
    tasks: [],
    messages: [
      { ...detail.messages[2]!, kind: "shutdown", createdAt: secondDay + 1 },
      { ...detail.messages[0]!, kind: "task", summary: "Parser task", createdAt: firstDay },
      { ...detail.messages[1]!, from: "user", to: "former", kind: "system", createdAt: secondDay },
    ],
  };
  teamDetail.mockResolvedValue(mailbox);
  render(<TeamPanel {...props} />);
  const list = await screen.findByRole("list", { name: text.teamActivity });
  await waitFor(() => expect(list.children).toHaveLength(3));
  expect([...list.children].map((item) => item.getAttribute("data-message-id"))).toEqual([
    "first",
    "second",
    "reply",
  ]);
  expect(mailbox.messages.map((message) => message.id)).toEqual(["reply", "first", "second"]);
  expect(list.querySelectorAll(".wb-team-message-day")).toHaveLength(0);
  expect(screen.queryByRole("article", { name: text.teamMinutes })).toBeNull();
  const timestamp = list.children[0]?.querySelector("time");
  expect(timestamp?.getAttribute("datetime")).toBe(new Date(firstDay).toISOString());
  expect(timestamp?.textContent).toBe(
    new Date(firstDay).toLocaleString("en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }),
  );
  expect(list.children[0]?.textContent).toContain(text.teamTaskMessage);
  expect(list.children[0]?.textContent).toContain(text.teamMessageDelivered);
  expect(list.children[0]?.textContent).toContain("Parser task");
  expect(list.children[1]?.textContent).toContain(text.teamSystemMessage);
  expect(list.children[1]?.textContent).toContain(text.you);
  expect(list.children[1]?.textContent).toContain("former");
  expect(list.children[2]?.textContent).toContain(text.teamShutdownMessage);
  expect(list.children[2]?.textContent).toContain(text.teamMessagePending);
  fireEvent.click(
    within(list.children[0] as HTMLElement).getByRole("button", {
      name: "Open member conversation: worker",
    }),
  );
  expect(props.onSelect).toHaveBeenCalledWith("worker-session");
});

it("follows new mail at the bottom and preserves the reader's position while browsing history", async () => {
  const { props, teamDetail } = fixture();
  const pending: Array<(value: TeamDetail) => void> = [];
  teamDetail.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  const view = render(<TeamPanel {...props} />);
  const feed = document.querySelector<HTMLDivElement>(".wb-team-body")!;
  Object.defineProperty(feed, "scrollHeight", { configurable: true, value: 1000 });
  Object.defineProperty(feed, "clientHeight", { configurable: true, value: 300 });
  await act(async () => pending[0]?.(detail));
  // Opening a team starts at the graph and the pinned minutes.
  expect(feed.scrollTop).toBe(0);
  feed.scrollTop = 120;
  fireEvent.scroll(feed);
  view.rerender(
    <TeamPanel {...props} snapshot={{ ...snapshot, teams: [{ ...team, updatedAt: 2 }] }} />,
  );
  const next = {
    ...detail,
    messages: [...detail.messages, { ...detail.messages[0]!, id: "new", createdAt: 100 }],
  };
  await act(async () => pending[1]?.(next));
  expect(feed.scrollTop).toBe(120);
  expect(feed.querySelectorAll(".wb-team-message")).toHaveLength(4);
  feed.scrollTop = 700;
  fireEvent.scroll(feed);
  Object.defineProperty(feed, "scrollHeight", { configurable: true, value: 1400 });
  view.rerender(
    <TeamPanel {...props} snapshot={{ ...snapshot, teams: [{ ...team, updatedAt: 3 }] }} />,
  );
  await act(async () =>
    pending[2]?.({
      ...next,
      messages: [...next.messages, { ...detail.messages[0]!, id: "latest", createdAt: 200 }],
    }),
  );
  expect(feed.scrollTop).toBe(1400);
});

it("keeps member navigation available when loading fails and retries the mailbox", async () => {
  const { props, teamDetail } = fixture();
  teamDetail.mockRejectedValueOnce(new Error("unavailable"));
  render(<TeamPanel {...props} />);
  await screen.findByRole("alert");
  expect(screen.getByRole("button", { name: text.teamReplay }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: /Open member conversation: worker/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: text.retry }));
  await waitFor(() => expect(document.querySelectorAll(".wb-team-edge-line")).toHaveLength(3));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("replays messages chronologically, completes with the full graph and can restart or stop", async () => {
  const { props, teamDetail } = fixture();
  teamDetail.mockResolvedValue({
    tasks: [],
    messages: [
      detail.messages[2]!,
      detail.messages[0]!,
      { ...detail.messages[1]!, to: "reviewer" },
    ],
  });
  render(<TeamPanel {...props} />);
  const panel = screen.getByRole("region", { name: text.teamPanelTitle });
  const lines = () =>
    [...panel.querySelectorAll(".wb-team-edge-line")].map((line) =>
      line.getAttribute("data-message-id"),
    );
  await waitFor(() => expect(lines()).toEqual(["first", "second", "reply"]));
  fireEvent.click(panel.querySelector('.wb-team-edge[role="button"]')!);
  expect(within(panel).getByRole("region", { name: text.teamActivity })).toBeTruthy();
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: text.teamReplay }));
  expect(within(panel).getByRole("region", { name: text.teamActivity }).textContent).toContain(
    "Inspect the parser",
  );
  expect(panel.querySelector('.wb-team-message[data-selected="true"]')).toBeNull();
  expect(lines()).toEqual(["first"]);
  expect(panel.querySelector('[data-drawing="true"]')?.getAttribute("data-from")).toBe("lead");
  expect(panel.querySelector('[data-drawing="true"]')?.getAttribute("data-to")).toBe("worker");
  act(() => vi.advanceTimersByTime(600));
  expect(lines()).toEqual(["first", "second"]);
  expect(panel.querySelector('[data-drawing="true"]')?.getAttribute("data-to")).toBe("reviewer");
  act(() => vi.advanceTimersByTime(600));
  expect(lines()).toEqual(["first", "second", "reply"]);
  act(() => vi.advanceTimersByTime(600));
  expect(panel.querySelector('[data-drawing="true"]')).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: text.teamReplay }));
  expect(lines()).toEqual(["first"]);
  fireEvent.click(screen.getByRole("button", { name: text.teamStopReplay }));
  expect(lines()).toEqual(["first", "second", "reply"]);
  expect(panel.querySelector('[data-drawing="true"]')).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: text.teamReplay }));
  fireEvent.click(panel.querySelector('.wb-team-edge[role="button"]')!);
  expect(screen.queryByRole("button", { name: text.teamStopReplay })).toBeNull();
  expect(within(panel).getByRole("region", { name: text.teamActivity }).textContent).toContain(
    "Inspect the parser",
  );
});

it("keeps new mail out of an active replay and cancels playback on close", async () => {
  const { props, teamDetail } = fixture();
  const view = render(<TeamPanel {...props} />);
  await waitFor(() => expect(document.querySelectorAll(".wb-team-edge-line")).toHaveLength(3));
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: text.teamReplay }));
  const path = document.querySelector(".wb-team-edge-line")?.getAttribute("d");
  teamDetail.mockResolvedValue({
    ...detail,
    messages: [...detail.messages, { ...detail.messages[0]!, id: "new-mail", createdAt: 10 }],
  });
  await act(async () => {
    view.rerender(
      <TeamPanel {...props} snapshot={{ ...snapshot, teams: [{ ...team, updatedAt: 2 }] }} />,
    );
  });
  expect(document.querySelectorAll(".wb-team-edge-line")).toHaveLength(1);
  expect(document.querySelector(".wb-team-edge-line")?.getAttribute("d")).toBe(path);
  expect(document.querySelector('.wb-team-edge-line[data-message-id="new-mail"]')).toBeNull();
  expect(document.querySelector('.wb-team-message[data-message-id="new-mail"]')).toBeTruthy();
  view.rerender(<TeamPanel {...props} visible={false} />);
  act(() => vi.advanceTimersByTime(2000));
  vi.useRealTimers();
  view.rerender(<TeamPanel {...props} />);
  await waitFor(() => expect(document.querySelectorAll(".wb-team-edge-line")).toHaveLength(4));
  expect(screen.queryByRole("button", { name: text.teamStopReplay })).toBeNull();
  expect(document.querySelector('[data-drawing="true"]')).toBeNull();
});
