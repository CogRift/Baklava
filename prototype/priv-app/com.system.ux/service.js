import { normalizeUxLayout, normalizeUxScreenSequence, uxLayoutTemplates } from "../../modules/ux-layouts.js";

const fail = (code, message) => Object.assign(new Error(message), { code });
const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;
const DOCUMENT_CHUNK_BYTES = 12 * 1024;
const DOCUMENT_TTL_MS = 30 * 60 * 1000;
const MAX_DOCUMENTS = 8;
const MAX_PENDING_DOCUMENT_OPENS = 8;
const MAX_DOCUMENT_MEMORY = 64 * 1024 * 1024;
const bytesOf = value => value instanceof Uint8Array ? value :
  value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value || 0);
const validId = value => typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value);
const sameOwner = (a, b) => a?.processId === b?.processId &&
  a?.sessionEpoch === b?.sessionEpoch && a?.userUid === b?.userUid &&
  a?.appId === b?.appId && a?.packageDistribution === b?.packageDistribution &&
  a?.packageOwnerUid === b?.packageOwnerUid;

async function sha256(bytes) {
  if (!globalThis.crypto?.subtle) throw fail("ENOSYS", "Secure document integrity checks are unavailable");
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
}

export async function startUxService({ core, session }) {
  if (!session || session.appId !== "com.system.ux" || session.uid !== "system") {
    throw new TypeError("UX Service requires its trusted system process session");
  }
  if (typeof core?.kernel?.router?.process !== "function" ||
      typeof core.installer?.listPackages !== "function" ||
      typeof core.policy?.check !== "function") {
    throw new TypeError("UX Service requires Kernel Router, installed-package and permission services");
  }
  const templates = uxLayoutTemplates();
  const documents = new Map();
  const pendingDocumentOwners = new Map();
  let documentMemory = 0;
  let reservedDocumentMemory = 0;
  let pendingDocumentOpens = 0;
  const ownerReservationKey = owner => JSON.stringify([
    owner?.processId, owner?.sessionEpoch, owner?.userUid || owner?.uid,
    owner?.appId, owner?.packageDistribution, owner?.packageOwnerUid
  ]);

  const sweepDocuments = () => {
    const now = Date.now();
    for (const [id, record] of documents) {
      if (record.expiresAt > now) continue;
      documentMemory -= record.original.byteLength + (record.working?.byteLength || 0) + (record.writeBuffer?.byteLength || 0);
      documents.delete(id);
    }
  };
  const touchDocument = record => { record.expiresAt = Date.now() + DOCUMENT_TTL_MS; };
  const documentSweepTimer = setInterval(sweepDocuments, 30000);
  documentSweepTimer.unref?.();
  const filesystem = (owner, action, args) =>
    core.kernel.router.process(owner, "system.filesystem", { action, args });

  async function readSource(owner, path, expectedSize = null) {
    const transfer = await filesystem(owner, "beginRead", [path]);
    if (!transfer || typeof transfer.handle !== "string" ||
        !Number.isSafeInteger(transfer.size) || transfer.size < 0 || transfer.size > MAX_DOCUMENT_BYTES ||
        !Number.isInteger(transfer.chunkBytes) || transfer.chunkBytes < 1 || transfer.chunkBytes > DOCUMENT_CHUNK_BYTES) {
      if (typeof transfer?.handle === "string") await filesystem(owner, "closeRead", [transfer.handle]).catch(() => {});
      throw fail(transfer?.size > MAX_DOCUMENT_BYTES ? "EFBIG" : "EIO", "Document source is invalid or exceeds 16 MiB");
    }
    if (expectedSize !== null && transfer.size !== expectedSize) {
      await filesystem(owner, "closeRead", [transfer.handle]).catch(() => {});
      throw fail("ESTALE", "Document source size changed before its snapshot was read");
    }
    const output = new Uint8Array(transfer.size);
    let offset = 0;
    try {
      while (offset < transfer.size) {
        const part = await filesystem(owner, "readChunk", [transfer.handle, offset, transfer.chunkBytes]);
        const data = bytesOf(part?.data);
        if (part?.offset !== offset || data.byteLength < 1 || part.nextOffset !== offset + data.byteLength ||
            part.nextOffset > transfer.size || part.eof !== (part.nextOffset === transfer.size)) {
          throw fail("EIO", "Document source returned an invalid chunk");
        }
        output.set(data, offset);
        offset = part.nextOffset;
      }
      if (transfer.size === 0) await filesystem(owner, "closeRead", [transfer.handle]);
      return output;
    } catch (error) {
      await filesystem(owner, "closeRead", [transfer.handle]).catch(() => {});
      throw error;
    }
  }

  function sourceWritable(owner, path) {
    const userUid = owner.userUid || owner.uid;
    const home = path.match(/^\/users\/([^/]+)\/home\//);
    if (home) {
      return home[1] === userUid && core.policy.check(owner, "files.home.write", {
        path: "home", mode: "write"
      }) === true;
    }
    const app = path.match(/^\/users\/([^/]+)\/scoped\/(system|user)\/([^/]+)\/([^/]+)\//);
    if (app) {
      if (app[1] !== userUid) return false;
      const [, pathUid, distribution, ownerUid, appId] = app;
      if (appId === owner.appId && distribution === owner.packageDistribution &&
          ownerUid === owner.packageOwnerUid) return true;
      return core.policy.check(owner, "files.app.write", {
        targetAppId: appId, targetDistribution: distribution,
        targetOwnerUid: ownerUid, mode: "write"
      }) === true;
    }
    return core.policy.check(owner, "files.system.write") === true;
  }

  async function writeSource(owner, path, bytes, expectedHash, expectedVersionId) {
    const transfer = await filesystem(owner, "beginWrite", [path, bytes.byteLength, expectedHash, expectedVersionId]);
    if (!transfer || typeof transfer.handle !== "string" || transfer.size !== bytes.byteLength ||
        !Number.isInteger(transfer.chunkBytes) || transfer.chunkBytes < 1 || transfer.chunkBytes > DOCUMENT_CHUNK_BYTES) {
      if (typeof transfer?.handle === "string") await filesystem(owner, "abortWrite", [transfer.handle]).catch(() => {});
      throw fail("EIO", "Document destination returned an invalid write transfer");
    }
    let offset = 0;
    try {
      while (offset < bytes.byteLength) {
        const end = Math.min(bytes.byteLength, offset + transfer.chunkBytes);
        const result = await filesystem(owner, "writeChunk", [transfer.handle, offset, bytes.slice(offset, end)]);
        if (result?.nextOffset !== end) throw fail("EIO", "Document write chunk acknowledgement mismatch");
        offset = end;
      }
      return await filesystem(owner, "commitWrite", [transfer.handle]);
    } catch (error) {
      await filesystem(owner, "abortWrite", [transfer.handle]).catch(() => {});
      throw error;
    }
  }

  function assertTarget(record, caller) {
    const args = caller?.args;
    const intentData = args?.intent?.data;
    const origin = args?.origin;
    if (!caller?.processId || caller.sandboxMode === "quarantine" ||
        caller.appId !== record.target.appId ||
        (caller.userUid || caller.uid) !== record.owner.userUid ||
        caller.packageDistribution !== record.target.distribution ||
        caller.packageOwnerUid !== record.target.ownerUid ||
        args?.embedded !== true || args?.activityId !== record.target.activityId ||
        intentData?.documentId !== record.id ||
        origin?.processId !== record.owner.processId ||
        origin?.appId !== record.owner.appId || origin?.uid !== record.owner.uid ||
        record.target.processId && record.target.processId !== caller.processId) {
      throw fail("EACCES", "Document handle is not assigned to this embedded Activity process");
    }
    record.target.processId ||= caller.processId;
    touchDocument(record);
  }
  function assertParticipant(record, caller) {
    if (sameOwner(record.owner, caller)) { touchDocument(record); return "owner"; }
    assertTarget(record, caller);
    return "target";
  }
  function getDocument(id) {
    sweepDocuments();
    const record = documents.get(id);
    if (!record) throw fail("ESTALE", "Document working copy has expired or was closed");
    return record;
  }
  function releaseDocument(id) {
    const record = documents.get(id);
    if (!record) return false;
    documents.delete(id);
    documentMemory -= record.original.byteLength + (record.working?.byteLength || 0) + (record.writeBuffer?.byteLength || 0);
    return true;
  }

  await core.kernel.router.attach(session, "system.ux", {
    stateless: true,
    async process(request, context = {}) {
      const caller = context.session;
      if (!caller?.processId || caller.sandboxMode === "quarantine") {
        throw fail("EACCES", "UX Service requires an active, non-quarantined application process");
      }
      switch (request?.action) {
        case "templates": return templates;
        case "resolve-layout": return normalizeUxLayout(request.layout);
        case "resolve-screen-sequence": {
          const sequence = normalizeUxScreenSequence(request.sequence);
          const motion = await core.kernel.router.process(session, "system.ui-design", {
            action: "motion-profile", component: "screen"
          });
          return Object.freeze({ ...sequence, motion });
        }
        case "resolve-background-screen": {
          const intent = request.intent;
          if (!intent || typeof intent !== "object" || Array.isArray(intent) ||
              !validId(intent.appId) || !validId(intent.activityId)) {
            throw fail("EINVAL", "Background screen requires an exact appId and activityId");
          }
          const userUid = caller.userUid || caller.uid;
          if (intent.appId !== caller.appId) {
            throw fail("EACCES", "Background screens must belong to the calling application package");
          }
          const pkg = core.installer.listPackages(userUid).find(item =>
            item.id === caller.appId && item.distribution === caller.packageDistribution &&
            item.ownerUid === caller.packageOwnerUid);
          const activity = pkg?.activities?.find(item => item.id === intent.activityId);
          if (!activity || activity.screen !== true || activity.background !== true ||
              activity.exported === true || activity.embeddable !== true ||
              !(activity.embeddableTo?.includes("*") || activity.embeddableTo?.includes(caller.appId))) {
            throw fail("EACCES", "Activity is not declared as an embeddable background screen for this app");
          }
          return { appId: intent.appId, activityId: intent.activityId, data: intent.data ?? null };
        }
        case "resolve-fab": {
          const config = request.config;
          if (!config || typeof config !== "object" || Array.isArray(config) ||
              Object.keys(config).some(key => !["label", "icon", "size", "right", "bottom", "ariaLabel"].includes(key))) {
            throw fail("EINVAL", "FAB configuration contains unsupported fields");
          }
          const label = String(config.label ?? "").trim();
          const icon = String(config.icon ?? "").trim();
          const size = Number(config.size ?? 56);
          const right = Number(config.right ?? 24);
          const bottom = Number(config.bottom ?? 24);
          const ariaLabel = String(config.ariaLabel ?? label).trim();
          if (!label || label.length > 48 || icon.length > 8 || !ariaLabel || ariaLabel.length > 80 ||
              !Number.isFinite(size) || size < 48 || size > 88 ||
              !Number.isFinite(right) || right < 0 || right > 512 ||
              !Number.isFinite(bottom) || bottom < 0 || bottom > 512) {
            throw fail("EINVAL", "FAB dimensions or labels are outside supported limits");
          }
          const motion = await core.kernel.router.process(session, "system.ui-design", {
            action: "motion-profile", component: "fab"
          });
          return { label, icon, ariaLabel, size, right, bottom, motion };
        }
        case "document-open": {
          const path = request.path;
          const target = request.target;
          if (typeof path !== "string" || !path || path.length > 512 ||
              !target || !validId(target.appId) || !validId(target.activityId) ||
              !["system", "user"].includes(target.distribution) ||
              typeof target.ownerUid !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(target.ownerUid)) {
            throw fail("EINVAL", "Document open requires a source path and exact target application identity");
          }
          const userUid = caller.userUid || caller.uid;
          const installedTarget = core.installer.listPackages(userUid).find(item =>
            item.id === target.appId && item.distribution === target.distribution && item.ownerUid === target.ownerUid);
          const targetActivity = installedTarget?.activities?.find(item => item.id === target.activityId);
          const samePackage = caller.appId === target.appId &&
            caller.packageDistribution === target.distribution && caller.packageOwnerUid === target.ownerUid;
          if (!installedTarget || !targetActivity?.screen || !targetActivity.embeddable ||
              !(targetActivity.embeddableTo?.includes("*") || targetActivity.embeddableTo?.includes(caller.appId))) {
            throw fail("EACCES", "Document target is not an installed Activity that has opted into this embedding relationship");
          }
          if (!samePackage) {
            const scope = { targetAppId: target.appId, targetDistribution: target.distribution,
              targetOwnerUid: target.ownerUid, activityId: target.activityId };
            if (targetActivity.exported !== true || !core.policy.check(caller, "application.screen.embed", scope)) {
              throw fail("EACCES", "Cross-app document embedding requires publisher opt-in and exact user consent");
            }
          }
          sweepDocuments();
          const ownerKey = ownerReservationKey(caller);
          const ownerPending = pendingDocumentOwners.get(ownerKey) || 0;
          const ownerOpen = [...documents.values()].filter(item => sameOwner(item.owner, caller)).length;
          if (ownerOpen + ownerPending >= MAX_DOCUMENTS) {
            throw fail("EMFILE", "Too many open document working copies");
          }
          if (pendingDocumentOpens >= MAX_PENDING_DOCUMENT_OPENS) {
            throw fail("EBUSY", "Too many document snapshots are opening concurrently");
          }
          // Reserve an owner slot before the first await so parallel opens cannot
          // bypass per-owner limits while their VFS reads are in flight.
          pendingDocumentOwners.set(ownerKey, ownerPending + 1);
          pendingDocumentOpens++;
          let reservedBytes = 0;
          try {
            // Resolve the source through the Kernel before creating the lease.
            // Persist only the resolved target, so retargeting a symlink after open
            // cannot redirect the eventual commit to a different file.
            const sourceStat = await filesystem(caller, "stat", [path]);
            if (sourceStat?.type !== "file" || typeof sourceStat.path !== "string" ||
                !sourceStat.path || sourceStat.path.length > 512 ||
                !Number.isSafeInteger(sourceStat.size) || sourceStat.size < 0 || sourceStat.size > MAX_DOCUMENT_BYTES) {
              throw fail(sourceStat?.type === "directory" ? "EISDIR" :
                sourceStat?.size > MAX_DOCUMENT_BYTES ? "EFBIG" : "EINVAL", "Document source must resolve to a regular file within 16 MiB");
            }
            const sourcePath = sourceStat.path;
            if (typeof sourceStat.versionId !== "string" || !/^v1:[a-f0-9]{64}$/i.test(sourceStat.versionId)) {
              throw fail("EIO", "Kernel did not provide an opaque source-object version");
            }
            // Reserve the exact source size before the streaming read. The cap
            // includes documents already open and all snapshots in flight.
            if (documentMemory + reservedDocumentMemory + sourceStat.size > MAX_DOCUMENT_MEMORY) {
              throw fail("ENOSPC", "UX document working-copy memory limit reached");
            }
            reservedDocumentMemory += sourceStat.size;
            reservedBytes = sourceStat.size;
            const original = await readSource(caller, sourcePath, sourceStat.size);
            const afterReadStat = await filesystem(caller, "stat", [sourcePath]);
            if (afterReadStat?.type !== "file" || afterReadStat.versionId !== sourceStat.versionId ||
                afterReadStat.size !== sourceStat.size || original.byteLength !== sourceStat.size) {
              throw fail("ESTALE", "Document source changed while its working copy was opening");
            }
            const baselineHash = await sha256(original);
            if (typeof globalThis.crypto?.randomUUID !== "function") throw fail("ENOSYS", "Secure document handles are unavailable");
            const id = "doc-" + globalThis.crypto.randomUUID().replace(/-/g, "");
            const record = {
              id, owner: caller, path: sourcePath, target: {
                appId: target.appId, activityId: target.activityId,
                distribution: target.distribution, ownerUid: target.ownerUid
              },
              original, baselineHash, sourceVersionId: sourceStat.versionId,
              writable: sourceWritable(caller, sourcePath), working: null,
              writeBuffer: null, writeOffset: 0, revision: 0, updatedAt: Date.now(),
              expiresAt: Date.now() + DOCUMENT_TTL_MS
            };
            documents.set(id, record);
            documentMemory += original.byteLength;
            reservedDocumentMemory -= reservedBytes;
            reservedBytes = 0;
            return { documentId: id, size: original.byteLength, chunkBytes: DOCUMENT_CHUNK_BYTES,
              readOnly: !record.writable };
          } finally {
            if (reservedBytes) reservedDocumentMemory = Math.max(0, reservedDocumentMemory - reservedBytes);
            pendingDocumentOpens = Math.max(0, pendingDocumentOpens - 1);
            const nextPending = (pendingDocumentOwners.get(ownerKey) || 1) - 1;
            if (nextPending > 0) pendingDocumentOwners.set(ownerKey, nextPending);
            else pendingDocumentOwners.delete(ownerKey);
          }
        }
        case "document-read": {
          const record = getDocument(request.documentId);
          assertParticipant(record, caller);
          const content = record.working || record.original;
          const { offset, length = DOCUMENT_CHUNK_BYTES } = request;
          if (!Number.isSafeInteger(offset) || offset < 0 || offset > content.byteLength ||
              !Number.isInteger(length) || length < 1 || length > DOCUMENT_CHUNK_BYTES) {
            throw fail("EINVAL", "Invalid document read range");
          }
          const end = Math.min(content.byteLength, offset + length);
          return { documentId: record.id, size: content.byteLength, revision: record.revision,
            dirty: Boolean(record.working), offset, nextOffset: end, eof: end === content.byteLength,
            data: content.slice(offset, end) };
        }
        case "document-status": {
          const record = getDocument(request.documentId);
          assertParticipant(record, caller);
          return { documentId: record.id, revision: record.revision,
            size: (record.working || record.original).byteLength,
            dirty: Boolean(record.working), updatedAt: record.updatedAt,
            expiresAt: record.expiresAt };
        }
        case "document-begin-write": {
          const record = getDocument(request.documentId);
          assertTarget(record, caller);
          if (!record.writable) throw fail("EACCES", "Document Broker opened this source read-only");
          if (!Number.isSafeInteger(request.size) || request.size < 0 || request.size > MAX_DOCUMENT_BYTES) {
            throw fail(request.size > MAX_DOCUMENT_BYTES ? "EFBIG" : "EINVAL", "Invalid document write size");
          }
          const released = record.writeBuffer?.byteLength || 0;
          if (documentMemory - released + request.size > MAX_DOCUMENT_MEMORY) {
            throw fail("ENOSPC", "UX document working-copy memory limit reached");
          }
          documentMemory -= released;
          record.writeBuffer = request.size ? new Uint8Array(request.size) : null;
          record.writeOffset = 0;
          if (request.size === 0) {
            documentMemory -= record.working?.byteLength || 0;
            record.working = new Uint8Array(0);
            record.revision++;
            record.updatedAt = Date.now();
          } else {
            documentMemory += request.size;
          }
          touchDocument(record);
          return { size: request.size, chunkBytes: DOCUMENT_CHUNK_BYTES };
        }
        case "document-write": {
          const record = getDocument(request.documentId);
          assertTarget(record, caller);
          if (!record.writable) throw fail("EACCES", "Document Broker opened this source read-only");
          const data = bytesOf(request.data);
          if (!record.writeBuffer || !Number.isSafeInteger(request.offset) || request.offset !== record.writeOffset ||
              data.byteLength < 1 || data.byteLength > DOCUMENT_CHUNK_BYTES ||
              request.offset + data.byteLength > record.writeBuffer.byteLength) {
            throw fail("EINVAL", "Invalid or out-of-order document write chunk");
          }
          record.writeBuffer.set(data, request.offset);
          record.writeOffset += data.byteLength;
          const complete = record.writeOffset === record.writeBuffer.byteLength;
          if (complete) {
            documentMemory -= record.working?.byteLength || 0;
            record.working = record.writeBuffer;
            record.writeBuffer = null;
            record.revision++;
            record.updatedAt = Date.now();
          }
          touchDocument(record);
          return { nextOffset: record.writeOffset, complete, revision: record.revision };
        }
        case "document-abort-write": {
          const record = getDocument(request.documentId);
          assertTarget(record, caller);
          documentMemory -= record.writeBuffer?.byteLength || 0;
          record.writeBuffer = null;
          record.writeOffset = 0;
          touchDocument(record);
          return { aborted: true };
        }
        case "document-reset": {
          const record = getDocument(request.documentId);
          assertTarget(record, caller);
          if (!record.writable) throw fail("EACCES", "Document Broker opened this source read-only");
          documentMemory -= (record.working?.byteLength || 0) + (record.writeBuffer?.byteLength || 0);
          record.working = null;
          record.writeBuffer = null;
          record.writeOffset = 0;
          record.revision++;
          record.updatedAt = Date.now();
          touchDocument(record);
          return { reset: true, revision: record.revision };
        }
        case "document-commit": {
          const record = getDocument(request.documentId);
          assertTarget(record, caller);
          if (!record.writable) throw fail("EACCES", "Document Broker opened this source read-only");
          if (record.writeBuffer) throw fail("ENODATA", "Document write is incomplete; the source file was not changed");
          if (!record.working) return { saved: true, unchanged: true, size: record.original.byteLength };
          const committed = record.working;
          await writeSource(record.owner, record.path, committed,
            record.baselineHash, record.sourceVersionId);
          documentMemory -= record.original.byteLength;
          const committedStat = await filesystem(record.owner, "stat", [record.path]);
          if (committedStat?.type !== "file" || typeof committedStat.versionId !== "string" ||
              !/^v1:[a-f0-9]{64}$/i.test(committedStat.versionId)) {
            throw fail("EIO", "Kernel did not return the committed document object version");
          }
          record.original = committed;
          record.baselineHash = await sha256(committed);
          record.sourceVersionId = committedStat.versionId;
          record.working = null;
          record.writeBuffer = null;
          record.writeOffset = 0;
          record.revision++;
          record.updatedAt = Date.now();
          touchDocument(record);
          return { saved: true, size: record.original.byteLength, revision: record.revision };
        }
        case "document-close": {
          const record = getDocument(request.documentId);
          const owner = sameOwner(record.owner, caller);
          let target = false;
          try { assertTarget(record, caller); target = true; } catch {}
          if (!owner && !target) throw fail("EACCES", "Document handle cannot be closed by this process");
          releaseDocument(record.id);
          return { closed: true };
        }
        default: throw fail("EINVAL", "Unknown UX Service request");
      }
    }
  });
  return async () => {
    clearInterval(documentSweepTimer);
    for (const id of [...documents.keys()]) releaseDocument(id);
    try { await core.kernel.router.detach(session, "system.ux"); }
    catch (error) { if (error?.code !== "ESTALE" && error?.code !== "ENOENT") throw error; }
  };
}
