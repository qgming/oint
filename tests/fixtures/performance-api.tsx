import { cleanup, computed, mount, perfStats, setFpsEnabled, signal, Text, View } from "nsh";
import { Button } from "nsh/base";

mount(() => {
  const revision = signal(0);
  setFpsEnabled(true);
  cleanup(() => setFpsEnabled(false));
  const stats = computed(() => JSON.stringify(perfStats()));
  return <View class="h-full w-full gap-2 p-4">
    <Text testID="perf-api-revision">revision {revision()}</Text>
    <Text testID="perf-api-stats">{stats()}</Text>
    <Button testID="perf-api-commit" onPress={() => revision.update((value) => value + 1)}>Commit</Button>
  </View>;
});
