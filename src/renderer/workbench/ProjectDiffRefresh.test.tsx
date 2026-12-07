import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDiff as DiffSummary, WorkbenchApi } from "@/shared/workbench";
import { ProjectDiff } from "./ProjectDiff";
import { ProjectGit } from "./ProjectGit";
import { strings } from "./strings";

const text = strings("en-US");
const project = { id: "project", name: "Example", path: "D:\\example", createdAt: 1 };
const file = {
  path: "src/a.ts",
  status: "modified" as const,
  added: 1,
  removed: 0,
  binary: false,
  index: " ",
  worktree: "M",
  worktreeAdded: 1,
  worktreeRemoved: 0,
};
const summary: DiffSummary = {
  git: true,
  files: [file],
  added: 1,
  removed: 0,
  truncated: false,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

afterEach(cleanup);

for (const Component of [ProjectDiff, ProjectGit]) {
  describe(Component.name, () => {
    it("reloads an open patch, synchronizes counts and closes a vanished selection", async () => {
      const projectDiff = vi.fn(async () => summary);
      const projectDiffPatch = vi.fn(async () => "+old-patch");
      const api = { projectDiff, projectDiffPatch } as unknown as WorkbenchApi;
      render(
        <Component
          api={api}
          project={project}
          text={text}
          visible
          language="en-US"
          reportError={vi.fn()}
        />,
      );
      fireEvent.click(await screen.findByRole("button", { name: /Modified: src\/a.ts/ }));
      await screen.findByText("+old-patch");
      projectDiff.mockResolvedValue({
        ...summary,
        files: [{ ...file, added: 3, worktreeAdded: 3 }],
        added: 3,
      });
      projectDiffPatch.mockResolvedValue("+new-patch");
      fireEvent.click(screen.getByRole("button", { name: text.refreshDiff }));
      await screen.findByText("+new-patch");
      expect(projectDiffPatch).toHaveBeenCalledTimes(2);
      const preview = document.querySelector('[data-native-diff="src/a.ts"]');
      expect(preview?.querySelector('[data-kind="added"]')?.textContent).toBe("+3");
      expect(screen.queryByText("+old-patch")).toBeNull();

      // The contents may change without changing Git's summary metadata.
      projectDiffPatch.mockResolvedValue("+same-count-new-content");
      fireEvent.click(screen.getByRole("button", { name: text.refreshDiff }));
      await screen.findByText("+same-count-new-content");
      expect(projectDiffPatch).toHaveBeenCalledTimes(3);

      projectDiff.mockResolvedValue({ ...summary, files: [], added: 0 });
      fireEvent.click(screen.getByRole("button", { name: text.refreshDiff }));
      await screen.findByText(text.noChanges);
      expect(screen.queryByRole("button", { name: text.backToDiff })).toBeNull();
      expect(document.querySelector("[data-native-diff]")).toBeNull();
    });
  });
}

it("uses the selected Git side's status and counts, and leaves it when that side disappears", async () => {
  const combined = {
    ...file,
    index: "A",
    added: 7,
    stagedAdded: 2,
    stagedRemoved: 0,
    worktreeAdded: 5,
  };
  const projectDiff = vi.fn(async () => ({ ...summary, files: [combined] }));
  const projectDiffPatch = vi.fn(async () => "+staged-content");
  render(
    <ProjectGit
      api={{ projectDiff, projectDiffPatch } as unknown as WorkbenchApi}
      project={project}
      text={text}
      visible
      language="en-US"
      reportError={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Added: src/a.ts, +2, −0" }));
  await screen.findByText("+staged-content");
  expect(projectDiffPatch).toHaveBeenCalledExactlyOnceWith(
    "project",
    "src/a.ts",
    undefined,
    "added",
    true,
  );
  expect(document.querySelector('[data-native-diff] [data-kind="added"]')?.textContent).toBe("+2");
  projectDiff.mockResolvedValue({ ...summary, files: [{ ...combined, index: " " }] });
  fireEvent.click(screen.getByRole("button", { name: text.refreshDiff }));
  await waitFor(() => expect(screen.queryByRole("button", { name: text.backToDiff })).toBeNull());
  expect(await screen.findByRole("button", { name: "Modified: src/a.ts, +5, −0" })).toBeTruthy();
});

it.each(["resolve", "reject"] as const)(
  "keeps the mutation result when an earlier summary later %ss",
  async (outcome) => {
    const stale = deferred<DiffSummary>();
    const mutation = deferred<DiffSummary>();
    const projectDiff = vi.fn(() => stale.promise);
    const gitCheckout = vi.fn(() => mutation.promise);
    const gitStage = vi.fn(async () => summary);
    const api = {
      projectDiff,
      gitCheckout,
      gitStage,
      gitBranches: vi.fn(async () => ({ local: [{ name: "feature" }], remote: [], tags: [] })),
    } as unknown as WorkbenchApi;
    const props = { api, project, text, language: "en-US", reportError: vi.fn() };
    const view = render(<ProjectGit {...props} visible />);
    await waitFor(() => expect(projectDiff).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: `${text.branch}: Example` }));
    fireEvent.click(await screen.findByRole("button", { name: "feature" }));
    await waitFor(() => expect(gitCheckout).toHaveBeenCalledTimes(1));
    const refresh = screen.getByRole("button", { name: text.refreshDiff });
    expect(refresh.hasAttribute("disabled")).toBe(true);
    fireEvent.click(refresh);
    expect(projectDiff).toHaveBeenCalledTimes(1);

    // Reopening a kept-mounted surface while Git is running must not start a
    // scan whose partial repository state could replace the mutation result.
    view.rerender(<ProjectGit {...props} visible={false} />);
    view.rerender(<ProjectGit {...props} visible />);
    expect(projectDiff).toHaveBeenCalledTimes(1);
    await act(async () => mutation.resolve(summary));
    await screen.findByRole("button", { name: /Modified: src\/a.ts/ });
    await act(async () => {
      if (outcome === "resolve") stale.resolve({ ...summary, files: [], added: 0 });
      else stale.reject(new Error("stale scan failed"));
    });
    expect(screen.getByRole("button", { name: /Modified: src\/a.ts/ })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(text.noChanges)).toBeNull();

    const stage = deferred<DiffSummary>();
    vi.mocked(api.gitStage).mockImplementationOnce(() => stage.promise);
    fireEvent.click(screen.getByRole("checkbox", { name: `${text.stage}: src/a.ts` }));
    expect(screen.getByRole("button", { name: text.refreshDiff }).hasAttribute("disabled")).toBe(
      true,
    );
    const staged = {
      ...file,
      index: "M",
      worktree: " ",
      stagedAdded: 1,
      stagedRemoved: 0,
      worktreeAdded: 0,
    };
    await act(async () => stage.resolve({ ...summary, files: [staged] }));
    expect(screen.getByRole("checkbox", { name: `${text.unstage}: src/a.ts` })).toBeTruthy();
    expect(props.reportError).not.toHaveBeenCalled();
  },
);

it("prevents a summary started before a branch operation from overwriting its result", async () => {
  const stale = deferred<DiffSummary>();
  const mutation = deferred<DiffSummary>();
  const projectDiff = vi.fn(() => stale.promise);
  const api = {
    projectDiff,
    gitBranches: vi.fn(async () => ({ local: [{ name: "feature" }], remote: [], tags: [] })),
    gitCheckout: vi.fn(() => mutation.promise),
  } as unknown as WorkbenchApi;
  render(
    <ProjectGit
      api={api}
      project={project}
      text={text}
      visible
      language="en-US"
      reportError={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: `${text.branch}: Example` }));
  const popup = await screen.findByRole("dialog", { name: text.branch });
  fireEvent.click(await within(popup).findByRole("button", { name: "feature" }));
  await act(async () => mutation.resolve(summary));
  await screen.findByRole("button", { name: /Modified: src\/a.ts/ });
  await act(async () => stale.resolve({ ...summary, files: [], added: 0 }));
  expect(screen.getByRole("button", { name: /Modified: src\/a.ts/ })).toBeTruthy();
  expect(screen.queryByText(text.noChanges)).toBeNull();
});

