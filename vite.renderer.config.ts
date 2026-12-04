import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import electron from "vite-plugin-electron/simple";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  dependencies?: Record<string, string>;
};
const dependencyNames = Object.keys(pkg.dependencies ?? {});
const external = (id: string): boolean =>
  builtinModules.includes(id) ||
  id.startsWith("node:") ||
  dependencyNames.some((name) => id === name || id.startsWith(`${name}/`));
const alias = { "@": path.resolve(import.meta.dirname, "./src") };

export default defineConfig({
  base: "./",
  plugins: [
    react(),
    tailwindcss(),
    electron({
      main: {
        entry: { main: "src/main/index.ts" },
        vite: {
          resolve: { alias },
          build: { target: "node22", emptyOutDir: true, rolldownOptions: { external } },
        },
        onstart: async ({ startup }) => {
          const env = { ...process.env };
          delete env.ELECTRON_RUN_AS_NODE;
          await startup(["."], { env });
        },
      },
      // A sandboxed preload must be one self-contained CommonJS file.
      preload: {
        input: { preload: "src/preload/index.ts" },
        vite: {
          resolve: { alias },
          build: {
            emptyOutDir: false,
            target: "node22",
            rolldownOptions: {
              output: { format: "cjs", entryFileNames: "[name].cjs" },
            },
          },
        },
      },
    }),
  ],
  resolve: { alias },
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: "127.0.0.1" },
});
