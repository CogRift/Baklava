/** Dependency-aware parallel boot scheduler with bounded self-recovery. */
export function checkBootDependencies(tasks) {
  if (!Array.isArray(tasks)) throw new TypeError("Boot tasks must be an array");
  const byId = new Map();
  for (const task of tasks) {
    if (!task || typeof task.id !== "string" || !task.id || byId.has(task.id) ||
        typeof task.run !== "function") {
      throw Object.assign(new Error("Invalid or duplicated boot task"), { code: "EINVAL" });
    }
    byId.set(task.id, task);
  }
  for (const task of tasks) {
    for (const dependency of task.dependsOn || []) {
      if (!byId.has(dependency)) {
        throw Object.assign(new Error("Missing boot dependency " + dependency + " required by " + task.id), {
          code: "ENOENT", taskId: task.id, dependency
        });
      }
    }
  }
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visiting.has(id)) throw Object.assign(new Error("Boot dependency cycle at " + id), { code: "ELOOP" });
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id).dependsOn || []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of byId.keys()) visit(id);
  return Object.freeze({ taskIds: Object.freeze([...byId.keys()]), count: byId.size });
}

/** Runs independent tasks concurrently; retries failed tasks once, then degrades. */
export async function runBootTasks(tasks, {
  retries = 1,
  onState = null,
  continueOnDependencyFailure = false
} = {}) {
  checkBootDependencies(tasks);
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 3) {
    throw new RangeError("Boot retries must be between 0 and 3");
  }
  const pending = new Map(tasks.map(task => [task.id, task]));
  const settled = new Map();
  const errors = [];
  const notify = detail => { try { onState?.(Object.freeze(detail)); } catch {} };

  while (pending.size) {
    const ready = [...pending.values()].filter(task =>
      (task.dependsOn || []).every(id => settled.has(id) &&
        (continueOnDependencyFailure || settled.get(id).ok))
    );
    if (!ready.length) {
      const blocked = [...pending.keys()];
      for (const id of blocked) {
        const task = pending.get(id);
        const failedDeps = (task.dependsOn || []).filter(dep => !settled.get(dep)?.ok);
        if (failedDeps.length || (task.dependsOn || []).some(id => !settled.has(id))) {
          const error = Object.assign(new Error("Boot task blocked by failed dependencies: " + failedDeps.join(", ")), { code: "EDEPENDENCY" });
          settled.set(id, { ok: false, error, attempts: 0, blocked: true });
          errors.push({ id, error, blocked: true });
          pending.delete(id);
        }
      }
      if (pending.size) continue;
      break;
    }

    const results = await Promise.all(ready.map(async task => {
      pending.delete(task.id);
      let error = null;
      for (let attempt = 0; attempt <= retries; attempt++) {
        notify({ id: task.id, state: attempt ? "retrying" : "starting", attempt: attempt + 1 });
        try {
          const value = await task.run({ attempt, dependencyResults: settled });
          notify({ id: task.id, state: "ready", attempt: attempt + 1 });
          return { id: task.id, ok: true, value, attempts: attempt + 1 };
        } catch (caught) {
          error = caught;
          notify({ id: task.id, state: attempt < retries ? "recovering" : "failed", attempt: attempt + 1, error: String(caught?.message || caught) });
          if (attempt < retries && typeof task.recover === "function") {
            notify({ id: task.id, state: "repairing", attempt: attempt + 1, error: String(caught?.message || caught) });
            try {
              await task.recover(Object.freeze({
                id: task.id,
                attempt: attempt + 1,
                nextAttempt: attempt + 2,
                error: caught,
                dependencyResults: settled
              }));
            } catch (repairError) {
              notify({ id: task.id, state: "repair-failed", attempt: attempt + 1,
                error: String(repairError?.message || repairError) });
            }
          }
        }
      }
      return { id: task.id, ok: false, error, attempts: retries + 1 };
    }));
    for (const result of results) {
      settled.set(result.id, result);
      if (!result.ok) errors.push(result);
    }
  }
  return Object.freeze({
    ok: errors.length === 0,
    results: Object.freeze([...settled.entries()].map(([id, result]) => Object.freeze({ id, ...result }))),
    errors: Object.freeze(errors)
  });
}