it("reloads after a failed mutation invalidates the initial pending summary", async () => {
  const stale = deferred<DiffSummary>();
  const mutation = deferred<DiffSummary>();
  const projectDiff = vi
    .fn()
    .mockImplementationOnce(() => stale.promise)
    .mockResolvedValue(summary);
  const reportError = vi.fn();
  const api = {
    projectDiff,
    gitBranches: vi.fn(async () => ({ local: [{ name: "feature" }], remote: [], tags: [] })),
    gitCheckout: vi.fn(() => mutation.promise),
  } as unknown as WorkbenchApi;
  render(
    <ProjectGit
      api={api}
      project={project}
      text={text}
      visible
      language="en-US"
      reportError={reportError}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: `${text.branch}: Example` }));
  fireEvent.click(await screen.findByRole("button", { name: "feature" }));
  const error = new Error("branch is in use");
  await act(async () => mutation.reject(error));
  await waitFor(() => expect(projectDiff).toHaveBeenCalledTimes(2));
  await screen.findByRole("button", { name: /Modified: src\/a.ts/ });
  expect(reportError).toHaveBeenCalledExactlyOnceWith(error);
  await act(async () => stale.resolve({ ...summary, files: [], added: 0 }));
  expect(screen.getByRole("button", { name: /Modified: src\/a.ts/ })).toBeTruthy();
});
