import { mountDesktopProvider } from "../../modules/desktop-provider-ui.js";
export function mountDesktopGrid(root, { desktop }) {
  return mountDesktopProvider(root, desktop, { variant: "grid" });
}
