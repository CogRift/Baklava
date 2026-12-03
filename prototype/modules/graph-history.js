const clone = value => JSON.parse(JSON.stringify(value));
const serialize = value => JSON.stringify(value);

export class GraphHistory {
  #entries = [];
  #index = -1;
  #limit;
  #timer = null;
  #pending = null;

  constructor(initialGraph, { limit = 100 } = {}) {
    if (!initialGraph || typeof initialGraph !== "object") {
      throw new TypeError("GraphHistory requires an initial graph snapshot");
    }
    this.#limit = Math.max(2, Math.min(500, Number(limit) || 100));
    this.reset(initialGraph);
  }

  get canUndo() { return this.#index > 0; }
  get canRedo() { return this.#index >= 0 && this.#index < this.#entries.length - 1; }
  get size() { return this.#entries.length; }
  get position() { return this.#index; }

  reset(graph) {
    this.#cancelPending();
    this.#entries = [clone(graph)];
    this.#index = 0;
  }

  record(graph, { coalesce = false, delay = 260 } = {}) {
    if (!graph || typeof graph !== "object") return;
    if (coalesce) {
      this.#pending = clone(graph);
      if (this.#timer !== null) clearTimeout(this.#timer);
      this.#timer = setTimeout(() => this.flush(), Math.max(0, delay));
      return;
    }
    this.flush();
    this.#append(graph);
  }

  flush() {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    if (!this.#pending) return false;
    const pending = this.#pending;
    this.#pending = null;
    return this.#append(pending);
  }

  undo(currentGraph = null) {
    this.#cancelPending();
    if (currentGraph) this.#append(currentGraph);
    if (!this.canUndo) return null;
    this.#index -= 1;
    return clone(this.#entries[this.#index]);
  }

  redo() {
    this.#cancelPending();
    if (!this.canRedo) return null;
    this.#index += 1;
    return clone(this.#entries[this.#index]);
  }

  #append(graph) {
    const snapshot = clone(graph);
    const latest = this.#entries[this.#index];
    if (latest && serialize(latest) === serialize(snapshot)) return false;
    this.#entries = this.#entries.slice(0, this.#index + 1);
    this.#entries.push(snapshot);
    if (this.#entries.length > this.#limit) this.#entries.shift();
    this.#index = this.#entries.length - 1;
    return true;
  }

  #cancelPending() {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#pending = null;
  }

  dispose() {
    this.#cancelPending();
    this.#entries = [];
    this.#index = -1;
  }
}
