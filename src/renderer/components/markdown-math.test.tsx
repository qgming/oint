import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "./markdown";

function formulas(container: HTMLElement) {
  return Array.from(
    container.querySelectorAll("annotation[encoding='application/x-tex']"),
    (node) => node.textContent,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Markdown math rendering", () => {
  it.each(["static", "streaming"] as const)(
    "typesets single-dollar inline formulas with accessible MathML in %s mode",
    (mode) => {
      const { container } = render(
        <Markdown mode={mode} isAnimating={false}>
          {"Energy $E = mc^2$ stays in its paragraph."}
        </Markdown>,
      );

      expect(formulas(container)).toEqual(["E = mc^2"]);
      const math = container.querySelector("math");
      expect(math?.getAttribute("xmlns")).toBe("http://www.w3.org/1998/Math/MathML");
      expect(math?.querySelector("msup")?.textContent).toBe("c2");
      expect(container.querySelector(".katex-html")?.getAttribute("aria-hidden")).toBe("true");
      expect(container.querySelector(".katex-display")).toBeNull();
      expect(container.querySelector("p")?.textContent).toContain("Energy ");
      expect(container.querySelector("p")?.textContent).toContain(" stays in its paragraph.");
    },
  );

  it("supports double-dollar inline formulas and multiline display formulas in a static file preview", () => {
    const { container } = render(
      <Markdown mode="static" isAnimating={false}>
        {String.raw`Inline $$x^2$$ stays inline.

$$
\int_0^1 x^2\,dx = \frac{1}{3}
$$

The final paragraph survives.`}
      </Markdown>,
    );

    expect(formulas(container)).toEqual(["x^2", String.raw`\int_0^1 x^2\,dx = \frac{1}{3}`]);
    const display = container.querySelectorAll(".katex-display");
    expect(display).toHaveLength(1);
    expect(display[0]?.querySelector("math")?.getAttribute("display")).toBe("block");
    expect(display[0]?.querySelector("mfrac")).toBeTruthy();
    expect(screen.getByText("The final paragraph survives.")).toBeTruthy();
  });

  it("renders a math code fence before the custom ordinary-code renderer", () => {
    const { container } = render(
      <Markdown mode="static">{"```math\n\\sqrt{x^2 + y^2}\n```"}</Markdown>,
    );

    expect(formulas(container)).toEqual(["\\sqrt{x^2 + y^2}\n"]);
    expect(container.querySelector(".katex-display math msqrt")).toBeTruthy();
    expect(container.querySelector("pre code")).toBeNull();
  });

  it("completes an unfinished inline formula during streaming and updates the completed expression", () => {
    const { container, rerender } = render(<Markdown>{"Live $x"}</Markdown>);

    expect(formulas(container)).toEqual(["x"]);
    rerender(<Markdown>{"Live $x^2$ and a completed explanation."}</Markdown>);
    expect(formulas(container)).toEqual(["x^2"]);
    expect(container.querySelector("math msup")?.textContent).toBe("x2");
    expect(screen.getByText(/and a completed explanation/)).toBeTruthy();
  });

  it("completes an unfinished display delimiter without losing content as the formula streams", () => {
    const { container, rerender } = render(
      <Markdown>{String.raw`$$
\sum_{n=1}^{N} n`}</Markdown>,
    );

    expect(formulas(container)).toEqual([String.raw`\sum_{n=1}^{N} n`]);
    expect(container.querySelector(".katex-display")).toBeTruthy();
    rerender(
      <Markdown isAnimating={false}>{String.raw`$$
\sum_{n=1}^{N} n = \frac{N(N+1)}{2}
$$

Complete.`}</Markdown>,
    );
    expect(formulas(container)).toEqual([String.raw`\sum_{n=1}^{N} n = \frac{N(N+1)}{2}`]);
    expect(container.querySelector(".katex-display mfrac")).toBeTruthy();
    expect(screen.getByText("Complete.")).toBeTruthy();
  });

  it("keeps a partial TeX error readable and recovers when the next chunk completes it", () => {
    const { container, rerender } = render(<Markdown>{String.raw`Before $\frac{1}{`}</Markdown>);

    const error = container.querySelector(".katex-error");
    expect(error?.textContent).toBe(String.raw`\frac{1}{`);
    expect(error?.getAttribute("title")).toContain("KaTeX parse error");
    rerender(<Markdown>{String.raw`Before $\frac{1}{2}$ after.`}</Markdown>);
    expect(container.querySelector(".katex-error")).toBeNull();
    expect(formulas(container)).toEqual([String.raw`\frac{1}{2}`]);
    expect(screen.getByText(/ after\./)).toBeTruthy();
  });

  it("keeps invalid display TeX and the rest of a static Markdown document readable", () => {
    const { container, rerender } = render(
      <Markdown mode="static">{String.raw`$$
\frac{1}{
$$

Still **readable**.`}</Markdown>,
    );

    expect(container.querySelector(".katex-error")?.textContent).toBe(String.raw`\frac{1}{`);
    expect(screen.getByText("readable", { selector: "[data-streamdown='strong']" })).toBeTruthy();
    rerender(
      <Markdown mode="static">{String.raw`$$
\frac{1}{2}
$$

Still **readable**.`}</Markdown>,
    );
    expect(container.querySelector(".katex-error")).toBeNull();
    expect(container.querySelector(".katex-display mfrac")).toBeTruthy();
  });

  it("leaves math delimiters inside inline code and ordinary code fences untouched", () => {
    const literal = "$x + y$ and $$z^2$$";
    const inline = `\`${literal}\``;
    const { container } = render(
      <Markdown mode="static">{[inline, "", "```text", literal, "```"].join("\n")}</Markdown>,
    );

    expect(container.querySelector(".katex")).toBeNull();
    const code = Array.from(container.querySelectorAll("code"), (node) => node.textContent);
    expect(code).toEqual([literal, literal]);
  });

  it("keeps escaped currency dollars literal", () => {
    const { container } = render(
      <Markdown mode="static">{String.raw`Price \$5.00 and \$10.00.`}</Markdown>,
    );

    expect(container.querySelector(".katex")).toBeNull();
    expect(screen.getByText("Price $5.00 and $10.00.")).toBeTruthy();
  });

  it("preserves the math defaults when callers supply other plugins and streaming options", () => {
    const { container, rerender } = render(
      <Markdown className="file-preview" plugins={{}} remend={{ inlineCode: false }}>
        {"$x^2"}
      </Markdown>,
    );

    expect(formulas(container)).toEqual(["x^2"]);
    expect(container.firstElementChild?.classList.contains("file-preview")).toBe(true);
    rerender(<Markdown remend={{ inlineKatex: false }}>{"$x^2"}</Markdown>);
    expect(container.querySelector(".katex")).toBeNull();
    expect(screen.getByText("$x^2")).toBeTruthy();
  });

  it("keeps untrusted TeX links, images and HTML commands disabled", () => {
    const { container } = render(
      <Markdown mode="static">
        {String.raw`$\href{https://example.com}{link}\includegraphics{https://example.com/image.png}\htmlClass{injected}{x}$`}
      </Markdown>,
    );

    expect(container.querySelector(".katex")).toBeTruthy();
    expect(container.querySelector("a, img, .injected")).toBeNull();
    expect(formulas(container)).toEqual([
      String.raw`\href{https://example.com}{link}\includegraphics{https://example.com/image.png}\htmlClass{injected}{x}`,
    ]);
  });

  it("renders math and a real Pele Mermaid chart in the same Markdown document", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    const { container } = render(
      <Markdown mode="static" isAnimating={false}>
        {["Formula $x^2$.", "", "```mermaid", "flowchart LR", "A[Start] --> B[Finish]", "```"].join(
          "\n",
        )}
      </Markdown>,
    );

    expect(formulas(container)).toEqual(["x^2"]);
    const chart = await screen.findByRole("img", { name: "Mermaid chart" });
    expect(chart.matches("svg")).toBe(true);
    expect(chart.textContent).toContain("Finish");
    expect(container.querySelector("math msup")?.textContent).toBe("x2");
  });
});
