export function inspectParentIsolation() {
  let parentAccess = "BLOCKED";
  try {
    void parent.document.querySelector(".system-shell");
    parentAccess = "EXPOSED";
  } catch (error) {
    parentAccess = error?.name || "BLOCKED";
  }
  return {
    parentAccess,
    ownDocument: !!document.querySelector(".lab")
  };
}
