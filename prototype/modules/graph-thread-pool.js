export class GraphThreadPool {
  #limit;
  #active = 0;
  #queue = [];

  constructor({ maxConcurrency = 4 } = {}) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 4) {
      throw new RangeError("Graph Thread Pool concurrency must be within 1..4");
    }
    this.#limit = maxConcurrency;
  }

  get status() {
    return Object.freeze({ active: this.#active, queued: this.#queue.length, maxConcurrency: this.#limit });
  }

  run(task) {
    if (typeof task !== "function") return Promise.reject(new TypeError("Thread Pool task must be a function"));
    return new Promise((resolve, reject) => {
      this.#queue.push({ task, resolve, reject });
      this.#drain();
    });
  }

  map(items, task) {
    if (!Array.isArray(items) || typeof task !== "function") {
      return Promise.reject(new TypeError("Thread Pool map requires an array and task"));
    }
    return Promise.all(items.map((item, index) => this.run(() => task(item, index))));
  }

  #drain() {
    while (this.#active < this.#limit && this.#queue.length) {
      const entry = this.#queue.shift();
      this.#active++;
      Promise.resolve().then(entry.task).then(entry.resolve, entry.reject).finally(() => {
        this.#active--;
        this.#drain();
      });
    }
  }
}
