import { Minus, Square, X } from "lucide-react";
import type { WorkbenchApi } from "@/shared/workbench";
import type { UIStrings } from "./strings";

export function WindowControls({
  api,
  text,
  onError,
}: {
  api: WorkbenchApi;
  text: UIStrings;
  onError: (reason: unknown) => void;
}) {
  return (
    <div className="wb-window-controls">
      <button
        type="button"
        aria-label={text.minimize}
        onClick={() => void api.window("minimize").catch(onError)}
      >
        <Minus size={15} />
      </button>
      <button
        type="button"
        aria-label={text.maximize}
        onClick={() => void api.window("maximize").catch(onError)}
      >
        <Square size={12} />
      </button>
      <button
        type="button"
        className="wb-window-close"
        aria-label={text.closeWindow}
        title={text.closeToTray}
        onClick={() => void api.window("close").catch(onError)}
      >
        <X size={16} />
      </button>
    </div>
  );
}
