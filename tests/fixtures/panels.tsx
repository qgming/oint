import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { AnimatedWorkbenchPanels, createDrawerAnimator } from "../../src/design/animated-panels";
import { appMotionPreference, motionReduced, setMotionPreference } from "../../src/design/motion";

function PanelsFixture() {
  const sidebarOpen = signal(true);
  const inspectorOpen = signal(true);
  const sidebarWidth = signal(240);
  const inspectorWidth = signal(360);
  const sidebarMax = signal(480);
  const inspectorMax = signal(760);
  const sidebarCommits = signal(0);
  const inspectorCommits = signal(0);
  const sidebarResets = signal(0);
  const inspectorResets = signal(0);
  const sidebarAnimator = createDrawerAnimator(sidebarOpen, "left", sidebarWidth);
  const inspectorAnimator = createDrawerAnimator(inspectorOpen, "right", inspectorWidth);
  return <View class="min-h-0 flex-1">
    <View class="flex-row">
      <Button testID="toggle-sidebar" onPress={() => { sidebarAnimator.prepare(!sidebarOpen()); sidebarOpen.set(!sidebarOpen()); }}>项目栏</Button>
      <Button testID="toggle-inspector" onPress={() => { inspectorAnimator.prepare(!inspectorOpen()); inspectorOpen.set(!inspectorOpen()); }}>右侧栏</Button>
      <Button testID="limit-panels" onPress={() => { sidebarMax.set(260); inspectorMax.set(380); }}>限制宽度</Button>
      <Button testID="set-motion-reduced" onPress={() => setMotionPreference(appMotionPreference() === "off" ? "on" : "off")}>Reduce motion: {appMotionPreference()}</Button>
      <Text testID="motion-reduced">{String(motionReduced())}</Text>
    </View>
    <Text>{`Widths ${sidebarWidth()} ${inspectorWidth()}`}</Text>
    <Text>{`Commits ${sidebarCommits()} ${inspectorCommits()}`}</Text>
    <Text>{`Resets ${sidebarResets()} ${inspectorResets()}`}</Text>
    <AnimatedWorkbenchPanels
      sidebarOpen={sidebarOpen()} sidebarSize={sidebarWidth()} sidebarMin={180} sidebarMax={sidebarMax()} sidebarAnimator={sidebarAnimator}
      onSidebarResize={(size, commit) => { sidebarWidth.set(size); if (commit) sidebarCommits.set(sidebarCommits() + 1); }}
      onSidebarReset={() => { sidebarWidth.set(240); sidebarResets.set(sidebarResets() + 1); }}
      sidebar={<View testID="sidebar-content" class="min-h-0 flex-1"><Text>项目内容</Text></View>}
      inspectorOpen={inspectorOpen()} inspectorSize={inspectorWidth()} inspectorMin={320} inspectorMax={inspectorMax()} inspectorAnimator={inspectorAnimator}
      onInspectorResize={(size, commit) => { inspectorWidth.set(size); if (commit) inspectorCommits.set(inspectorCommits() + 1); }}
      onInspectorReset={() => { inspectorWidth.set(360); inspectorResets.set(inspectorResets() + 1); }}
      inspector={<View testID="inspector-content" class="min-h-0 flex-1"><Text>右侧内容</Text></View>}
    >
      <View testID="main-content" class="min-h-0 flex-1"><Text>会话内容</Text></View>
    </AnimatedWorkbenchPanels>
  </View>;
}

mount(() => <PanelsFixture />);
