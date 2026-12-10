import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UILocaleProvider } from "@/renderer/lib/ui-locale";
import type { ProjectDirectory, ProjectFilePreview, WorkbenchApi } from "@/shared/workbench";
import { ProjectFiles } from "./ProjectFiles";
import { strings } from "./strings";

const text = strings("en-US");
const project = { id: "project", name: "Example", path: "D:\\example", createdAt: 1 };
const markdown = [
  "# Full document",
  "",
  "A **complete** preview.",
  "",
  "| Owner | Work |",
  "| --- | --- |",
  "| Alice | Review |",
  "",
  "```ts",
  "const answer = 42;",
  "```",
  "",
  "```mermaid",
  "flowchart LR",
  "  A[Start] --> B[Finish]",
  "```",
  "",
  ...Array.from({ length: 24 }, (_, index) => `Paragraph ${index}.\n`),
  "Final paragraph survives.",
].join("\n");

function file(path: string, content: string): ProjectFilePreview {
  return { path, content, size: content.length, kind: "text" };
}

function fixture(
  files: Record<string, ProjectFilePreview> = {
    "README.md": file("README.md", markdown),
    "NOTES.md": file("NOTES.md", "# Second document\n\nSecond file body."),
  },
) {
  const listProjectFiles = vi.fn(
    async (): Promise<ProjectDirectory> => ({
      entries: Object.keys(files).map((path) => ({ name: path, path, kind: "file" })),
      truncated: false,
    }),
  );
  const readProjectFile = vi.fn(
    async (_projectId: string, path: string): Promise<ProjectFilePreview> => {
      const preview = files[path];
      if (!preview) throw new Error(`Missing test file: ${path}`);
      return preview;
    },
  );
  const api = { listProjectFiles, readProjectFile } as unknown as WorkbenchApi;
  return { api, listProjectFiles, readProjectFile };
}

async function openFile(name = "README.md") {
  fireEvent.click(await screen.findByRole("button", { name }));
}

