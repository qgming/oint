import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { AppErrorBoundary } from "../../src/design/app-error-boundary";

function BreakableContent(props: { broken: () => boolean }) {
  const content = () => {
    if (props.broken()) throw new Error("test rendering error");
    return "工作区已恢复";
  };
  return <Text testID="error-boundary-child">{content()}</Text>;
}

export function ErrorBoundaryFixture() {
  const broken = signal(false);
  return <View class="min-h-0 flex-1">
    <Button testID="error-boundary-trigger" onPress={() => broken.set(true)}>触发渲染错误</Button>
    <Button testID="error-boundary-recover" onPress={() => broken.set(false)}>恢复内容</Button>
    <AppErrorBoundary><BreakableContent broken={broken} /></AppErrorBoundary>
  </View>;
}

mount(() => <ErrorBoundaryFixture />);
