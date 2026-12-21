import { cleanup, colorScheme, effect, signal, Text, View } from "nsh";
import { Terminal, type TerminalPalette, type TerminalRef } from "nsh/base";
import { terminalClose, terminalOpen, terminalResize, terminalWrite, type TerminalChunk } from "../workbench";
import { t } from "../i18n";

const LIGHT_PALETTE: TerminalPalette = {
  foreground: "#262626",
  background: "#fafafa",
  ansi: [
    "#262626", "#b4434d", "#488574", "#b2802d", "#3874bd", "#7c5cbf", "#2f8f83", "#d4d4d4",
    "#6b6b6b", "#cf3f4a", "#3f9a7a", "#c8952f", "#4a87cf", "#9370d8", "#3aa89a", "#ffffff",
  ],
};

const DARK_PALETTE: TerminalPalette = {
  foreground: "#eeeeee",
  background: "#171717",
  ansi: [
    "#171717", "#e88c94", "#7ebda8", "#d4ad67", "#80b4f3", "#a98ae6", "#55b3a5", "#c8c8c8",
    "#8a8a8a", "#f4a2a9", "#9ad4bf", "#e6c07d", "#9cc6f7", "#bfa3f0", "#6fc9bb", "#ffffff",
  ],
};

export interface TerminalSurfaceProps {
  id: string;
  cwd: string;
  visible: boolean;
}

export function TerminalSurface(props: TerminalSurfaceProps) {
  let termRef: TerminalRef | undefined;
  let sessionId = "";
  let pendingChunks: string[] = [];
  let cols = 80;
  let rows = 24;
  const error = signal("");
  const exited = signal(false);

  const flush = () => {
    if (!termRef || !pendingChunks.length) return;
    const chunks = pendingChunks;
    pendingChunks = [];
    for (const chunk of chunks) termRef.write(chunk);
  };

  const start = () => {
    if (sessionId) return;
    try {
      sessionId = terminalOpen(props.cwd, cols, rows, (chunk: TerminalChunk) => {
        if (chunk.data) {
          if (termRef) termRef.write(chunk.data);
          else pendingChunks.push(chunk.data);
        }
        if (chunk.closed) {
          exited.set(true);
          const notice = "\r\n\x1b[2m" + t("inspector.terminal.exited") + "\x1b[0m\r\n";
          if (termRef) termRef.write(notice);
          else pendingChunks.push(notice);
        }
      });
    } catch (reason) {
      error.set(reason instanceof Error ? reason.message : String(reason));
    }
  };

  start();

  effect(() => {
    if (props.visible && termRef) {
      termRef.focus();
    }
  });

  cleanup(() => {
    if (sessionId) {
      try { terminalClose(sessionId); } catch {}
      sessionId = "";
    }
  });

  const palette = () => colorScheme() === "dark" ? DARK_PALETTE : LIGHT_PALETTE;

  return (
    <View testID={`inspector-terminal-${props.id}`} class="min-h-0 min-w-0 flex-1 bg-background">
      {!!error() && (
        <View class="border-b border-border px-3 py-2">
          <Text class="text-xs text-destructive">{error()}</Text>
        </View>
      )}
      <Terminal
        ref={(value) => {
          termRef = value;
          flush();
          if (props.visible) value.focus();
        }}
        class="min-h-0 min-w-0 flex-1 px-2 py-1.5"
        fontSize={12.5}
        lineHeight={18}
        scrollback={5000}
        cursorBlink={!exited()}
        palette={palette()}
        accessibilityLabel={t("inspector.terminal.label")}
        onData={({ data }) => {
          if (!sessionId || exited()) return;
          try { terminalWrite(sessionId, data); } catch {}
        }}
        onResize={({ cols: nextCols, rows: nextRows }) => {
          cols = nextCols;
          rows = nextRows;
          if (!sessionId || exited()) return;
          try { terminalResize(sessionId, nextCols, nextRows); } catch {}
        }}
      />
    </View>
  );
}
