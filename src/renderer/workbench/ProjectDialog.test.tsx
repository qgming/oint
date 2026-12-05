import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchApi, WorkbenchProject } from "@/shared/workbench";
import { ProjectDialog } from "./ProjectDialog";
import { strings } from "./strings";

const text = strings("en-US");
const icon = "data:image/png;base64,iVBORw0KGgo=";
const project: WorkbenchProject = {
  id: "example",
  name: "Personal workspace",
  path: "D:\\work\\example",
  createdAt: 1,
  icon,
};

function fixture(editing?: WorkbenchProject) {
  const api = {
    pickProjectDirectory: vi.fn(async () => "D:\\work\\example" as string | null),
    pickProjectIcon: vi.fn(async () => icon as string | null),
    addProject: vi.fn(async () => project),
    updateProject: vi.fn(async () => project),
  };
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const view = render(
    <ProjectDialog
      api={api as unknown as WorkbenchApi}
      text={text}
      project={editing}
      onClose={onClose}
      onSaved={onSaved}
    />,
  );
  return { ...view, api, onClose, onSaved };
}

afterEach(cleanup);

describe("project dialog", () => {
  it("keeps selected directory and image local until explicit save, and cancellation creates nothing", async () => {
    const { api, onClose, onSaved } = fixture();
    expect(api.pickProjectDirectory).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: text.openProject }).hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: text.chooseProjectDirectory }));
    await waitFor(() =>
      expect((screen.getByLabelText(text.projectName) as HTMLInputElement).value).toBe("example"),
    );
    fireEvent.click(screen.getByRole("button", { name: text.chooseProjectIcon }));
    await screen.findByRole("button", { name: text.resetProjectIcon });
    expect(api.addProject).not.toHaveBeenCalled();
    expect(api.updateProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: text.cancel }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSaved).not.toHaveBeenCalled();
    expect(api.addProject).not.toHaveBeenCalled();
  });

  it("updates the suggested folder name while preserving a user-defined name when the directory changes", async () => {
    const { api, onSaved } = fixture();
    api.pickProjectDirectory
      .mockResolvedValueOnce("D:\\work\\first")
      .mockResolvedValueOnce("D:\\work\\second\\")
      .mockResolvedValueOnce("D:\\work\\third");
    const input = screen.getByLabelText(text.projectName) as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: text.chooseProjectDirectory }));
    await waitFor(() => expect(input.value).toBe("first"));
    fireEvent.click(screen.getByRole("button", { name: text.changeProjectDirectory }));
    await waitFor(() => expect(input.value).toBe("second"));
    fireEvent.change(input, { target: { value: "  Product design  " } });
    fireEvent.click(screen.getByRole("button", { name: text.changeProjectDirectory }));
    await screen.findByText("D:\\work\\third");
    expect(input.value).toBe("  Product design  ");
    fireEvent.click(screen.getByRole("button", { name: text.openProject }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(project));
    expect(api.addProject).toHaveBeenCalledWith("D:\\work\\third", { name: "Product design" });
  });

  it("keeps a cancelled image or directory selection and saves the chosen image with the custom name", async () => {
    const { api, onSaved } = fixture();
    fireEvent.change(screen.getByLabelText(text.projectName), {
      target: { value: "My tools" },
    });
    fireEvent.click(screen.getByRole("button", { name: text.chooseProjectDirectory }));
    await screen.findByText("D:\\work\\example");
    fireEvent.click(screen.getByRole("button", { name: text.chooseProjectIcon }));
    await screen.findByRole("button", { name: text.changeProjectIcon });
    api.pickProjectIcon.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole("button", { name: text.changeProjectIcon }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: text.changeProjectIcon }).hasAttribute("disabled"),
      ).toBe(false),
    );
    api.pickProjectDirectory.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole("button", { name: text.changeProjectDirectory }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: text.openProject }).hasAttribute("disabled")).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: text.openProject }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(api.addProject).toHaveBeenCalledWith("D:\\work\\example", { name: "My tools", icon });
  });

  it("edits appearance with a fixed directory, can restore the default icon, and retains edits after a failed save", async () => {
    const { api, onSaved } = fixture(project);
    const directory = screen.getByLabelText(text.projectDirectory) as HTMLInputElement;
    expect(directory.readOnly).toBe(true);
    expect(directory.value).toBe(project.path);
    expect(screen.queryByRole("button", { name: text.changeProjectDirectory })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: text.resetProjectIcon }));
    fireEvent.change(screen.getByLabelText(text.projectName), { target: { value: "Renamed" } });
    api.updateProject.mockRejectedValueOnce(new Error("Could not save project"));
    fireEvent.click(screen.getByRole("button", { name: text.save }));
    expect((await screen.findByRole("alert")).textContent).toBe("Could not save project");
    expect(onSaved).not.toHaveBeenCalled();
    expect((screen.getByLabelText(text.projectName) as HTMLInputElement).value).toBe("Renamed");
    expect(screen.getByRole("button", { name: text.chooseProjectIcon })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: text.save }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(api.updateProject).toHaveBeenLastCalledWith(project.id, { name: "Renamed" });
    expect(api.addProject).not.toHaveBeenCalled();
  });

  it("does not duplicate an in-flight save or close before it completes", async () => {
    const { api, onClose, onSaved } = fixture(project);
    let finish: ((value: WorkbenchProject) => void) | undefined;
    api.updateProject.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const form = screen.getByRole("button", { name: text.save }).closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    fireEvent.click(screen.getByRole("button", { name: text.close }));
    expect(api.updateProject).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finish?.(project));
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("ignores a native picker result after the dialog has been cancelled", async () => {
    const { api, unmount, onSaved } = fixture();
    let finish: ((value: string | null) => void) | undefined;
    api.pickProjectDirectory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: text.chooseProjectDirectory }));
    fireEvent.click(screen.getByRole("button", { name: text.cancel }));
    unmount();
    await act(async () => finish?.("D:\\late-result"));
    expect(api.addProject).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });
});
