import { signal } from "nsh";

const activeLightboxes = new Set<symbol>();
const open = signal(false);

export function setImageLightboxOpen(id: symbol, value: boolean) {
  if (value) activeLightboxes.add(id);
  else activeLightboxes.delete(id);
  open.set(activeLightboxes.size > 0);
}

export function imageLightboxOpen() {
  return open();
}
