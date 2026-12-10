import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { initializeWorkbenchAppearance } from "./workbench/appearance";
import { WorkbenchApp } from "./workbench/WorkbenchApp";

initializeWorkbenchAppearance();

const container = document.getElementById("root");
if (!container) {
  throw new Error("未找到 #root 容器");
}

createRoot(container).render(
  <StrictMode>
    <WorkbenchApp />
  </StrictMode>,
);
