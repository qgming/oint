import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DelegationTask } from "@/shared/workbench";
import { DelegationCard, DelegationGroup } from "./DelegationCard";
import { strings } from "./strings";
import { SubagentNavigationContext } from "./subagents";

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

describe("delegated agent avatars", () => {
  it("opens the actual child in the inspector with one avatar and no disclosure or extra controls", () => {
    const onSelect = vi.fn();
    const inspect = vi.fn();
    const { container } = render(
      <SubagentNavigationContext value={inspect}>
        <DelegationCard task={task} language="en-US" onSelect={onSelect} />
      </SubagentNavigationContext>,
    );
    const trigger = screen.getByRole("button", {
      name: /Review native integration.*Codex · Working/,
    });
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(trigger.hasAttribute("aria-expanded")).toBe(false);
    expect(trigger.getAttribute("aria-controls")).toBe("workbench-inspector");
    expect(trigger.querySelector(".wb-subagent-instruction")?.textContent).toBe(task.task);
    fireEvent.click(trigger);
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ kind: "child", sessionId: "child-1" });
    expect(onSelect).not.toHaveBeenCalled();
    expect(container.querySelector('[data-child-session-id="child-1"]')).toBeTruthy();
    expect(container.querySelector('[data-state="running"]')).toBeTruthy();
    expect(container.querySelector('[data-slot="trace-collapsible"]')).toBeNull();
  });

  it.each(["running", "completed", "cancelled", "failed"] as const)(
    "updates the %s state without expanding results",
    (status) => {
      const onSelect = vi.fn();
      const view = render(<DelegationCard task={task} language="en-US" onSelect={onSelect} />);
      view.rerender(
        <DelegationCard
          task={{ ...task, status, result: "Child details" }}
          language="en-US"
          onSelect={onSelect}
        />,
      );
      expect(view.container.querySelector(`[data-state="${status}"]`)).toBeTruthy();
      expect(screen.queryByText("Child details")).toBeNull();
      const avatar = screen.getByRole("button", { name: /Review native integration/ });
      expect(avatar.hasAttribute("aria-expanded")).toBe(false);
      fireEvent.click(avatar);
      expect(onSelect).toHaveBeenCalledExactlyOnceWith("child-1");
    },
  );

  it("groups children into one strip and uses one avatar for a continued child", () => {
    const onSelect = vi.fn();
    render(
      <DelegationGroup
        language="en-US"
        onSelect={onSelect}
        tasks={[
          task,
          {
            ...task,
            id: "second",
            childSessionId: "child-2",
            task: "Second child",
            status: "cancelled",
          },
          { ...task, id: "followup", status: "completed" },
        ]}
      />,
    );
    const group = screen.getByRole("group", { name: text.subagents });
    expect(within(group).getAllByRole("button")).toHaveLength(2);
    const avatar = within(group).getByRole("button", {
      name: /Review native integration.*Completed/,
    });
    fireEvent.click(avatar);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("child-1");
  });

  it("uses capsules for up to three agents and switches the whole group to avatars at four", () => {
    const tasks = Array.from({ length: 4 }, (_, index) => ({
      ...task,
      id: `task-${index}`,
      childSessionId: `child-${index}`,
      task: `Instruction ${index}`,
    }));
    const props = { language: "en-US", onSelect: vi.fn() };
    const view = render(<DelegationGroup {...props} tasks={tasks.slice(0, 3)} />);
    expect(view.container.querySelectorAll(".wb-subagent-instruction")).toHaveLength(3);
    expect(view.container.querySelectorAll('button[data-compact="false"]')).toHaveLength(3);
    view.rerender(<DelegationGroup {...props} tasks={tasks} />);
    expect(view.container.querySelectorAll(".wb-subagent-instruction")).toHaveLength(0);
    expect(view.container.querySelectorAll('button[data-compact="true"]')).toHaveLength(4);
    for (const avatar of screen.getAllByRole("button"))
      expect(avatar.querySelector(".wb-subagent-instruction")).toBeNull();
    view.rerender(<DelegationGroup {...props} tasks={tasks.slice(0, 1)} />);
    expect(view.container.querySelectorAll(".wb-subagent-instruction")).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Instruction 0/ })).toBeTruthy();
  });

  it("keeps the translated status available to keyboard and screen reader users", async () => {
    render(
      <DelegationCard
        task={{ ...task, status: "cancelled" }}
        language="zh-CN"
        onSelect={vi.fn()}
      />,
    );
    const avatar = screen.getByRole("button", { name: /Review native integration.*已取消/ });
    fireEvent.focus(avatar);
    expect((await screen.findByRole("tooltip")).textContent).toContain("已取消");
  });
});
