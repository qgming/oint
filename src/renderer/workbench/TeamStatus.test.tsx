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
import { TeamStatus } from "./TeamStatus";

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
      anchorRef: { current: null },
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
});

it("replaces both tabs with one directed line per message and opens member conversations", async () => {
  const { props } = fixture();
  render(<TeamStatus {...props} />);
  const trigger = screen.getByRole("button", { name: text.teamPanelTitle });
  expect(trigger.textContent).toBe("");
  expect(trigger.querySelector("svg")).toBeTruthy();
  expect(trigger.querySelector(".wb-team-trigger-count, [data-status]")).toBeNull();
  fireEvent.click(trigger);
  const panel = await screen.findByRole("dialog", { name: text.teamPanelTitle });
  await waitFor(() => expect(panel.querySelectorAll(".wb-team-edge-line")).toHaveLength(3));
  expect(within(panel).queryByRole("tab")).toBeNull();
  const lines = panel.querySelectorAll(".wb-team-edge-line");
  expect(lines).toHaveLength(3);
  expect(new Set([...lines].map((line) => line.getAttribute("d"))).size).toBe(3);
  expect([...lines].every((line) => line.getAttribute("marker-end"))).toBe(true);
  expect(panel.querySelector('[data-message-id="reply"]')?.getAttribute("data-to")).toBe("lead");
  expect(panel.querySelectorAll('.wb-team-edges [role="button"]')).toHaveLength(3);
  expect(within(panel).queryByRole("region", { name: text.teamActivity })).toBeNull();
  expect(within(panel).getAllByRole("button", { name: /Open member conversation:/ })).toHaveLength(
    team.members.length,
  );
  expect(within(panel).queryByText("lead")).toBeNull();
  expect(within(panel).queryByText("worker")).toBeNull();
  for (const message of detail.messages) expect(panel.textContent).not.toContain(message.text);
  fireEvent.click(within(panel).getByRole("button", { name: /Open member conversation: worker/ }));
  expect(props.onSelect).toHaveBeenCalledWith("worker-session");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("reads individual messages and minutes as Markdown in the same collapsible area", async () => {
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
  render(<TeamStatus {...props} />);
  fireEvent.click(screen.getByRole("button", { name: text.teamPanelTitle }));
  const panel = await screen.findByRole("dialog", { name: text.teamPanelTitle });
  await waitFor(() => expect(panel.querySelectorAll(".wb-team-edge-line")).toHaveLength(3));
  const edges = within(panel).getByRole("group", { name: text.teamActivity });
  const messageButtons = within(edges).getAllByRole("button", { name: /View message:/ });
  expect(screen.queryByRole("heading", { name: "Parser review" })).toBeNull();
  fireEvent.click(messageButtons[0]!);
  let reading = within(panel).getByRole("region", { name: text.teamActivity });
  expect(within(reading).getByRole("heading", { level: 2, name: "Parser review" })).toBeTruthy();
  expect(reading.querySelector('[data-streamdown="strong"]')?.textContent).toBe("edge cases");
  expect(within(reading).getAllByRole("listitem")).toHaveLength(2);
  expect(reading.querySelector('[data-slot="code-block"]')?.textContent).toContain(
    "const result = parse(input);",
  );
  expect(within(reading).getByRole("button", { name: "Reference" })).toBeTruthy();
  expect(reading.querySelector("time")?.getAttribute("datetime")).toBe(new Date(1).toISOString());
  expect(messageButtons[0]?.getAttribute("aria-expanded")).toBe("true");
  expect(messageButtons[1]?.getAttribute("aria-expanded")).toBe("false");

  fireEvent.keyDown(messageButtons[1]!, { key: "Enter" });
  reading = within(panel).getByRole("region", { name: text.teamActivity });
  expect(reading.textContent).toContain("Include the tests");
  expect(within(panel).queryByRole("heading", { name: "Parser review" })).toBeNull();
  expect(messageButtons[0]?.getAttribute("data-selected")).toBe("false");
  expect(messageButtons[1]?.getAttribute("data-selected")).toBe("true");
  fireEvent.keyDown(messageButtons[2]!, { key: " " });
  expect(within(panel).getByRole("region", { name: text.teamActivity }).textContent).toContain(
    "Review is ready",
  );

  fireEvent.click(within(panel).getByRole("button", { name: text.teamMinutes }));
  const minutes = within(panel).getByRole("region", { name: text.teamMinutes });
  expect(within(minutes).getByRole("heading", { name: "Team minutes" })).toBeTruthy();
  expect(within(minutes).getByRole("table")).toBeTruthy();
  expect(within(panel).queryByRole("region", { name: text.teamActivity })).toBeNull();
  fireEvent.click(within(panel).getByRole("button", { name: /^View message: worker → lead$/ }));
  expect(within(panel).getByRole("region", { name: text.teamActivity }).textContent).toContain(
    "Review is ready",
  );
  fireEvent.click(within(panel).getByRole("button", { name: /^View message: worker → lead$/ }));
  expect(within(panel).queryByRole("region", { name: text.teamActivity })).toBeNull();

  fireEvent.click(messageButtons[0]!);
  fireEvent.click(screen.getByRole("button", { name: text.teamPanelTitle }));
  fireEvent.click(screen.getByRole("button", { name: text.teamPanelTitle }));
  await waitFor(() => expect(screen.queryByRole("region", { name: text.teamActivity })).toBeNull());
});

it("refreshes new mail while open and ignores stale responses after switching teams", async () => {
  const { props, teamDetail } = fixture();
  const pending: Array<(value: TeamDetail) => void> = [];
  teamDetail.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  const view = render(<TeamStatus {...props} />);
  fireEvent.click(screen.getByRole("button", { name: text.teamPanelTitle }));
  await waitFor(() => expect(pending).toHaveLength(1));
  const nextTeam = { ...team, id: "other-team" };
  view.rerender(
    <TeamStatus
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
    <TeamStatus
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
  view.rerender(<TeamStatus {...props} />);
  expect(screen.queryByRole("region", { name: text.teamActivity })).toBeNull();
});

it("keeps member navigation available when loading fails and retries the mailbox", async () => {
  const { props, teamDetail } = fixture();
  teamDetail.mockRejectedValueOnce(new Error("unavailable"));
  render(<TeamStatus {...props} />);
  fireEvent.click(screen.getByRole("button", { name: text.teamPanelTitle }));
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
  render(<TeamStatus {...props} />);
  fireEvent.click(screen.getByRole("button", { name: text.teamPanelTitle }));
  const panel = await screen.findByRole("dialog", { name: text.teamPanelTitle });
  const lines = () =>
    [...panel.querySelectorAll(".wb-team-edge-line")].map((line) =>
      line.getAttribute("data-message-id"),
    );
  await waitFor(() => expect(lines()).toEqual(["first", "second", "reply"]));
  fireEvent.click(panel.querySelector('.wb-team-edge[role="button"]')!);
  expect(within(panel).getByRole("region", { name: text.teamActivity })).toBeTruthy();
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: text.teamReplay }));
  expect(within(panel).queryByRole("region", { name: text.teamActivity })).toBeNull();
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
  const view = render(<TeamStatus {...props} />);
  fireEvent.click(screen.getByRole("button", { name: text.teamPanelTitle }));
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
      <TeamStatus {...props} snapshot={{ ...snapshot, teams: [{ ...team, updatedAt: 2 }] }} />,
    );
  });
  expect(document.querySelectorAll(".wb-team-edge-line")).toHaveLength(1);
  expect(document.querySelector(".wb-team-edge-line")?.getAttribute("d")).toBe(path);
  expect(document.querySelector('[data-message-id="new-mail"]')).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: text.teamPanelTitle }));
  act(() => vi.advanceTimersByTime(2000));
  vi.useRealTimers();
  fireEvent.click(screen.getByRole("button", { name: text.teamPanelTitle }));
  await waitFor(() => expect(document.querySelectorAll(".wb-team-edge-line")).toHaveLength(4));
  expect(screen.queryByRole("button", { name: text.teamStopReplay })).toBeNull();
  expect(document.querySelector('[data-drawing="true"]')).toBeNull();
});
