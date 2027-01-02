import { mount, signal, Text, View } from "nsh";
import { SkillDetailsPage } from "../../src/settings/skills-library";
import { applyLanguage } from "../../src/i18n";
import { copySkill, createSkill, deleteSkill, importSkill, preferences, readSkill, setSkillEnabled, skills, updateSkill } from "../../src/workbench";

const skillId = signal("skill-3");
const closed = signal(false);
const initialized = signal(false);
void preferences().then((saved) => {
  applyLanguage(saved.find((entry) => entry.key === "language")?.value ?? "zh-CN");
  skillId.set(saved.find((entry) => entry.key === "testSkillId")?.value ?? "skill-3");
  initialized.set(true);
});
const actions = { listSkills: skills, readSkill, importSkill, createSkill, copySkill, updateSkill, deleteSkill, setSkillEnabled };

mount(() => <View class="h-full w-full bg-background">
  {!initialized() ? <Text testID="skill-fixture-loading">Loading</Text>
    : closed() ? <Text testID="skill-fixture-closed">Closed</Text>
      : <SkillDetailsPage skillId={skillId()} actions={actions} onClose={() => closed.set(true)} />}
</View>);
