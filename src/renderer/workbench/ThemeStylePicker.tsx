import { Check, Moon, Sun } from "lucide-react";
import { useId } from "react";
import { THEME_STYLES, type ThemeMode, type ThemeStyle } from "@/shared/themes";
import type { UIStrings } from "./strings";
import { themeVariables } from "./themes";

export function ThemeStylePicker({
  mode,
  value,
  disabled,
  text,
  onChange,
}: {
  mode: ThemeMode;
  value: ThemeStyle;
  disabled: boolean;
  text: UIStrings;
  onChange: (style: ThemeStyle) => void;
}) {
  const id = useId();
  const labels: Record<ThemeStyle, string> = {
    classic: text.themeStyleClassic,
    blue: text.themeStyleBlue,
    green: text.themeStyleGreen,
    sand: text.themeStyleSand,
  };
  const ModeIcon = mode === "dark" ? Moon : Sun;

  return (
    <fieldset className="wb-theme-styles" aria-busy={disabled} aria-describedby={`${id}-hint`}>
      <legend>{text.themeStyle}</legend>
      <div className="wb-theme-styles-heading">
        <p id={`${id}-hint`}>{text.themeStyleDescription}</p>
        <span className="wb-theme-mode">
          <ModeIcon size={13} aria-hidden="true" />
          {mode === "dark" ? text.themeStyleDark : text.themeStyleLight}
        </span>
      </div>
      <div className="wb-theme-style-grid">
        {THEME_STYLES.map((style) => (
          <label className="wb-theme-choice" key={style}>
            <input
              type="radio"
              name={id}
              value={style}
              checked={value === style}
              aria-disabled={disabled}
              onChange={() => {
                if (!disabled) onChange(style);
              }}
            />
            <span className="wb-theme-choice-content">
              <span
                className="wb-theme-preview"
                style={themeVariables(mode, style)}
                aria-hidden="true"
              >
                <span className="wb-theme-preview-sidebar">
                  <span className="wb-theme-preview-brand" />
                  <span className="wb-theme-preview-session is-active" />
                  <span className="wb-theme-preview-session" />
                  <span className="wb-theme-preview-session" />
                </span>
                <span className="wb-theme-preview-main">
                  <span className="wb-theme-preview-title" />
                  <span className="wb-theme-preview-message" />
                  <span className="wb-theme-preview-line" />
                  <span className="wb-theme-preview-line is-short" />
                  <span className="wb-theme-preview-code" />
                  <span className="wb-theme-preview-composer">
                    <span />
                  </span>
                </span>
              </span>
              <span className="wb-theme-choice-label">
                {labels[style]}
                <Check className="wb-theme-choice-check" size={14} aria-hidden="true" />
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
