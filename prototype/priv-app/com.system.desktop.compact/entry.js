import { mountDesktopProvider } from "../../modules/desktop-provider-ui.js";
export function mountDesktopCompact(root, { desktop }) {
  return mountDesktopProvider(root, desktop, { variant: "compact" });
}
