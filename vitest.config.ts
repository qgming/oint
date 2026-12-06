import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

/** 与 vite.renderer.config.ts 一致的别名：@/ 指向 src/ */
const alias = { "@": path.resolve(import.meta.dirname, "./src") };

/**
 * 两个 project：
 * - node：主进程 / preload / 共享契约等纯逻辑，收 *.test.ts
 * - ui：渲染层组件，jsdom 环境，收 *.test.tsx，并加载 src/renderer/test-setup.ts 的 jsdom 垫片
 */
export default defineConfig({
  resolve: { alias },
  test: {
    exclude: [...configDefaults.exclude],
    projects: [
      {
        resolve: { alias },
        test: {
          name: "node",
          environment: "node",
          include: ["src/**/*.test.ts", "scripts/**/*.test.mjs"],
          exclude: [...configDefaults.exclude],
        },
      },
      {
        resolve: { alias },
        test: {
          name: "ui",
          environment: "jsdom",
          // CI 的共享 runner 需要为多步界面交互预留更多时间。
          testTimeout: process.env.CI ? 20_000 : 5_000,
          include: ["src/**/*.test.tsx"],
          exclude: [...configDefaults.exclude],
          // jsdom 缺 ResizeObserver / matchMedia，组件一用到就 ReferenceError（说明见该文件注释）
          setupFiles: ["src/renderer/test-setup.ts"],
        },
      },
    ],
  },
});
