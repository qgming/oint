import { expect, test } from "nsh/test";
import { projectAvatarColor, projectInitials } from "../src/design/project-avatar";

test("project initials keep the first two Unicode characters without whitespace", () => {
  expect(projectInitials("  Oint workspace  ")).toBe("OI");
  expect(projectInitials("项目 名称")).toBe("项目");
  expect(projectInitials("🙂一二")).toBe("🙂一");
  expect(projectInitials("a")).toBe("A");
  expect(projectInitials("   ")).toBe("OI");
});

test("project avatar palettes stay deterministic and vary across project identities", () => {
  expect(projectAvatarColor("project-1")).toBe(projectAvatarColor("project-1"));
  expect(projectAvatarColor("project-1")).not.toBe(projectAvatarColor("project-2"));
  const palettes = new Set(Array.from({ length: 32 }, (_, index) => projectAvatarColor("project-" + index)));
  expect(palettes.size).toBeGreaterThan(1);
});
