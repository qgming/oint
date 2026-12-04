import type { WorkbenchApi } from "@/shared/workbench";

declare global {
  interface Window {
    oint: WorkbenchApi;
  }
}
