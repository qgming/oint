import { Minus, Square, X } from "lucide-react";
import { Button } from "@/renderer/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/renderer/components/ui/tooltip";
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
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="unstyled"
              size="unstyled"
              type="button"
              aria-label={text.minimize}
              onClick={() => void api.window("minimize").catch(onError)}
            />
          }
        >
          <Minus size={15} />
        </TooltipTrigger>
        <TooltipContent>{text.minimize}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="unstyled"
              size="unstyled"
              type="button"
              aria-label={text.maximize}
              onClick={() => void api.window("maximize").catch(onError)}
            />
          }
        >
          <Square size={12} />
        </TooltipTrigger>
        <TooltipContent>{text.maximize}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="unstyled"
              size="unstyled"
              type="button"
              className="wb-window-close"
              aria-label={text.closeWindow}
              onClick={() => void api.window("close").catch(onError)}
            />
          }
        >
          <X size={16} />
        </TooltipTrigger>
        <TooltipContent>{text.closeWindowDescription}</TooltipContent>
      </Tooltip>
    </div>
  );
}
