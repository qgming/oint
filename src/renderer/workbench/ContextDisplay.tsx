// Adapted from assistant-ui's MIT-licensed Context display element:
// https://github.com/assistant-ui/assistant-ui/blob/main/packages/ui/src/components/react/assistant-ui/elements/context-display.radix.tsx
// Uses native context readings instead of accumulating usage across requests.
import type { ContextUsage } from "@/shared/workbench";
import type { UIStrings } from "./strings";

const tokens = (value: number) =>
  new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);

export function ContextDisplay({ usage, text }: { usage?: ContextUsage; text: UIStrings }) {
  if (!usage || usage.contextTokens === undefined) return null;
  const used = usage.contextTokens;
  const window = usage.contextWindow;
  const percent = window ? Math.min(100, Math.max(0, (used / window) * 100)) : undefined;
  const segments = [
    [text.inputTokens, usage.inputTokens],
    [text.cachedTokens, usage.cachedInputTokens],
    [text.outputTokens, usage.outputTokens],
    [text.reasoningTokens, usage.reasoningTokens],
  ] as const;
  return (
    <details className="wb-context-display">
      <summary data-slot="context-display-trigger" aria-label={text.contextUsage}>
        {percent !== undefined && (
          <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
            <circle
              cx="10"
              cy="10"
              r="7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              opacity="0.2"
            />
            <circle
              cx="10"
              cy="10"
              r="7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              pathLength="100"
              strokeDasharray={`${percent} 100`}
              transform="rotate(-90 10 10)"
            />
          </svg>
        )}
        <span>{percent === undefined ? tokens(used) : `${Math.round(percent)}%`}</span>
      </summary>
      <div className="wb-context-popover" data-slot="context-display-popover">
        <strong>{text.contextUsage}</strong>
        <p>
          {usage.estimated ? "≈ " : ""}
          {tokens(used)}
          {window ? ` / ${tokens(window)}` : ""} tokens
        </p>
        {percent !== undefined && (
          <div className="wb-context-track" data-slot="context-display-track">
            <span style={{ width: `${percent}%` }} />
          </div>
        )}
        {segments.map(([label, value]) =>
          value !== undefined && value > 0 ? (
            <div className="wb-context-row" key={label}>
              <span>{label}</span>
              <span>{tokens(value)}</span>
            </div>
          ) : null,
        )}
        <small>{usage.estimated ? text.nativeContextEstimate : text.latestNativeUsage}</small>
      </div>
    </details>
  );
}
