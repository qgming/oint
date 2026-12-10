type BackgroundTask = "cli" | "titles" | "updates";

export function startWorkbenchBackground(tasks: {
  detect: () => Promise<unknown>;
  refreshTitles: () => Promise<unknown>;
  checkUpdates: () => Promise<unknown>;
  onError: (task: BackgroundTask, error: unknown) => void;
}): () => void {
  let stopped = false;
  let titlesTimer: ReturnType<typeof setTimeout> | undefined;
  const run = async (name: BackgroundTask, task: () => Promise<unknown>) => {
    if (stopped) return;
    try {
      await task();
    } catch (error) {
      if (!stopped) tasks.onError(name, error);
    }
  };
  // Called after the first window paint. Discovery publishes each CLI as it
  // becomes available; optional metadata waits for that initial work to settle.
  const discoveryTimer = setTimeout(() => {
    void run("cli", tasks.detect).then(() => {
      if (!stopped) titlesTimer = setTimeout(() => void run("titles", tasks.refreshTitles), 1_000);
    });
  }, 0);
  const updatesTimer = setTimeout(() => void run("updates", tasks.checkUpdates), 2_000);
  return () => {
    stopped = true;
    clearTimeout(discoveryTimer);
    clearTimeout(updatesTimer);
    clearTimeout(titlesTimer);
  };
}
