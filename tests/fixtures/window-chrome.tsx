import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Button } from "nsh/base";
import { WindowPage } from "../../src/design/modal-dialog";

function WindowChromeFixture() {
  const open = signal(true);
  return <Window id="main" title="Caption fixture host" kind="normal" defaultSize={{ width: 800, height: 600 }}>
    <View class="h-full w-full flex-1 gap-2 p-4">
    <Button testID="fixture-maximize" onPress={() => Window.get("chrome-fixture")?.setMode("maximized")}><Text>Maximize</Text></Button>
    <Button testID="fixture-restore" onPress={() => Window.get("chrome-fixture")?.setMode("normal")}><Text>Restore</Text></Button>
    <Button testID="fixture-minimize" onPress={() => Window.get("chrome-fixture")?.minimize()}><Text>Minimize</Text></Button>
    <Button testID="fixture-show" onPress={() => Window.get("chrome-fixture")?.show()}><Text>Show</Text></Button>
    <Button testID="fixture-close" onPress={() => Window.get("chrome-fixture")?.close()}><Text>Close</Text></Button>
    <Window id="chrome-fixture" title="Window controls" kind="normal" open={open()}
      defaultSize={{ width: 520, height: 360 }} titleBar={{ style: "hidden", height: 44, controls: "app" }}
      onClosePress={() => open.set(false)} onOpenChange={({ open: visible }) => { if (!visible) open.set(false); }}>
      <WindowPage title="Window controls" windowControls>
        <Text testID="fixture-window-content" class="p-4">Window content</Text>
      </WindowPage>
    </Window>
    </View>
  </Window>;
}

mount(() => <WindowChromeFixture />);
