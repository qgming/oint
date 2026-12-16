export const TITLE_HEIGHT = 44;
export const SIDEBAR = { min: 180, max: 480 };
export const INSPECTOR = { min: 320, max: 760 };
export const DESKTOP_WIDTH = 1100;

export function panelSizes(width: number, sidebarOpen: boolean, inspectorOpen: boolean, left?: number, right?: number) {
  const minMain = 360;
  const sidebarMax = Math.min(SIDEBAR.max, Math.max(SIDEBAR.min, width - (inspectorOpen ? INSPECTOR.min + minMain : 420)));
  const sidebar = Math.min(sidebarMax, Math.max(SIDEBAR.min, left ?? Math.min(240, width * 0.1875)));
  const available = width - (sidebarOpen ? sidebar : 0);
  const inspectorMax = Math.min(INSPECTOR.max, Math.max(INSPECTOR.min, available - minMain));
  const preferred = width >= DESKTOP_WIDTH ? Math.min(480, Math.max(360, width * 0.33)) : 440;
  const inspector = Math.min(inspectorMax, Math.max(INSPECTOR.min, right ?? preferred));
  return { sidebar, inspector, sidebarMax, inspectorMax };
}
