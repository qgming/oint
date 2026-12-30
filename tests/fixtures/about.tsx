import { mount, View } from "nsh";
import { SettingsDialog } from "../../src/settings/settings-dialog";
import { agentCatalog, backendVersion, builtinToolDefinition, refreshAgents, configureBackend, setDefaults, preferences, setPreference, skills, readSkill, importSkill, createSkill, copySkill, updateSkill, deleteSkill, setSkillEnabled } from "../../src/workbench";

mount(() => <View class="h-full w-full bg-background">
  <SettingsDialog open initialPage="about" onOpenChange={() => {}}
    actions={{ agentCatalog, backendVersion, refreshAgents, configureBackend, setDefaults, preferences, setPreference, searchCredentialConfigured: async () => false, setSearchCredential: async () => true, removeSearchCredential: async () => true, builtinToolDefinition, listSkills: skills, readSkill, importSkill, createSkill, copySkill, updateSkill, deleteSkill, setSkillEnabled }} />
</View>);
