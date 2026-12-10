import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectFilePreview, WorkbenchApi } from "@/shared/workbench";
import { ProjectFileMarkdown, resolveProjectMarkdownUrl } from "./ProjectFileMarkdown";
import { ProjectFiles } from "./ProjectFiles";
import { strings } from "./strings";

const text = strings("en-US");
const project = { id: "project", name: "Example", path: "D:\\example", createdAt: 1 };
const png = "data:image/png;base64,iVBORw0KGgo=";
const refreshedPng = "data:image/png;base64,iVBORw0KGgpGcmVzaA==";

function file(path: string, content: string): ProjectFilePreview {
  return { path, content, size: content.length, kind: "text" };
}

function image(path: string, content = png): ProjectFilePreview {
  return { path, content, size: 20, kind: "image" };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture(files: Record<string, ProjectFilePreview> = {}) {
  const readProjectFile = vi.fn(async (_projectId: string, path: string) => {
    const result = files[path];
    if (!result) throw new Error(`Missing file: ${path}`);
    return result;
  });
  const listProjectFiles = vi.fn(async () => ({
    entries: Object.keys(files).map((path) => ({ path, name: path, kind: "file" as const })),
    truncated: false,
  }));
  const api = { readProjectFile, listProjectFiles } as unknown as WorkbenchApi;
  const onNavigate = vi.fn();
  const props = { api, projectId: project.id, path: "README.md", text, refresh: 0, onNavigate };
  return { api, props, onNavigate, readProjectFile };
}

beforeEach(() => {
  // Keep actual Streamdown, Pele and KaTeX; supply only jsdom's missing layout facilities.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("project Markdown URLs", () => {
  it.each([
    ["public/oint.png", "README.md", "public/oint.png"],
    ["../assets/icon.png", "docs/nested.md", "assets/icon.png"],
    ["./nested-assets/icon.png", "docs/nested.md", "docs/nested-assets/icon.png"],
    ["/public/oint.png", "docs/nested.md", "public/oint.png"],
    ["../assets/图片%20示例.png?raw=1#part", "docs/nested.md", "assets/图片 示例.png"],
    ["#中文-片段", "docs/nested.md", "docs/nested.md"],
  ])("resolves %s from %s within the project", (value, documentPath, path) => {
    expect(resolveProjectMarkdownUrl(value, documentPath)).toMatchObject({ kind: "local", path });
  });

  it.each([
    "../../outside.png",
    "%2e%2e/%2e%2e/outside.png",
    "..%2f..%2foutside.png",
    "..%5c..%5coutside.png",
    "C:/private.png",
    "file:///private.png",
    "\\\\server\\private.png",
    "file.png:secret",
    "file.png%3asecret",
    "assets/%00.png",
    "assets/%invalid.png",
  ])("rejects an unsafe or malformed file reference %s", (value) => {
    expect(resolveProjectMarkdownUrl(value, "docs/nested.md")).toBeUndefined();
  });
});

describe("project Markdown resources", () => {
  it("renders bare Markdown and HTML images alongside real Mermaid and math without leaking marker URLs", async () => {
    const { props, readProjectFile, onNavigate } = fixture({
      "public/oint.png": image("public/oint.png"),
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(
      <ProjectFileMarkdown {...props}>
        {[
          "# Full document",
          "![Markdown logo](public/oint.png)",
          '<p><img src="public/oint.png" alt="HTML logo" width="112" height="112" /></p>',
          "[Guide](docs/guide.md#target)",
          "Energy $E=mc^2$.",
          "```mermaid\nflowchart LR\n  A[Start] --> B[Finish]\n```",
          "Final paragraph survives.",
        ].join("\n\n")}
      </ProjectFileMarkdown>,
    );

    const logo = await screen.findByRole("img", { name: "Markdown logo" });
    await waitFor(() => expect(logo.getAttribute("src")).toBe(png));
    expect(screen.getByRole("img", { name: "HTML logo" }).getAttribute("src")).toBe(png);
    expect(screen.getByRole("img", { name: "HTML logo" }).getAttribute("width")).toBe("112");
    expect(readProjectFile).toHaveBeenCalledExactlyOnceWith(project.id, "public/oint.png");
    expect(container.querySelector("annotation[encoding='application/x-tex']")?.textContent).toBe(
      "E=mc^2",
    );
    const chart = await screen.findByRole("img", { name: "Mermaid chart" });
    expect(chart.matches("svg")).toBe(true);
    expect(chart.textContent).toContain("Finish");
    expect(screen.getByText("Final paragraph survives.")).toBeTruthy();
    expect(container.textContent).not.toContain("[blocked]");
    expect(container.innerHTML).not.toContain("oint-project-markdown.invalid");
    expect(consoleError).not.toHaveBeenCalled();

    const guide = screen.getByRole("link", { name: "Guide" });
    expect(guide.getAttribute("target")).toBeNull();
    fireEvent.click(guide);
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("docs/guide.md", "target");
  });

  it("normalizes nested parent references and encoded Unicode paths before reading or navigating", async () => {
    const { props, readProjectFile, onNavigate } = fixture({
      "assets/图片 示例.png": image("assets/图片 示例.png"),
      "docs/nested-assets/local.png": image("docs/nested-assets/local.png"),
    });
    render(
      <ProjectFileMarkdown {...props} path="docs/nested.md">
        {[
          '<img src="../assets/图片 示例.png" alt="raw path" />',
          "![encoded path](../assets/%E5%9B%BE%E7%89%87%20%E7%A4%BA%E4%BE%8B.png?raw=1)",
          "![nested path](./nested-assets/local.png)",
          "[中文文档](<中文 说明.md#中文-片段>)",
          "[Parent](../NOTES.md#notes-target)",
        ].join("\n\n")}
      </ProjectFileMarkdown>,
    );

    await waitFor(() =>
      expect(screen.getByRole("img", { name: "raw path" }).getAttribute("src")).toBe(png),
    );
    expect(screen.getByRole("img", { name: "encoded path" }).getAttribute("src")).toBe(png);
    expect(screen.getByRole("img", { name: "nested path" }).getAttribute("src")).toBe(png);
    expect(readProjectFile).toHaveBeenCalledTimes(2);
    expect(readProjectFile).toHaveBeenCalledWith(project.id, "assets/图片 示例.png");
    expect(readProjectFile).toHaveBeenCalledWith(project.id, "docs/nested-assets/local.png");
    fireEvent.click(screen.getByRole("link", { name: "中文文档" }));
    expect(onNavigate).toHaveBeenLastCalledWith("docs/中文 说明.md", "中文-片段");
    fireEvent.click(screen.getByRole("link", { name: "Parent" }));
    expect(onNavigate).toHaveBeenLastCalledWith("NOTES.md", "notes-target");
  });

  it("keeps fragments inside the current article and gives duplicate Unicode headings distinct targets", () => {
    const { props, readProjectFile, onNavigate } = fixture();
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    const { container } = render(
      <ProjectFileMarkdown {...props}>
        {[
          "[First](#中文-片段) [Second](README.md#中文-片段-1) [Custom](#custom)",
          "## 中文 片段",
          "First body.",
          "## 中文 片段",
          "Second body.",
          '<span id="custom">Explicit target.</span>',
        ].join("\n\n")}
      </ProjectFileMarkdown>,
    );

    const headings = screen.getAllByRole("heading", { name: "中文 片段" });
    expect(headings[0]?.id).not.toBe(headings[1]?.id);
    fireEvent.click(screen.getByRole("link", { name: "First" }));
    expect(scroll.mock.contexts.at(-1)).toBe(headings[0]);
    fireEvent.click(screen.getByRole("link", { name: "Second" }));
    expect(scroll.mock.contexts.at(-1)).toBe(headings[1]);
    fireEvent.click(screen.getByRole("link", { name: "Custom" }));
    expect(scroll.mock.contexts.at(-1)).toBe(container.querySelector("[id='user-content-custom']"));
    expect(onNavigate).not.toHaveBeenCalled();
    expect(readProjectFile).not.toHaveBeenCalled();
  });

  it("opens cross-file links in preview mode, scrolls after loading, and refreshes document and image contents", async () => {
    const files = {
      "README.md": file("README.md", "[Open guide](docs/guide.md#target-section)"),
      "docs/guide.md": file(
        "docs/guide.md",
        "## Target section\n\n![Guide logo](../public/oint.png)",
      ),
      "public/oint.png": image("public/oint.png"),
    };
    const { api, readProjectFile } = fixture(files);
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    render(<ProjectFiles api={api} project={project} text={text} visible />);
    fireEvent.click(await screen.findByRole("button", { name: "README.md" }));
    await screen.findByText(/\[Open guide\]/);
    fireEvent.click(screen.getByRole("button", { name: text.fileRendered }));
    fireEvent.click(await screen.findByRole("link", { name: "Open guide" }));
    const heading = await screen.findByRole("heading", { name: "Target section" });
    expect(
      screen.getByRole("button", { name: text.fileRendered }).getAttribute("aria-pressed"),
    ).toBe("true");
    await waitFor(() => expect(scroll.mock.contexts).toContain(heading));
    await waitFor(() =>
      expect(screen.getByRole("img", { name: "Guide logo" }).getAttribute("src")).toBe(png),
    );

    files["docs/guide.md"] = file(
      "docs/guide.md",
      "## Target section\n\nRefreshed body.\n\n![Guide logo](../public/oint.png)",
    );
    files["public/oint.png"] = image("public/oint.png", refreshedPng);
    fireEvent.click(screen.getByRole("button", { name: text.refreshFiles }));
    await screen.findByText("Refreshed body.");
    await waitFor(() =>
      expect(screen.getByRole("img", { name: "Guide logo" }).getAttribute("src")).toBe(
        refreshedPng,
      ),
    );
    expect(
      screen.getByRole("button", { name: text.fileRendered }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(readProjectFile.mock.calls.map(([, path]) => path)).toEqual([
      "README.md",
      "docs/guide.md",
      "public/oint.png",
      "docs/guide.md",
      "public/oint.png",
    ]);
  });

  it("filters obsolete image results when a refresh or source change overtakes an in-flight read", async () => {
    const { props, readProjectFile } = fixture();
    const initial = deferred<ProjectFilePreview>();
    const fresh = deferred<ProjectFilePreview>();
    const next = deferred<ProjectFilePreview>();
    readProjectFile
      .mockImplementationOnce(() => initial.promise)
      .mockImplementationOnce(() => fresh.promise)
      .mockImplementationOnce(() => next.promise);
    const view = render(
      <ProjectFileMarkdown {...props}>{"![Logo](assets/logo.png)"}</ProjectFileMarkdown>,
    );
    await waitFor(() => expect(readProjectFile).toHaveBeenCalledTimes(1));
    view.rerender(
      <ProjectFileMarkdown {...props} refresh={1}>
        {"![Logo](assets/logo.png)"}
      </ProjectFileMarkdown>,
    );
    await waitFor(() => expect(readProjectFile).toHaveBeenCalledTimes(2));
    await act(async () => initial.resolve(image("assets/logo.png")));
    expect(screen.queryByRole("img", { name: "Logo" })).toBeNull();
    await act(async () => fresh.resolve(image("assets/logo.png", refreshedPng)));
    expect(screen.getByRole("img", { name: "Logo" }).getAttribute("src")).toBe(refreshedPng);

    view.rerender(
      <ProjectFileMarkdown {...props} refresh={1}>
        {"![Logo](assets/next.png)"}
      </ProjectFileMarkdown>,
    );
    await waitFor(() => expect(readProjectFile).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole("img", { name: "Logo" })).toBeNull();
    await act(async () => next.resolve(image("assets/next.png")));
    expect(screen.getByRole("img", { name: "Logo" }).getAttribute("src")).toBe(png);
  });

  it("discards an unmounted preview's pending reads and reloads assets in a new preview", async () => {
    const { props, readProjectFile } = fixture();
    const pending = deferred<ProjectFilePreview>();
    readProjectFile
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce(image("assets/logo.png", refreshedPng));
    const view = render(
      <ProjectFileMarkdown {...props}>{"![Logo](assets/logo.png)"}</ProjectFileMarkdown>,
    );
    await waitFor(() => expect(readProjectFile).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => pending.resolve(image("assets/logo.png")));
    render(<ProjectFileMarkdown {...props}>{"![Logo](assets/logo.png)"}</ProjectFileMarkdown>);
    await waitFor(() =>
      expect(screen.getByRole("img", { name: "Logo" }).getAttribute("src")).toBe(refreshedPng),
    );
    expect(readProjectFile).toHaveBeenCalledTimes(2);
  });

  it("keeps missing, oversized, unsupported and denied image sources readable without injecting their contents", async () => {
    const { props, readProjectFile } = fixture({
      "large.png": { path: "large.png", kind: "too-large", size: 20_000_000 },
      "drawing.svg": file("drawing.svg", '<svg onload="alert(1)"><script>alert(1)</script></svg>'),
    });
    readProjectFile.mockRejectedValueOnce(new Error("This link points outside the project."));
    const { container } = render(
      <ProjectFileMarkdown {...props}>
        {
          "![Denied](escape/image.png)\n\n![Missing](missing.png)\n\n![Large](large.png)\n\n![SVG](drawing.svg)"
        }
      </ProjectFileMarkdown>,
    );
    await waitFor(() =>
      expect(screen.getByText("Denied").getAttribute("title")).toContain("outside"),
    );
    await waitFor(() =>
      expect(screen.getByText("Missing").getAttribute("title")).toContain("Missing file"),
    );
    await waitFor(() =>
      expect(screen.getByText("Large").getAttribute("title")).toBe(text.fileTooLarge),
    );
    await waitFor(() =>
      expect(screen.getByText("SVG").getAttribute("title")).toBe(text.fileBinary),
    );
    expect(container.querySelector("img, svg, script")).toBeNull();
    expect(container.innerHTML).not.toContain("oint-project-markdown.invalid");
  });

  it("preserves sanitization and blocks unsafe file references before any resource read", async () => {
    const { props, readProjectFile, onNavigate } = fixture();
    const { container } = render(
      <ProjectFileMarkdown {...props} path="docs/nested.md">
        {[
          '<script>alert("script")</script>',
          '<img src="../../outside.png" alt="outside" onerror="alert(1)" />',
          '<img src="%2e%2e/%2e%2e/outside.png" alt="encoded escape" />',
          '<img src="..%5c..%5coutside.png" alt="encoded separators" />',
          '<img src="file:///private.png" alt="absolute" />',
          '<a href="file.png:secret" onclick="alert(1)">stream</a>',
          '<a href="javascript:alert(1)">javascript</a>',
          '<a href="../../outside.md">outside doc</a>',
          "```text\n![Literal](secret.png)\n```",
        ].join("\n\n")}
      </ProjectFileMarkdown>,
    );
    await Promise.resolve();
    expect(container.querySelector("script, img, a, [onerror], [onclick]")).toBeNull();
    expect(container.textContent).toContain("outside doc");
    expect(container.textContent).toContain("![Literal](secret.png)");
    expect(readProjectFile).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("keeps external links and images under the existing browser policy and never reads them as files", () => {
    const { props, readProjectFile } = fixture();
    render(
      <ProjectFileMarkdown {...props}>
        {
          "[Website](https://example.com/guide)\n\n![Badge](https://images.example.com/badge.png)\n\n![Similar host](https://oint-project-markdown.invalid.example/logo.png)"
        }
      </ProjectFileMarkdown>,
    );
    expect(screen.getByRole("button", { name: "Website" }).getAttribute("data-streamdown")).toBe(
      "link",
    );
    expect(screen.getByRole("img", { name: "Badge" }).getAttribute("src")).toBe(
      "https://images.example.com/badge.png",
    );
    expect(screen.getByRole("img", { name: "Similar host" }).getAttribute("src")).toBe(
      "https://oint-project-markdown.invalid.example/logo.png",
    );
    expect(readProjectFile).not.toHaveBeenCalled();
  });
});
