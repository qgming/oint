import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DelegationTask } from "@/shared/workbench";
import { DelegationCard } from "./DelegationCard";
import { strings } from "./strings";

afterEach(cleanup);

const text = strings("en-US");
const task: DelegationTask = {
  id: "delegation-1",
  parentSessionId: "parent-1",
  parentTurnId: "turn-1",
  childSessionId: "child-1",
  attemptId: "attempt-1",
  requestId: "request-1",
  backend: "codex",
  task: "Review native integration",
  status: "running",
  createdAt: 1,
  updatedAt: 2,
};

describe("native delegated tasks", () => {
  it("keeps native child controls outside disclosure and targets the real child session", () => {
    const onSelect = vi.fn();
    const onStop = vi.fn();
    const { container } = render(
      <DelegationCard
        task={task}
        language="en-US"
        text={text}
        onSelect={onSelect}
        onStop={onStop}
      />,
    );
    const trigger = screen.getByRole("button", {
      name: /Review native integration\s*Codex · Working/,
    });
    const openChild = screen.getByRole("button", { name: text.openChild });
    const stopChild = screen.getByRole("button", { name: text.stopChild });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.contains(openChild)).toBe(false);
    expect(trigger.contains(stopChild)).toBe(false);
    fireEvent.click(openChild);
    fireEvent.click(stopChild);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("child-1");
    expect(onStop).toHaveBeenCalledExactlyOnceWith("child-1");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-child-session-id="child-1"]')).toBeTruthy();
    expect(container.querySelector('[data-status="running"]')).toBeTruthy();
  });

  it("opens a newly failed task, preserves its actual Markdown result, then folds at final history", () => {
    const props = {
      language: "en-US",
      text,
      onSelect: vi.fn(),
      onStop: vi.fn(),
    };
    const view = render(<DelegationCard {...props} task={task} />);
    const failed: DelegationTask = {
      ...task,
      status: "failed",
      result: "**Actual findings** from the child.",
    };
    view.rerender(<DelegationCard {...props} task={failed} />);
    const trigger = screen.getByRole("button", {
      name: /Review native integration\s*Codex · Failed/,
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Actual findings")).toBeTruthy();
    expect(screen.queryByText(failed.result!)).toBeNull();
    expect(screen.queryByRole("button", { name: text.stopChild })).toBeNull();
    expect(view.container.querySelector('[data-status="error"]')).toBeTruthy();
    view.rerender(<DelegationCard {...props} task={failed} finalHistory />);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Actual findings")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("keeps a cancelled task neutral and translates its real native status", () => {
    const zhText = strings("zh-CN");
    const { container } = render(
      <DelegationCard
        task={{ ...task, status: "cancelled" }}
        language="zh-CN"
        text={zhText}
        onSelect={vi.fn()}
        onStop={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", {
      name: /Review native integration\s*Codex · 已取消/,
    });
    expect(within(trigger).getByText(/已取消/)).toBeTruthy();
    expect(container.querySelector('[data-status="running"],[data-status="error"]')).toBeNull();
    expect(container.querySelector('[data-native-status="cancelled"]')).toBeTruthy();
    expect(screen.queryByRole("button", { name: zhText.stopChild })).toBeNull();
  });
});
