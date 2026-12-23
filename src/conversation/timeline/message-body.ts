import { batch, cleanup, computed, effect, linkedSignal, signal } from "nsh";
import { messageText, toolInput, NATIVE_TRANSCRIPT_MESSAGE_PREFIX, type Message } from "../../workbench";
import { utf8Bytes } from "../../utf8";
import { t } from "../../i18n";

export function canRetainLoadedBody(
  previousId: string,
  currentId: string,
  previousTotal: number,
  currentTotal: number,
  previousPreview: string,
  currentPreview: string,
): boolean {
  return previousId === currentId && currentTotal >= previousTotal && currentPreview.startsWith(previousPreview);
}

export const DEFAULT_AUTO_BODY_BYTES = 256 * 1024;
export const FULL_BODY_AUTO_BYTES = 16 * 1024 * 1024;

interface LoadedBodyState {
  id: string;
  text: string;
  loaded: number;
  basePreview: string;
  baseTotal: number;
}

export function useMessageBody(
  message: () => Message,
  input = false,
  automatic: () => boolean = () => false,
  nativeAutomatic = true,
  maxAutoBytes = DEFAULT_AUTO_BODY_BYTES,
) {
  const bodyState = signal<LoadedBodyState | null>(null);
  const preview = computed(() => input ? message().toolInput : message().text);
  const total = computed(() => input ? message().toolInputBytes : message().textBytes);
  const contentKey = computed(() => `${message().id}:${total()}:${preview().length}`);
  const reading = linkedSignal(() => { message().id; return false; });
  const error = linkedSignal(() => { contentKey(); return ""; });
  let disposed = false;
  let requestSeq = 0;

  const retained = computed(() => {
    const state = bodyState();
    const current = message();
    if (!state) return null;
    return canRetainLoadedBody(state.id, current.id, state.baseTotal, total(), state.basePreview, preview()) ? state : null;
  });
  const text = computed(() => retained()?.text ?? preview());
  const previewBytes = computed(() => !input && !message().textTruncated ? total() : utf8Bytes(preview()));
  const offset = computed(() => retained()?.loaded ?? previewBytes());
  const remaining = computed(() => offset() < total());
  const exceedsAutoLimit = computed(() => !message().id.startsWith(NATIVE_TRANSCRIPT_MESSAGE_PREFIX) && total() > maxAutoBytes);
  cleanup(() => { disposed = true; requestSeq += 1; });

  const loadMore = async () => {
    if (disposed || reading() || !remaining()) return;
    const currentMessage = message();
    const id = currentMessage.id;
    const basePreview = preview();
    const baseTotal = total();
    const current = text();
    const start = offset();
    const request = ++requestSeq;
    const valid = () => !disposed && request === requestSeq
      && canRetainLoadedBody(id, message().id, baseTotal, total(), basePreview, preview());
    batch(() => {
      reading.set(true);
      error.set("");
    });
    try {
      const chunk = await (input ? toolInput(id, start) : messageText(id, start));
      if (!valid()) return;
      if (!chunk) throw new Error(input ? t("timeline.readInputFailed") : t("timeline.readTextFailed"));
      bodyState.set({
        id,
        text: current + chunk,
        loaded: start + utf8Bytes(chunk),
        basePreview,
        baseTotal,
      });
    } catch (reason) {
      if (valid()) error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!disposed && request === requestSeq) reading.set(false);
    }
  };

  effect(() => {
    const native = message().id.startsWith(NATIVE_TRANSCRIPT_MESSAGE_PREFIX);
    if ((automatic() || native && nativeAutomatic) && remaining() && !reading() && !error() && (native || total() <= maxAutoBytes)) {
      queueMicrotask(() => { void loadMore(); });
    }
  });

  return { text, remaining, reading, error, exceedsAutoLimit, loadMore };
}
