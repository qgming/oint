import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { ComposerWorkspaceStatus } from "../../src/conversation/composer-workspace-status";

mount(() => {
  const speedSource = signal<"estimated" | "reported" | null>(null);
  const project = { id: "project-1", name: "project", path: "C:/fixture/project", icon: "folder" };
  return (
    <View class="flex-1 justify-end gap-2 bg-background p-3">
      <Button testID="show-composer-metrics" class="self-start" onPress={() => {
        speedSource.set("estimated");
        setTimeout(() => speedSource.set("reported"), 1_000);
      }}>
        <Text>{speedSource() ? "显示后端统计" : "显示指标"}</Text>
      </Button>
      <ComposerWorkspaceStatus
        sessionId="session-1"
        project={project}
        telemetry={speedSource() ? {
          tokensPerSecond: speedSource() === "estimated" ? 132 : 150,
          tokensPerSecondEstimated: speedSource() === "estimated",
          cacheRate: 11,
          contextUsed: 550,
          contextSize: 1000,
          contextEstimated: true,
          inputTokens: 100,
          outputTokens: 50,
          cachedReadTokens: 11,
          cachedWriteTokens: 0,
        } : null}
        onOpenFiles={() => {}}
        onOpenGit={() => {}}
      />
    </View>
  );
});