beforeEach(() => {
  // Keep the real Pele renderer, supplying only layout and text measurement
  // facilities that jsdom cannot implement.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("project Markdown file previews", () => {
  it("opens Markdown as raw text and switches to a complete rendered preview", async () => {
    const { api, readProjectFile } = fixture();
    render(<ProjectFiles api={api} project={project} text={text} visible />);
    await openFile();
    const source = await screen.findByText(/# Full document/);
    expect(source.textContent).toBe(markdown);
    expect(screen.queryByRole("article", { name: text.filePreview })).toBeNull();

    const raw = screen.getByRole("button", { name: text.fileRaw });
    const preview = screen.getByRole("button", { name: text.fileRendered });
    const refresh = screen.getByRole("button", { name: text.refreshFiles });
    expect(raw.getAttribute("aria-pressed")).toBe("true");
    expect(preview.getAttribute("aria-pressed")).toBe("false");
    expect(raw.textContent).toBe("");
    expect(preview.textContent).toBe("");
    expect(raw.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      preview.compareDocumentPosition(refresh) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(preview);
    const article = await screen.findByRole("article", { name: text.filePreview });
    expect(within(article).getByRole("heading", { name: "Full document", level: 1 })).toBeTruthy();
    expect(within(article).getByRole("table").textContent).toContain("Alice");
    expect(article.querySelector("pre code")?.textContent).toContain("const answer = 42;");
    expect(within(article).getByText("Final paragraph survives.")).toBeTruthy();
    const chart = await within(article).findByRole("img", { name: "Mermaid chart" });
    expect(chart.matches("svg")).toBe(true);
    expect(chart.textContent).toContain("Finish");
    expect(raw.getAttribute("aria-pressed")).toBe("false");
    expect(preview.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(raw);
    expect(screen.queryByRole("article", { name: text.filePreview })).toBeNull();
    expect(screen.getByText(/# Full document/).textContent).toBe(markdown);
    expect(readProjectFile).toHaveBeenCalledExactlyOnceWith(project.id, "README.md");
  });

  it("rereads a refreshed file while retaining preview mode", async () => {
    const { api, readProjectFile } = fixture();
    render(<ProjectFiles api={api} project={project} text={text} visible />);
    await openFile();
    await screen.findByText(/# Full document/);
    fireEvent.click(screen.getByRole("button", { name: text.fileRendered }));
    await screen.findByRole("heading", { name: "Full document" });

    readProjectFile.mockResolvedValueOnce(
      file("README.md", "# Refreshed document\n\nFresh disk content.\n\nNew final paragraph."),
    );
    fireEvent.click(screen.getByRole("button", { name: text.refreshFiles }));
    expect(
      screen.getByRole("button", { name: text.fileRendered }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(await screen.findByRole("heading", { name: "Refreshed document" })).toBeTruthy();
    expect(screen.getByText("New final paragraph.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Full document" })).toBeNull();
    expect(readProjectFile).toHaveBeenCalledTimes(2);
    expect(readProjectFile).toHaveBeenLastCalledWith(project.id, "README.md");
  });

  it("resets to raw mode when returning to the tree and opening any Markdown file", async () => {
    const { api } = fixture();
    render(<ProjectFiles api={api} project={project} text={text} visible />);
    await openFile();
    await screen.findByText(/# Full document/);
    fireEvent.click(screen.getByRole("button", { name: text.fileRendered }));
    await screen.findByRole("heading", { name: "Full document" });

    fireEvent.click(screen.getByRole("button", { name: text.backToFiles }));
    expect(screen.queryByRole("button", { name: text.fileRendered })).toBeNull();
    expect(screen.queryByRole("article", { name: text.filePreview })).toBeNull();
    await openFile();
    expect(screen.getByRole("button", { name: text.fileRaw }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(await screen.findByText(/# Full document/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: text.fileRendered }));
    await screen.findByRole("heading", { name: "Full document" });
    fireEvent.click(screen.getByRole("button", { name: text.backToFiles }));
    await openFile("NOTES.md");
    expect(screen.getByRole("button", { name: text.fileRaw }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(await screen.findByText(/# Second document/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Second document" })).toBeNull();
  });

  it("recognizes supported Markdown extensions regardless of case", async () => {
    const names = ["README.MD", "guide.markdown", "notes.mdown", "readme.mkd", "history.mkdn"];
    const { api } = fixture(
      Object.fromEntries(names.map((name) => [name, file(name, "# Supported extension")])),
    );
    render(<ProjectFiles api={api} project={project} text={text} visible />);

    for (const name of names) {
      await openFile(name);
      fireEvent.click(screen.getByRole("button", { name: text.fileRendered }));
      expect(await screen.findByRole("heading", { name: "Supported extension" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: text.backToFiles }));
    }
  });

  it("preserves raw text and images for files without a Markdown extension", async () => {
    const plain = "# Raw text\n\n```mermaid\nflowchart LR\n  A --> B\n```";
    const image = "data:image/png;base64,iVBORw0KGgo=";
    const { api } = fixture({
      "example.md.ts": file("example.md.ts", plain),
      "picture.png": { path: "picture.png", kind: "image", size: 10, content: image },
    });
    render(<ProjectFiles api={api} project={project} text={text} visible />);
    await openFile("example.md.ts");
    expect((await screen.findByText(/# Raw text/)).textContent).toBe(plain);
    expect(screen.queryByRole("button", { name: text.fileRaw })).toBeNull();
    expect(screen.queryByRole("button", { name: text.fileRendered })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Raw text" })).toBeNull();
    expect(screen.queryByRole("img", { name: "Mermaid chart" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: text.backToFiles }));
    await openFile("picture.png");
    expect((await screen.findByRole("img", { name: "picture.png" })).getAttribute("src")).toBe(
      image,
    );
    expect(screen.queryByRole("button", { name: text.fileRendered })).toBeNull();
    expect(screen.queryByRole("article", { name: text.filePreview })).toBeNull();
  });

  it("keeps binary and oversized Markdown file notices instead of rendering their content", async () => {
    const { api } = fixture({
      "binary.md": { path: "binary.md", kind: "binary", size: 100, content: markdown },
      "large.md": { path: "large.md", kind: "too-large", size: 10_000_000, content: markdown },
    });
    render(<ProjectFiles api={api} project={project} text={text} visible />);

    for (const sample of [
      { name: "binary.md", notice: text.fileBinary },
      { name: "large.md", notice: text.fileTooLarge },
    ]) {
      await openFile(sample.name);
      expect(await screen.findByText(sample.notice)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: text.fileRendered }));
      expect(screen.getByText(sample.notice)).toBeTruthy();
      expect(screen.queryByRole("article", { name: text.filePreview })).toBeNull();
      expect(screen.queryByRole("heading", { name: "Full document" })).toBeNull();
      expect(screen.queryByRole("img", { name: "Mermaid chart" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: text.backToFiles }));
    }
  });

  it("keeps a read failure visible when switching preview modes", async () => {
    const { api, readProjectFile } = fixture();
    readProjectFile.mockRejectedValueOnce(new Error("Cannot read Markdown file"));
    render(<ProjectFiles api={api} project={project} text={text} visible />);
    await openFile();
    expect((await screen.findByRole("alert")).textContent).toBe("Cannot read Markdown file");

    fireEvent.click(screen.getByRole("button", { name: text.fileRendered }));
    expect(screen.getByRole("alert").textContent).toBe("Cannot read Markdown file");
    expect(screen.queryByRole("article", { name: text.filePreview })).toBeNull();
    expect(screen.queryByRole("img", { name: "Mermaid chart" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: text.fileRaw }));
    expect(screen.getByRole("alert").textContent).toBe("Cannot read Markdown file");
    expect(readProjectFile).toHaveBeenCalledTimes(1);
  });

  it("localizes the raw and preview controls in Chinese", async () => {
    const { api } = fixture();
    const zh = strings("zh-CN");
    render(
      <UILocaleProvider language="zh-CN">
        <ProjectFiles api={api} project={project} text={zh} visible />
      </UILocaleProvider>,
    );
    await openFile();
    await screen.findByText(/# Full document/);
    const raw = screen.getByRole("button", { name: "原始" });
    const preview = screen.getByRole("button", { name: "预览" });
    expect(raw.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(preview);
    expect(preview.getAttribute("aria-pressed")).toBe("true");
    const article = await screen.findByRole("article", { name: zh.filePreview });
    expect(await within(article).findByRole("img", { name: "Mermaid 图表" })).toBeTruthy();
    await waitFor(() =>
      expect(within(article).getByText("Final paragraph survives.")).toBeTruthy(),
    );
  });
});
