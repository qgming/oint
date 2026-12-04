import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { elicitationContent, elicitationForm } from "@/shared/elicitation";
import type { ApprovalRequest } from "@/shared/workbench";
import { ApprovalCard } from "./ApprovalCard";
import { strings } from "./strings";

afterEach(cleanup);

function request(schema: unknown): ApprovalRequest {
  return {
    id: "elicitation",
    sessionId: "session",
    turnId: "turn",
    backend: "codex",
    kind: "question",
    title: "MCP input",
    description: "Native server request",
    createdAt: 1,
    choices: [
      { id: "accept", label: "Submit" },
      { id: "decline", label: "Decline" },
      { id: "cancel", label: "Cancel" },
    ],
    ...elicitationForm(schema),
  };
}

const native = {
  type: "object",
  required: ["count", "enabled", "mode", "tags", "name"],
  properties: {
    count: { type: "integer", title: "Count", minimum: 1, maximum: 3 },
    enabled: { type: "boolean", title: "Enabled", default: false },
    mode: {
      type: "string",
      title: "Mode",
      oneOf: [
        { const: "fast", title: "Fast mode" },
        { const: "slow", title: "Slow mode" },
      ],
    },
    tags: {
      type: "array",
      title: "Tags",
      items: {
        anyOf: [
          { const: "a", title: "Alpha" },
          { const: "b", title: "Beta" },
        ],
      },
      minItems: 1,
      maxItems: 1,
    },
    name: {
      type: "string",
      title: "Name",
      description: "Your preferred display name",
      minLength: 2,
      maxLength: 8,
    },
    optional: { type: "number", title: "Optional number" },
  },
};

