import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UILocaleProvider } from "@/renderer/lib/ui-locale";
import { Markdown } from "./markdown";

const flowchart = "flowchart LR\n  A[Start] --> B[Finish]";

function fenced(source: string, language = "mermaid") {
  return `\`\`\`${language}\n${source}\n\`\`\``;
}

async function renderedChart(name = "Mermaid chart") {
  const chart = await screen.findByRole("img", { name });
  await waitFor(() =>
    expect(chart.matches("svg") || chart.querySelector("svg") !== null).toBe(true),
  );
  return chart;
}

beforeEach(() => {
  // jsdom has no canvas text measurement or layout. Pele estimates text widths
  // when a canvas context is unavailable; a positive width keeps mounts visible.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Markdown Mermaid diagrams", () => {
  it.each([
    { language: "mermaid", source: flowchart, labels: ["Start", "Finish"] },
    {
      language: "MERMAID",
      source: "sequenceDiagram\n  Alice->>Bob: Hello",
      labels: ["Alice", "Bob", "Hello"],
    },
  ])("renders a complete $language fence without losing surrounding Markdown", async (sample) => {
    render(
      <Markdown isAnimating={false}>
        {`Before the chart.\n\n${fenced(sample.source, sample.language)}\n\nAfter the chart.`}
      </Markdown>,
    );

    const chart = await renderedChart();
    for (const label of sample.labels) expect(chart.textContent).toContain(label);
    expect(screen.getByText("Before the chart.")).toBeTruthy();
    expect(screen.getByText("After the chart.")).toBeTruthy();
    expect(screen.queryByText("Failed to render Mermaid chart")).toBeNull();
  });

  it("shows an unfinished streaming fence as code, then renders it as soon as the fence closes", async () => {
    const view = render(<Markdown isAnimating>{`\`\`\`mermaid\n${flowchart}`}</Markdown>);

    expect(screen.queryByRole("img", { name: "Mermaid chart" })).toBeNull();
    expect(screen.getByText("flowchart LR")).toBeTruthy();
    expect(screen.queryByText("Failed to render Mermaid chart")).toBeNull();

    // The reply can continue streaming after this particular code block closes.
    view.rerender(<Markdown isAnimating>{fenced(flowchart)}</Markdown>);
    expect((await renderedChart()).textContent).toContain("Finish");
  });

  it("renders an unclosed fence when streaming has finished", async () => {
    const source = `\`\`\`mermaid\n${flowchart}`;
    const view = render(<Markdown isAnimating>{source}</Markdown>);
    expect(screen.queryByRole("img", { name: "Mermaid chart" })).toBeNull();

    view.rerender(<Markdown isAnimating={false}>{source}</Markdown>);
    expect((await renderedChart()).textContent).toContain("Start");
  });

  it("renders static Markdown used by team messages", async () => {
    render(
      <Markdown mode="static" isAnimating={false}>
        {fenced(flowchart)}
      </Markdown>,
    );

    expect((await renderedChart()).textContent).toContain("Finish");
  });

  it("keeps failed diagram source and nearby text readable, then recovers after an edit", async () => {
    const invalidSource = "this is not a diagram";
    const view = render(
      <Markdown isAnimating={false}>
        {`Before the broken chart.\n\n${fenced(invalidSource)}\n\nAfter the broken chart.`}
      </Markdown>,
    );

    expect(await screen.findByText("Failed to render Mermaid chart")).toBeTruthy();
    expect(screen.getByText(invalidSource)).toBeTruthy();
    expect(screen.getByText("Before the broken chart.")).toBeTruthy();
    expect(screen.getByText("After the broken chart.")).toBeTruthy();

    view.rerender(
      <Markdown isAnimating={false}>{fenced("flowchart LR\n  A[Recovered] --> B[Done]")}</Markdown>,
    );
    expect((await renderedChart()).textContent).toContain("Recovered");
    expect(screen.queryByText("Failed to render Mermaid chart")).toBeNull();
    expect(screen.queryByText(invalidSource)).toBeNull();
  });

  it("updates an existing diagram when the Markdown source changes", async () => {
    const view = render(<Markdown isAnimating={false}>{fenced(flowchart)}</Markdown>);
    expect((await renderedChart()).textContent).toContain("Start");

    view.rerender(
      <Markdown isAnimating={false}>
        {fenced("flowchart LR\n  A[Changed] --> B[Updated]")}
      </Markdown>,
    );
    await waitFor(() =>
      expect(screen.getByRole("img", { name: "Mermaid chart" }).textContent).toContain("Updated"),
    );
    expect(screen.getByRole("img", { name: "Mermaid chart" }).textContent).not.toContain("Start");
  });

  it("renders multiple diagrams with independent SVG identifiers", async () => {
    const titledFlowchart = flowchart.replace("\n", "\n  accTitle: Deployment pipeline\n");
    const view = render(
      <>
        <Markdown isAnimating={false}>
          {`${fenced(titledFlowchart)}\n\n${fenced("flowchart TD\n  A[Second] --> B[Chart]")}`}
        </Markdown>
        <Markdown isAnimating={false}>{fenced(titledFlowchart)}</Markdown>
      </>,
    );

    await waitFor(() => {
      const charts = screen.getAllByRole("img");
      expect(charts).toHaveLength(3);
      expect(
        charts.every((chart) => chart.matches("svg") || chart.querySelector("svg") !== null),
      ).toBe(true);
    });
    const identifiers = [...view.container.querySelectorAll("svg[id], svg [id]")].map(
      (element) => element.id,
    );
    expect(identifiers.length).toBeGreaterThan(0);
    expect(new Set(identifiers).size).toBe(identifiers.length);
    expect(screen.getAllByRole("img")[1]?.textContent).toContain("Second");
    expect(screen.getAllByRole("img", { name: "Deployment pipeline" })).toHaveLength(2);
  });

  it("copies Mermaid source and switches between the source and diagram", async () => {
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    try {
      render(<Markdown isAnimating={false}>{fenced(flowchart)}</Markdown>);
      await renderedChart();

      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy" })));
      expect(writeText).toHaveBeenCalledExactlyOnceWith(`${flowchart}\n`);

      fireEvent.click(screen.getByRole("button", { name: "Show source" }));
      expect(screen.queryByRole("img", { name: "Mermaid chart" })).toBeNull();
      expect(screen.getByText(/flowchart LR/).textContent).toBe(`${flowchart}\n`);

      fireEvent.click(screen.getByRole("button", { name: "Show diagram" }));
      expect((await renderedChart()).textContent).toContain("Finish");
      expect(screen.queryByText(/flowchart LR/)).toBeNull();
    } finally {
      if (clipboardDescriptor) {
        Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    }
  });

  it("localizes diagram accessibility and rendering failures", async () => {
    const view = render(
      <UILocaleProvider language="zh-CN">
        <Markdown isAnimating={false}>{fenced("this is not a diagram")}</Markdown>
      </UILocaleProvider>,
    );
    expect(await screen.findByText("无法渲染 Mermaid 图表")).toBeTruthy();

    view.rerender(
      <UILocaleProvider language="zh-CN">
        <Markdown isAnimating={false}>{fenced(flowchart)}</Markdown>
      </UILocaleProvider>,
    );
    expect((await renderedChart("Mermaid 图表")).textContent).toContain("Finish");
    expect(screen.queryByText("无法渲染 Mermaid 图表")).toBeNull();
  });

  it("keeps HTML-like labels inside SVG text and disables diagram click links", async () => {
    render(
      <Markdown isAnimating={false}>
        {fenced(
          'flowchart LR\n  A["<b>Safe label</b>"] --> B["<script>alert(1)</script>"]\n  click A "https://example.com"',
        )}
      </Markdown>,
    );

    const chart = await renderedChart();
    expect(chart.textContent).toContain("Safe label");
    expect(chart.querySelector("script, foreignObject, image, a")).toBeNull();
    expect(chart.querySelector("[onload], [onerror], [onclick]")).toBeNull();
  });

  it("preserves inline, ordinary fenced and unlabeled code", () => {
    render(
      <Markdown isAnimating={false}>
        {"Inline `mermaid`.\n\n```ts\nconst answer = 42;\n```\n\n```\nflowchart LR\n```"}
      </Markdown>,
    );

    expect(screen.queryByRole("img", { name: "Mermaid chart" })).toBeNull();
    expect(screen.getByText("mermaid").tagName).toBe("CODE");
    expect(screen.getByText("const answer = 42;")).toBeTruthy();
    expect(screen.getByText("flowchart LR")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Copy" })).toHaveLength(2);
  });
});
