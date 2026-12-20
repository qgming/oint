import { batch, cleanup, computed, effect, signal } from "nsh";
import { messageText, toolInput, NATIVE_TRANSCRIPT_MESSAGE_PREFIX, type Message } from "../../workbench";

export function canRetainLoadedBody(
  previousId: string,
  currentId: string,
  previousTotal: number,
  currentTotal: number,
  previousPreview: string,
  currentPreview: string,
): boolean {
  return previousId === currentId && currentTotal > previousTotal && currentPreview.startsWith(previousPreview);
}

export function useMessageBody(message: () => Message, input = false, automatic: () => boolean = () => false, nativeAutomatic = true) {
  const body = signal<string | null>(null);
  const loaded = signal(0);
  const reading = signal(false);
  const error = signal("");
  let identity = "";
  let version = -1;
  let generation = 0;
  const preview = computed(() => input ? message().toolInput : message().text);
  const total = computed(() => input ? message().toolInputBytes : message().textBytes);
  const text = computed(() => body() ?? preview());
  const previewBytes = computed(() => !input && !message().textTruncated ? total() : new TextEncoder().encode(preview()).length);
  const offset = computed(() => loaded() || previewBytes());
  const remaining = computed(() => offset() < total());
  let previousPreview = "";
  let previousTotal = 0;
  cleanup(() => { generation += 1; });

  effect(() => {
    const current = message();
    const currentPreview = preview();
    const currentTotal = total();
    if (identity === current.id && version === current.contentVersion
      && currentTotal === previousTotal && currentPreview === previousPreview) return;
    const appended = canRetainLoadedBody(identity, current.id, previousTotal, currentTotal, previousPreview, currentPreview);
    identity = current.id;
    version = current.contentVersion;
    previousPreview = currentPreview;
    previousTotal = currentTotal;
    if (!appended) {
      generation += 1;
      body.set(null);
      loaded.set(0);
      reading.set(false);
    }
    error.set("");
  });

  const loadMore = async () => {
    if (reading() || !remaining()) return;
    const id = message().id;
    const current = text();
    const start = offset();
    const request = generation;
    const valid = () => request === generation && id === message().id;
    reading.set(true);
    error.set("");
    try {
      const chunk = await (input ? toolInput(id, start) : messageText(id, start));
      if (!valid()) return;
      if (!chunk) throw new Error(input ? "未能读取工具输入" : "未能读取剩余正文");
      batch(() => {
        body.set(current + chunk);
        loaded.set(start + new TextEncoder().encode(chunk).length);
      });
    } catch (reason) {
      if (valid()) error.set(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (valid()) reading.set(false);
    }
  };

  effect(() => {
    const native = message().id.startsWith(NATIVE_TRANSCRIPT_MESSAGE_PREFIX);
    if ((automatic() || native && nativeAutomatic) && remaining() && !reading() && !error() && (native || total() <= 256 * 1024)) void loadMore();
  });

  return { text, remaining, reading, error, loadMore };
}