describe("native MCP approval forms", () => {
  it("opens only the explicit native authorization URL while keeping manual confirmation available", async () => {
    const respond = vi.fn().mockResolvedValue(undefined);
    const text = strings("en-US");
    render(
      <ApprovalCard
        request={{
          ...request(native),
          form: undefined,
          questions: undefined,
          url: "https://example.com/authorize?request=native",
          description: "Review the native authorization request",
        }}
        text={text}
        respond={respond}
      />,
    );
    const link = screen.getByRole("link", { name: text.openAuthorization });
    expect(link.getAttribute("href")).toBe("https://example.com/authorize?request=native");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(respond).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith("elicitation", { choice: "accept", answers: {} }),
    );
  });

  it.each([
    undefined,
    "javascript:alert(1)",
    "data:text/html,unsafe",
    "file:///C:/secret",
    "https://user:password@example.com/auth",
    "https://example.com/\nauth",
  ])("does not create authorization links from prose or an unsafe native URL: %s", (url) => {
    render(
      <ApprovalCard
        request={{
          ...request(native),
          url,
          description: "Open https://example.com/from-prose to continue",
        }}
        text={strings("en-US")}
        respond={vi.fn()}
      />,
    );
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("renders true defaults and titled choices, validates inputs, and returns real MCP value types", async () => {
    const respond = vi.fn().mockResolvedValue(undefined);
    const text = strings("en-US");
    render(<ApprovalCard request={request(native)} text={text} respond={respond} />);
    expect(screen.queryByRole("textbox", { name: text.otherAnswer })).toBeNull();
    expect(screen.getByText("Your preferred display name")).toBeTruthy();
    expect(
      within(screen.getByRole("radiogroup", { name: "Enabled" }))
        .getByRole("radio", { name: "No" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(respond).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Count" }).getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(
      screen.getAllByRole("alert").some((alert) => alert.textContent?.includes("Required")),
    ).toBe(true);

    fireEvent.change(screen.getByRole("textbox", { name: "Count" }), { target: { value: "1.5" } });
    fireEvent.click(screen.getByRole("radio", { name: "Fast mode" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Alpha" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Oint" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(respond).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(text.formInvalidInteger);

    fireEvent.change(screen.getByRole("textbox", { name: "Count" }), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(respond).toHaveBeenCalledOnce());
    const answer = respond.mock.calls[0]![1];
    expect(answer).toEqual({
      choice: "accept",
      answers: { count: ["2"], enabled: ["false"], mode: ["fast"], tags: ["a"], name: ["Oint"] },
    });
    expect(elicitationContent(native, answer.answers)).toEqual({
      count: 2,
      enabled: false,
      mode: "fast",
      tags: ["a"],
      name: "Oint",
    });
  });

  it.each(["en-US", "zh-CN"])("keeps boolean labels and validation localized: %s", (language) => {
    const text = strings(language);
    const respond = vi.fn();
    const schema = {
      type: "object",
      required: ["enabled"],
      properties: { enabled: { type: "boolean", title: "Enabled" } },
    };
    render(<ApprovalCard request={request(schema)} text={text} respond={respond} />);
    expect(screen.getByRole("radio", { name: text.formTrue })).toBeTruthy();
    expect(screen.getByRole("radio", { name: text.formFalse })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.getByRole("alert").textContent).toBe(text.formRequired);
    expect(respond).not.toHaveBeenCalled();
  });

  it("shows unsupported schema details and keeps cancellation available without accepting lossy content", async () => {
    const respond = vi.fn().mockResolvedValue(undefined);
    const text = strings("en-US");
    render(
      <ApprovalCard
        request={request({ type: "object", properties: { nested: { type: "object" } } })}
        text={text}
        respond={respond}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain(text.formUnsupported);
    expect(screen.getByRole("alert").textContent).toContain("nested");
    expect((screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith("elicitation", { choice: "cancel", answers: {} }),
    );
  });

  it("declines a valid schema with missing required values without running accept validation", async () => {
    const respond = vi.fn().mockResolvedValue(undefined);
    render(<ApprovalCard request={request(native)} text={strings("en-US")} respond={respond} />);
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith("elicitation", {
        choice: "decline",
        answers: { enabled: ["false"], tags: [] },
      }),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("can clear optional native defaults without replacing absence with false or zero", async () => {
    const respond = vi.fn().mockResolvedValue(undefined);
    const text = strings("en-US");
    const schema = {
      type: "object",
      properties: {
        enabled: { type: "boolean", title: "Enabled", default: false },
        number: { type: "number", title: "Number", default: 0 },
      },
    };
    render(<ApprovalCard request={request(schema)} text={text} respond={respond} />);
    fireEvent.click(screen.getByRole("button", { name: `${text.formClear}: Enabled` }));
    fireEvent.click(screen.getByRole("button", { name: `${text.formClear}: Number` }));
    expect(screen.getByRole("radio", { name: text.formFalse }).getAttribute("aria-checked")).toBe(
      "false",
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith("elicitation", { choice: "accept", answers: {} }),
    );
    expect(elicitationContent(schema, respond.mock.calls[0]![1].answers)).toEqual({});
  });

  it("does not preselect an empty enum id, but accepts it after explicit selection", async () => {
    const respond = vi.fn().mockResolvedValue(undefined);
    const schema = {
      type: "object",
      required: ["choice"],
      properties: {
        choice: { type: "string", enum: ["", "id"], enumNames: ["Empty value", "Named value"] },
      },
    };
    render(<ApprovalCard request={request(schema)} text={strings("en-US")} respond={respond} />);
    const empty = screen.getByRole("radio", { name: "Empty value" });
    expect(empty.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(respond).not.toHaveBeenCalled();
    fireEvent.click(empty);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith("elicitation", {
        choice: "accept",
        answers: { choice: [""] },
      }),
    );
    expect(elicitationContent(schema, respond.mock.calls[0]![1].answers)).toEqual({ choice: "" });
  });

  it("validates multi-selection constraints and keeps the selected values on a failed response", async () => {
    const respond = vi
      .fn()
      .mockRejectedValueOnce(new Error("IPC retry needed"))
      .mockResolvedValue(undefined);
    const schema = { type: "object", properties: { tags: native.properties.tags } };
    const text = strings("en-US");
    render(<ApprovalCard request={request(schema)} text={text} respond={respond} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Alpha" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Beta" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.getByRole("alert").textContent).toContain(`${text.formMaxItems}: 1`);
    expect(respond).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Alpha" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await screen.findByText("IPC retry needed");
    expect(screen.getByRole("checkbox", { name: "Beta" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(respond).toHaveBeenCalledTimes(2));
    expect(respond).toHaveBeenLastCalledWith("elicitation", {
      choice: "accept",
      answers: { tags: ["b"] },
    });
  });

  it("preserves legacy CLI question text and multi-select behavior", async () => {
    const respond = vi.fn().mockResolvedValue(undefined);
    const text = strings("en-US");
    const legacy: ApprovalRequest = {
      ...request(native),
      form: undefined,
      questions: [
        { id: "checks", label: "Checks", multiple: true, options: [{ id: "lint", label: "Lint" }] },
        { id: "note", label: "Note", secret: true },
      ],
    };
    const view = render(<ApprovalCard request={legacy} text={text} respond={respond} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Lint" }));
    fireEvent.change(view.container.querySelector("input[type=password]")!, {
      target: { value: "secret" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: text.otherAnswer }), {
      target: { value: " More detail " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith("elicitation", {
        choice: "accept",
        answers: { checks: ["lint"], note: ["secret"] },
        text: "More detail",
      }),
    );
  });
});
