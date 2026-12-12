const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const SAFE_VARIABLE = /^[A-Za-z][A-Za-z0-9._-]{0,47}$/;
const MAX_TRACKS_PER_PROCESS = 128;
const MAX_VARIABLES = 24;
const MAX_ABSOLUTE_VALUE = 1_000_000;

const fail = (code, message) => Object.assign(new Error(message), { code });
const isRecord = value => Boolean(value && typeof value === "object" && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function normalizeVariables(value, label) {
  if (!isRecord(value) || Object.keys(value).length < 1 || Object.keys(value).length > MAX_VARIABLES) {
    throw fail("EINVAL", label + " must be a non-empty object with at most 24 numeric variables");
  }
  const result = {};
  for (const [key, number] of Object.entries(value)) {
    if (!SAFE_VARIABLE.test(key) || !Number.isFinite(number) || Math.abs(number) > MAX_ABSOLUTE_VALUE) {
      throw fail("EINVAL", label + " contains an invalid variable: " + key);
    }
    result[key] = number;
  }
  return result;
}

function normalizePhysics(value = {}) {
  if (!isRecord(value) || Object.keys(value).some(key =>
    !["stiffness", "damping", "mass", "settlePosition", "settleVelocity"].includes(key))) {
    throw fail("EINVAL", "Animation physics must be a bounded spring descriptor");
  }
  const physics = {
    stiffness: Number(value.stiffness ?? 240),
    damping: Number(value.damping ?? 28),
    mass: Number(value.mass ?? 1),
    settlePosition: Number(value.settlePosition ?? 0.08),
    settleVelocity: Number(value.settleVelocity ?? 0.08)
  };
  if (!Number.isFinite(physics.stiffness) || physics.stiffness < 1 || physics.stiffness > 10_000 ||
      !Number.isFinite(physics.damping) || physics.damping < 0 || physics.damping > 10_000 ||
      !Number.isFinite(physics.mass) || physics.mass < 0.05 || physics.mass > 100 ||
      !Number.isFinite(physics.settlePosition) || physics.settlePosition < 0.001 || physics.settlePosition > 10 ||
      !Number.isFinite(physics.settleVelocity) || physics.settleVelocity < 0.001 || physics.settleVelocity > 10) {
    throw fail("EINVAL", "Animation spring parameters are outside supported limits");
  }
  return Object.freeze(physics);
}

function copyVariables(value) { return Object.freeze({ ...value }); }
function sameOwner(a, b) {
  return a?.processId === b?.processId && a?.sessionEpoch === b?.sessionEpoch &&
    a?.appId === b?.appId && a?.uid === b?.uid &&
    a?.packageDistribution === b?.packageDistribution && a?.packageOwnerUid === b?.packageOwnerUid;
}
function snapshot(track, timestamp) {
  return Object.freeze({
    id: track.id,
    processId: track.owner.processId,
    targetId: track.targetId,
    kind: track.kind,
    values: copyVariables(track.values),
    velocity: copyVariables(track.velocity),
    target: copyVariables(track.target),
    persistent: track.persistent,
    active: track.active,
    finished: !track.active,
    timestamp
  });
}

/**
 * System-owned animation timeline. It calculates values only; renderers consume
 * immutable per-tick snapshots during the post-render compositor stage.
 */
export function createAnimationRuntime({
  clock = () => globalThis.performance?.now?.() ?? Date.now(),
  requestFrame = globalThis.requestAnimationFrame?.bind(globalThis),
  cancelFrame = globalThis.cancelAnimationFrame?.bind(globalThis),
  reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true
} = {}) {
  const tracks = new Map();
  const listeners = new Set();
  const processCounts = new Map();
  let sequence = 0;
  let frameSequence = 0;
  let frameHandle = null;
  let previousTick = null;
  let disposed = false;

  function assertSession(session) {
    if (!session?.processId || typeof session.appId !== "string") {
      throw fail("EACCES", "Animation requests require an authenticated process session");
    }
  }
  function keyFor(session, id) { return JSON.stringify([session.processId, id]); }
  function getTrack(session, id) {
    assertSession(session);
    if (typeof id !== "string" || !SAFE_ID.test(id)) throw fail("EINVAL", "Invalid animation handle");
    const track = tracks.get(keyFor(session, id));
    if (!track || !sameOwner(track.owner, session)) {
      throw fail("EACCES", "Animation handle does not belong to this process");
    }
    return track;
  }
  function schedule() {
    if (disposed || frameHandle !== null || typeof requestFrame !== "function" ||
        ![...tracks.values()].some(track => track.active)) return;
    frameHandle = requestFrame(timestamp => {
      frameHandle = null;
      tick(Number.isFinite(timestamp) ? timestamp : clock());
      schedule();
    });
  }
  function publish(timestamp, processIds = []) {
    frameSequence += 1;
    const byProcess = new Map();
    for (const track of tracks.values()) {
      const list = byProcess.get(track.owner.processId) || [];
      list.push(snapshot(track, timestamp));
      byProcess.set(track.owner.processId, list);
    }
    for (const entry of [...listeners]) {
      const selected = entry.processId ? byProcess.get(entry.processId) || [] : [...byProcess.values()].flat();
      try {
        entry.callback(Object.freeze({
          frameId: frameSequence, timestamp, processIds: Object.freeze([...processIds]),
          tracks: Object.freeze(selected)
        }));
      } catch (error) {
        console.error("Animation frame subscriber failed", error);
      }
    }
    return frameSequence;
  }

  function tick(timestamp = clock()) {
    if (!Number.isFinite(timestamp)) throw new TypeError("Animation tick timestamp must be finite");
    const elapsed = previousTick === null ? 1 / 60 : clamp((timestamp - previousTick) / 1000, 0, 1 / 30);
    previousTick = timestamp;
    let changed = false;
    const changedProcesses = new Set();
    for (const track of tracks.values()) {
      if (!track.active) continue;
      changedProcesses.add(track.owner.processId);
      if (track.physics) {
        const naturalFrequency = Math.sqrt(track.physics.stiffness / track.physics.mass);
        const steps = Math.max(1, Math.min(96, Math.ceil(elapsed * naturalFrequency / 0.2)));
        const dt = elapsed / steps;
        let settled = true;
        for (const key of Object.keys(track.target)) {
          let position = track.values[key] ?? track.target[key];
          let velocity = track.velocity[key] ?? 0;
          const destination = track.target[key];
          for (let step = 0; step < steps; step += 1) {
            const acceleration = ((destination - position) * track.physics.stiffness -
              velocity * track.physics.damping) / track.physics.mass;
            velocity += acceleration * dt;
            position += velocity * dt;
          }
          if (Math.abs(destination - position) <= track.physics.settlePosition &&
              Math.abs(velocity) <= track.physics.settleVelocity) {
            position = destination;
            velocity = 0;
          } else settled = false;
          track.values[key] = position;
          track.velocity[key] = velocity;
        }
        if (settled) track.active = false;
      } else {
        const progress = clamp((timestamp - track.startedAt) / track.duration, 0, 1);
        let eased = progress;
        if (track.easing === "ease-out") eased = 1 - (1 - progress) ** 3;
        else if (track.easing === "ease-in-out") {
          eased = progress < 0.5 ? 4 * progress ** 3 : 1 - ((-2 * progress + 2) ** 3) / 2;
        } else if (track.easing === "spring") {
          const omega = Math.sqrt(track.physics.stiffness / track.physics.mass);
          const zeta = track.physics.damping / (2 * Math.sqrt(track.physics.stiffness * track.physics.mass));
          const wd = omega * Math.sqrt(Math.max(0.0001, 1 - zeta * zeta));
          const seconds = progress * track.duration / 1000;
          const envelope = Math.exp(-zeta * omega * seconds);
          const raw = 1 - envelope * (Math.cos(wd * seconds) + (zeta * omega / wd) * Math.sin(wd * seconds));
          const endTime = track.duration / 1000;
          const endEnvelope = Math.exp(-zeta * omega * endTime);
          const finalValue = 1 - endEnvelope * (Math.cos(wd * endTime) +
            (zeta * omega / wd) * Math.sin(wd * endTime));
          eased = finalValue ? raw / finalValue : progress;
        }
        for (const key of Object.keys(track.target)) {
          const from = track.from[key] ?? track.values[key] ?? track.target[key];
          track.values[key] = from + (track.target[key] - from) * eased;
        }
        if (progress >= 1) {
          track.values = { ...track.target };
          track.active = false;
        }
      }
      changed = true;
    }
    if (changed) publish(timestamp, [...changedProcesses]);
    return Object.freeze({
      frameId: frameSequence, timestamp,
      active: [...tracks.values()].filter(track => track.active).length
    });
  }

  function create(session, descriptor = {}) {
    assertSession(session);
    if (!isRecord(descriptor)) throw fail("EINVAL", "Animation descriptor must be a plain object");
    const allowed = new Set(["id", "targetId", "from", "to", "values", "velocity",
      "physics", "duration", "easing", "persistent"]);
    if (Object.keys(descriptor).some(key => !allowed.has(key))) {
      throw fail("EINVAL", "Unknown animation descriptor field");
    }
    const count = processCounts.get(session.processId) || 0;
    if (count >= MAX_TRACKS_PER_PROCESS) throw fail("EDQUOT", "Process animation quota exceeded");
    const id = descriptor.id ?? "anim-" + (++sequence).toString(36);
    const registryKey = keyFor(session, id);
    if (typeof id !== "string" || !SAFE_ID.test(id) || tracks.has(registryKey)) {
      throw fail("EEXIST", "Animation ID is invalid or already registered");
    }
    const from = descriptor.from !== undefined ? normalizeVariables(descriptor.from, "Animation from") :
      descriptor.values !== undefined ? normalizeVariables(descriptor.values, "Animation values") : null;
    const target = normalizeVariables(descriptor.to ?? descriptor.values ?? descriptor.from, "Animation to");
    const initial = from || { ...target };
    const physics = descriptor.physics === undefined ? null : normalizePhysics(descriptor.physics);
    const duration = Number(descriptor.duration ?? 320);
    const easing = descriptor.easing ?? (physics ? "linear" : "ease-out");
    if (!Number.isFinite(duration) || duration < 1 || duration > 60_000 ||
        !["linear", "ease-out", "ease-in-out", "spring"].includes(easing)) {
      throw fail("EINVAL", "Animation duration or easing is unsupported");
    }
    if (easing === "spring" && !physics) throw fail("EINVAL", "Spring easing requires physics parameters");
    const velocity = descriptor.velocity === undefined
      ? Object.fromEntries(Object.keys(target).map(key => [key, 0]))
      : normalizeVariables(descriptor.velocity, "Animation velocity");
    if (Object.keys(velocity).some(key => !Object.hasOwn(target, key))) {
      throw fail("EINVAL", "Animation velocity keys must match target variables");
    }
    const track = {
      id,
      targetId: typeof descriptor.targetId === "string" && SAFE_ID.test(descriptor.targetId)
        ? descriptor.targetId : null,
      owner: Object.freeze({
        processId: session.processId, sessionEpoch: session.sessionEpoch, appId: session.appId,
        uid: session.uid, packageDistribution: session.packageDistribution,
        packageOwnerUid: session.packageOwnerUid
      }),
      kind: physics ? "physics" : "tween",
      physics,
      from: { ...initial },
      values: { ...initial },
      target: { ...target },
      velocity: { ...velocity },
      duration, easing,
      persistent: descriptor.persistent === true || Boolean(physics),
      startedAt: clock(),
      active: false
    };
    track.active = Object.keys(target).some(key =>
      Math.abs((track.values[key] ?? target[key]) - target[key]) > 0.0001);
    if (reducedMotion()) {
      track.values = { ...target };
      track.velocity = Object.fromEntries(Object.keys(target).map(key => [key, 0]));
      track.active = false;
    }
    tracks.set(registryKey, track);
    processCounts.set(session.processId, count + 1);
    if (track.active) schedule();
    return snapshot(track, clock());
  }

  function update(session, id, patch = {}) {
    const track = getTrack(session, id);
    if (!isRecord(patch) || Object.keys(patch).some(key =>
      !["to", "velocity", "physics", "duration", "easing"].includes(key))) {
      throw fail("EINVAL", "Animation update contains unsupported fields");
    }
    if (patch.to !== undefined) {
      const next = normalizeVariables(patch.to, "Animation target");
      if (Object.keys(next).some(key => !Object.hasOwn(track.values, key))) {
        throw fail("EINVAL", "Animation target variables cannot change after creation");
      }
      track.from = { ...track.values };
      track.target = { ...next };
    }
    if (patch.velocity !== undefined) track.velocity = normalizeVariables(patch.velocity, "Animation velocity");
    if (patch.physics !== undefined) {
      track.physics = patch.physics === null ? null : normalizePhysics(patch.physics);
      track.kind = track.physics ? "physics" : "tween";
    }
    if (patch.duration !== undefined) {
      const duration = Number(patch.duration);
      if (!Number.isFinite(duration) || duration < 1 || duration > 60_000) {
        throw fail("EINVAL", "Animation duration is invalid");
      }
      track.duration = duration;
    }
    if (patch.easing !== undefined) {
      if (!["linear", "ease-out", "ease-in-out", "spring"].includes(patch.easing) ||
          (patch.easing === "spring" && !track.physics)) {
        throw fail("EINVAL", "Animation easing is unsupported");
      }
      track.easing = patch.easing;
    }
    track.startedAt = clock();
    track.active = true;
    if (reducedMotion()) {
      track.values = { ...track.target };
      track.velocity = Object.fromEntries(Object.keys(track.target).map(key => [key, 0]));
      track.active = false;
    }
    if (track.active) schedule();
    return snapshot(track, clock());
  }

  function remove(session, id) {
    const track = getTrack(session, id);
    tracks.delete(keyFor(session, id));
    const next = Math.max(0, (processCounts.get(session.processId) || 1) - 1);
    if (next) processCounts.set(session.processId, next);
    else processCounts.delete(session.processId);
    return true;
  }
  function read(session, id) { return snapshot(getTrack(session, id), clock()); }
  function readAll(session) {
    assertSession(session);
    return Object.freeze([...tracks.values()]
      .filter(track => sameOwner(track.owner, session))
      .map(track => snapshot(track, clock())));
  }
  function subscribe(session, callback) {
    assertSession(session);
    if (typeof callback !== "function") throw new TypeError("Animation subscriber must be a function");
    const entry = { processId: session.processId, owner: session, callback };
    listeners.add(entry);
    let active = true;
    return () => { if (!active) return false; active = false; return listeners.delete(entry); };
  }
  function subscribeAll(callback) {
    if (typeof callback !== "function") throw new TypeError("Animation subscriber must be a function");
    const entry = { processId: null, callback };
    listeners.add(entry);
    let active = true;
    return () => { if (!active) return false; active = false; return listeners.delete(entry); };
  }
  function compose(session) {
    assertSession(session);
    const values = readAll(session);
    const animationLayers = values.map(item => Object.freeze({
      id: item.id, targetId: item.targetId, kind: item.kind,
      physics: tracks.get(keyFor(session, item.id))?.physics || null,
      persistent: item.persistent
    }));
    return Object.freeze({
      animationLayers: Object.freeze(animationLayers),
      animationValues: Object.freeze(Object.fromEntries(values.map(item => [item.id, item.values]))),
      animationFrameId: frameSequence
    });
  }
  function disposeProcess(session) {
    if (!session?.processId) return 0;
    let removed = 0;
    for (const [id, track] of tracks) {
      if (sameOwner(track.owner, session)) { tracks.delete(id); removed++; }
    }
    processCounts.delete(session.processId);
    for (const listener of [...listeners]) {
      if (listener.processId === session.processId) listeners.delete(listener);
    }
    return removed;
  }
  function dispose() {
    disposed = true;
    if (frameHandle !== null && typeof cancelFrame === "function") cancelFrame(frameHandle);
    frameHandle = null;
    tracks.clear(); listeners.clear(); processCounts.clear();
  }

  return Object.freeze({
    create, update, remove, read, readAll, subscribe, subscribeAll,
    compose, tick, disposeProcess, dispose,
    status: () => Object.freeze({
      tracks: tracks.size,
      active: [...tracks.values()].filter(track => track.active).length,
      subscribers: listeners.size,
      frameId: frameSequence
    })
  });
}
