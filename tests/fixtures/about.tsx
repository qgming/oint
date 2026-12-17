import { mount, View } from "nsh";
import { SettingsDialog } from "../../src/settings/settings-dialog";
import { agentCatalog, backendVersion, refreshAgents, configureBackend, setDefaults, preferences, setPreference } from "../../src/workbench";

mount(() => {
  let reads = 0;
  return <View class="h-full w-full bg-background">
    <SettingsDialog open initialPage="about" onOpenChange={() => {}}
      actions={{
        agentCatalog, backendVersion, refreshAgents, configureBackend, setDefaults, preferences, setPreference,
        readApplicationLog: async () => ({
          path: "C:/fixture/logs/app.log",
          content: "2026-12-17 INFO fixture: 应用日志 " + ++reads,
          truncated: reads > 1,
        }),
      }} />
  </View>;
});
