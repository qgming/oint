// jsdom 缺少布局观察、媒体查询和滚动 API。
// 这里只补组件测试所需接口；真实布局由桌面 CDP 探针验证。

class ResizeObserverStub implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

// 两项都无条件覆盖：本文件只在 ui project（jsdom）里加载，而 jsdom 一定没有实现它们。
// 用 `in` 判断反而会被 TS 收窄成 never（DOM 类型里这两个名字是有声明的），得不偿失。
globalThis.ResizeObserver = ResizeObserverStub;

Element.prototype.scrollIntoView = () => {};
window.scrollTo = () => {};

window.matchMedia = (query: string): MediaQueryList => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
});
