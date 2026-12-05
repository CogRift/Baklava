const NO_PENDING = Symbol("no-pending-registration");

export function createRegistrationCoordinator() {
  const entries = new Map();

  const stateFor = id => {
    if (typeof id !== "string" || !id || id.length > 128) {
      throw new TypeError("Registration key must be a non-empty string");
    }
    let state = entries.get(id);
    if (!state) {
      state = { revision: 0, running: false, failedRevision: null, pending: NO_PENDING };
      entries.set(id, state);
    }
    return state;
  };

  return Object.freeze({
    begin(id) {
      const state = stateFor(id);
      if (state.running || state.failedRevision === state.revision) return null;
      state.running = true;
      return state.revision;
    },

    fail(id, revision) {
      const state = entries.get(id);
      if (!state || !state.running || state.revision !== revision) return false;
      state.failedRevision = revision;
      return true;
    },

    invalidate(id, pendingRecord = NO_PENDING) {
      const state = stateFor(id);
      state.revision += 1;
      if (pendingRecord !== NO_PENDING) state.pending = pendingRecord;
      return state.revision;
    },

    isCurrent(id, revision) {
      const state = entries.get(id);
      return Boolean(state?.running && state.revision === revision);
    },

    finish(id) {
      const state = entries.get(id);
      if (!state || !state.running) return Object.freeze({ hasPending: false, value: null });
      state.running = false;
      if (state.pending === NO_PENDING) {
        return Object.freeze({ hasPending: false, value: null });
      }
      const value = state.pending;
      state.pending = NO_PENDING;
      return Object.freeze({ hasPending: true, value });
    }
  });
}
