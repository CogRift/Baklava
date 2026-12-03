/** @experimental */
/** Bare design handler: preserves semantic component nodes without applying MD3 styling. */
export function createBareHandler() {
  return {
    id: "com.system.bare",
    role: "mutator",
    branch: "theme",
    stateless: true,
    // Return the semantic tree unchanged for raw/debug rendering.
    async process(tree) {
      return { plugin: "com.system.bare", raw: true, tree, theme: {} };
    }
  };
}
