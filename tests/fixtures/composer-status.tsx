import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { ComposerWorkspaceStatus } from "../../src/conversation/composer-workspace-status";

mount(() => {
  const showMetrics = signal(false);
  const project = { id: "project-1", name: "project", path: "C:/fixture/project", icon: "folder" };
  return (
    <View class="flex-1 justify-end gap-2 bg-background p-3">
      <Button testID="show-composer-metrics" class="self-start" onPress={() => showMetrics.set(true)}>
        <Text>显示指标</Text>
      </Button>
      <ComposerWorkspaceStatus
        sessionId="session-1"
        project={project}
        telemetry={showMetrics() ? { tokensPerSecond: 150, cacheRate: 11, contextUsed: 550, contextSize: 1000, contextEstimated: true, inputTokens: 100, outputTokens: 50, cachedReadTokens: 11, cachedWriteTokens: 0 } : null}
        onOpenFiles={() => {}}
        onOpenGit={() => {}}
      />
    </View>
  );
});
