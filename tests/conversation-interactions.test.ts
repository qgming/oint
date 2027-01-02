import { expect, open, test } from "nsh/test";

test("copy feedback reflects written, failed, requested and rejected clipboard results", async () => {
  const outcomes: (() => Promise<unknown>)[] = [
    async () => "written",
    async () => "failed",
    async () => "requested",
    async () => { throw new Error("clipboard unavailable"); },
  ];
  const written: string[] = [];
  const app = await open("./fixtures/copy-button.tsx", {
    platform: "windows",
    modules: { nsh: { "Clipboard.writeText": (value: string) => { written.push(value); return outcomes.shift()!(); } } },
  });

  await app.press("id:copy-feedback");
  await app.waitUntil(() => app.accessibility("id:copy-feedback")?.label === "Copied");
  await app.press("id:copy-feedback");
  await app.waitUntil(() => app.accessibility("id:copy-feedback")?.label === "Could not copy. Try again");
  await app.press("id:copy-feedback");
  await app.waitUntil(() => app.accessibility("id:copy-feedback")?.label === "Copy requested; clipboard not confirmed");
  await app.press("id:copy-feedback");
  await app.waitUntil(() => app.accessibility("id:copy-feedback")?.label === "Could not access the clipboard. Try again");

  expect(written).toEqual(["first value", "first value", "first value", "first value"]);
});

test("copy feedback from an older recycled item cannot replace the current item state", async () => {
  const pending: ((value: unknown) => void)[] = [];
  const written: string[] = [];
  const app = await open("./fixtures/copy-button.tsx", {
    platform: "windows",
    modules: { nsh: { "Clipboard.writeText": (value: string) => {
      written.push(value);
      return new Promise((resolve) => pending.push(resolve));
    } } },
  });

  await app.press("id:copy-feedback");
  await app.waitUntil(() => pending.length === 1);
  await app.press("id:copy-fixture-recycle");
  await app.press("id:copy-feedback");
  await app.waitUntil(() => pending.length === 2);
  expect(app.accessibility("id:copy-feedback")?.label).toBe("Copying");
  expect(app.accessibility("id:copy-feedback")?.busy).toBe(true);
  pending[0]! ("written");
  await app.wait(0);
  expect(app.accessibility("id:copy-feedback")?.label).toBe("Copying");
  pending[1]! ("written");
  await app.waitUntil(() => app.accessibility("id:copy-feedback")?.label === "Copied");
  expect(app.accessibility("id:copy-feedback")?.busy).toBe(false);
  expect(written).toEqual(["first value", "first value"]);
});

test("approval options expose native radio and checkbox state without changing answer shapes", async () => {
  const app = await open("./fixtures/approval-fields.tsx", { platform: "windows" });
  expect(app.accessibility("id:option-approval-fields-0-0")?.role).toBe("radio");
  expect(app.accessibility("id:option-approval-fields-0-0")?.checked).toBe("false");
  expect(app.accessibility("id:option-approval-fields-0-1")?.checked).toBe("false");
  expect(app.accessibility("id:approval-fields-1")?.role).toBe("group");
  expect(app.accessibility("id:approval-fields-1")?.label).toBe("Multiple choice");
  expect(app.accessibility("id:option-approval-fields-1-0")?.role).toBe("checkbox");

  await app.press("id:option-approval-fields-0-0");
  expect(app.accessibility("id:option-approval-fields-0-0")?.checked).toBe("true");
  expect(app.texts("id:approval-field-answers")).toEqual(['[["first"],null]']);
  await app.keyboard.press("down");
  expect(app.accessibility("id:option-approval-fields-0-0")?.checked).toBe("false");
  expect(app.accessibility("id:option-approval-fields-0-1")?.checked).toBe("true");
  expect(app.texts("id:approval-field-answers")).toEqual(['[["second"],null]']);

  await app.press("id:option-approval-fields-1-0");
  await app.press("id:option-approval-fields-1-1");
  expect(app.accessibility("id:option-approval-fields-1-0")?.checked).toBe("true");
  expect(app.accessibility("id:option-approval-fields-1-1")?.checked).toBe("true");
  expect(app.texts("id:approval-field-answers")).toEqual(['[["second"],["red","blue"]]']);
  await app.press("id:option-approval-fields-1-0");
  expect(app.texts("id:approval-field-answers")).toEqual(['[["second"],["blue"]]']);

  await app.type("id:answer-approval-fields-2", "private value");
  expect(app.texts("id:approval-secret-length")).toEqual(["13"]);
  expect(app.texts().some((text) => text.includes("private value"))).toBe(false);
});
