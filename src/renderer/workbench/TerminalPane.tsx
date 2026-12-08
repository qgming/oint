import { FitAddon } from "@xterm/addon-fit";
import { type ITheme, Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import { isThemeStyle } from "@/shared/themes";
import type { TerminalEvent, WorkbenchApi } from "@/shared/workbench";
import type { UIStrings } from "./strings";
import { THEME_PALETTES } from "./themes";

const lightAnsi: ITheme = {
  black: "#262626",
  red: "#b4434d",
  green: "#488574",
  yellow: "#b2802d",
  blue: "#3874bd",
  magenta: "#7c5cbf",
  cyan: "#2f8f83",
  white: "#d4d4d4",
  brightBlack: "#6b6b6b",
  brightRed: "#cf3f4a",
  brightGreen: "#3f9a7a",
  brightYellow: "#c8952f",
  brightBlue: "#4a87cf",
  brightMagenta: "#9370d8",
  brightCyan: "#3aa89a",
  brightWhite: "#ffffff",
};

const darkAnsi: ITheme = {
  black: "#171717",
  red: "#e88c94",
  green: "#7ebda8",
  yellow: "#d4ad67",
  blue: "#80b4f3",
  magenta: "#a98ae6",
  cyan: "#55b3a5",
  white: "#c8c8c8",
  brightBlack: "#8a8a8a",
  brightRed: "#f4a2a9",
  brightGreen: "#9ad4bf",
  brightYellow: "#e6c07d",
  brightBlue: "#9cc6f7",
  brightMagenta: "#bfa3f0",
  brightCyan: "#6fc9bb",
  brightWhite: "#ffffff",
};

function currentTheme(): ITheme {
  const root = document.documentElement;
  const dark = root.classList.contains("dark");
  const style = isThemeStyle(root.dataset.themeStyle) ? root.dataset.themeStyle : "classic";
  const palette = THEME_PALETTES[style][dark ? "dark" : "light"];
  return {
    ...(dark ? darkAnsi : lightAnsi),
    background: palette.bg,
    foreground: palette.text,
    cursor: palette.text,
    cursorAccent: palette.bg,
    selectionBackground: palette.selection,
    selectionForeground: palette.text,
  };
}

export function TerminalPane({
  api,
  id,
  visible,
  text,
}: {
  api: WorkbenchApi;
  id: string;
  visible: boolean;
  text: UIStrings;
}) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const fitAddon = useRef<FitAddon | null>(null);
  // Localized labels must not tear down and clear the terminal buffer on a language switch.
  const exitedLabel = useRef(text.terminalExited);
  exitedLabel.current = text.terminalExited;

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const view = new Terminal({
      cursorBlink: true,
      fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, monospace',
      fontSize: 12.5,
      lineHeight: 1.2,
      scrollback: 5000,
      theme: currentTheme(),
    });
    const fit = new FitAddon();
    view.loadAddon(fit);
    view.open(element);
    terminal.current = view;
    fitAddon.current = fit;
    const fitToContainer = () => {
      // Hidden or collapsed panels have no measurable cells; refit once shown.
      if (!element.clientWidth || !element.clientHeight) return;
      try {
        fit.fit();
      } catch {
        // A layout change can race the renderer's next paint.
      }
    };
    const input = view.onData((data) => api.writeTerminal(id, data));
    const resized = view.onResize(({ cols, rows }) => api.resizeTerminal(id, cols, rows));
    const unsubscribe = api.subscribeTerminal((event: TerminalEvent) => {
      if (event.id !== id) return;
      if (event.type === "data") view.write(event.data);
      else view.write(`\r\n\x1b[2m${exitedLabel.current} (${event.code})\x1b[0m\r\n`);
    });
    // Defer the ready signal one frame so StrictMode's mount/unmount replay does
    // not flush the buffered prompt into a terminal that is about to dispose.
    const ready = requestAnimationFrame(() => api.readyTerminal(id));
    const observer = new ResizeObserver(() => requestAnimationFrame(fitToContainer));
    observer.observe(element);
    const themeObserver = new MutationObserver(() => {
      view.options.theme = currentTheme();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme-style"],
    });
    const frame = requestAnimationFrame(fitToContainer);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(ready);
      observer.disconnect();
      themeObserver.disconnect();
      input.dispose();
      resized.dispose();
      unsubscribe();
      terminal.current = null;
      fitAddon.current = null;
      view.dispose();
    };
  }, [api, id]);

  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      const element = host.current;
      if (element?.clientWidth && element.clientHeight) {
        try {
          fitAddon.current?.fit();
        } catch {
          // Ignore a fit that raced the opening transition.
        }
      }
      terminal.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);

  return <div className="wb-terminal" ref={host} />;
}
