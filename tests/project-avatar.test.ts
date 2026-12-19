import { expect, test } from "nsh/test";
import { projectAvatarColor, projectInitials } from "../src/design/project-avatar";

test("project avatars use word initials or the first two letters of a single word", () => {
  expect(projectInitials("  Oint workspace  ")).toBe("OW");
  expect(projectInitials("Oint")).toBe("OI");
  expect(projectInitials("native-shell")).toBe("NS");
  expect(projectInitials("foo_bar")).toBe("FB");
  expect(projectInitials("éclair")).toBe("EC");
});

test("project avatars convert Chinese names to pinyin initials without a native lookup", () => {
  expect(projectInitials("项目 名称")).toBe("XM");
  expect(projectInitials("测试工程")).toBe("CS");
  expect(projectInitials("中文")).toBe("ZW");
  expect(projectInitials("臺灣專案")).toBe("TW");
  expect(projectInitials("🙂一二")).toBe("YE");
});

test("project avatars retain digits and always render two ASCII letters or numbers", () => {
  expect(projectInitials("a1")).toBe("A1");
  expect(projectInitials("7zip")).toBe("7Z");
  expect(projectInitials("2 workspace")).toBe("2W");
  expect(projectInitials("name 3")).toBe("N3");
  expect(projectInitials("项 2")).toBe("X2");
  expect(projectInitials("2026")).toBe("20");
  expect(projectInitials("Ａ１")).toBe("A1");
  expect(projectInitials("a")).toBe("AA");
  expect(projectInitials("7")).toBe("77");
  expect(projectInitials("项")).toBe("XX");
  for (const name of ["", "   ", "🙂", "--", "project", "我的项目", "a1", "7"]) {
    expect(/^[A-Z0-9]{2}$/.test(projectInitials(name))).toBe(true);
  }
  expect(projectInitials("   ")).toBe("OI");
});

test("project avatar palettes stay deterministic and vary across project identities", () => {
  expect(projectAvatarColor("project-1")).toBe(projectAvatarColor("project-1"));
  expect(projectAvatarColor("project-1")).not.toBe(projectAvatarColor("project-2"));
  const palettes = new Set(Array.from({ length: 32 }, (_, index) => projectAvatarColor("project-" + index)));
  expect(palettes.size).toBeGreaterThan(1);
});
