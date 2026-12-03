const LOCALE_TAG = /^[a-z]{2}(?:-[A-Z]{2})?$/;

/**
 * Application-scoped translator. Each package owns its own ru.json/en.json catalogs.
 * Subscribers are notified only when the active locale actually changes.
 */
export function createLocalizer(catalogs, locale = "ru", fallback = "en", { subscribeSource = null } = {}) {
  if (!catalogs || typeof catalogs !== "object" || Array.isArray(catalogs)) {
    throw new TypeError("Localization catalogs are required");
  }
  const available = Object.freeze(Object.keys(catalogs));
  if (!available.length) throw new TypeError("At least one locale catalog is required");
  const defaultLocale = available.includes(fallback) ? fallback : available[0];
  let active = available.includes(locale) ? locale : defaultLocale;
  const listeners = new Set();
  let unsubscribeSource = null;
  let disposed = false;

  const lookup = (dictionary, key) =>
    String(key).split(".").reduce((value, part) => value?.[part], dictionary);

  function setLocale(value) {
    if (!available.includes(value)) {
      throw new RangeError("Locale is not present in this application package: " + value);
    }
    if (active === value) return active;
    active = value;
    for (const listener of [...listeners]) {
      try { listener(active); }
      catch (error) { queueMicrotask(() => { throw error; }); }
    }
    return active;
  }

  function subscribe(listener) {
    if (disposed) throw new Error("Localization instance has been disposed");
    if (typeof listener !== "function") throw new TypeError("Locale subscriber must be a function");
    listeners.add(listener);
    if (listeners.size === 1 && typeof subscribeSource === "function") {
      unsubscribeSource = subscribeSource(value => {
        if (available.includes(value) && value !== active) setLocale(value);
      });
    }
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      listeners.delete(listener);
      if (listeners.size === 0) {
        unsubscribeSource?.();
        unsubscribeSource = null;
      }
    };
  }

  function dispose() {
    disposed = true;
    listeners.clear();
    unsubscribeSource?.();
    unsubscribeSource = null;
  }

  return Object.freeze({
    get locale() { return active; },
    get available() { return available; },
    setLocale,
    subscribe,
    dispose,
    has(key) {
      return lookup(catalogs[active], key) !== undefined ||
        lookup(catalogs[defaultLocale], key) !== undefined;
    },
    t(key, values = {}) {
      const template = lookup(catalogs[active], key) ??
        lookup(catalogs[defaultLocale], key) ?? key;
      return String(template).replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, name) =>
        Object.hasOwn(values, name) ? String(values[name]) : "{" + name + "}"
      );
    }
  });
}

export class LocalizationClient {
  #router;
  #document;

  constructor(router, { documentRef = globalThis.document } = {}) {
    if (!router || typeof router.process !== "function") {
      throw new TypeError("LocalizationClient requires Router API");
    }
    this.#router = router;
    this.#document = documentRef;
  }

  async getLocale(session) {
    const result = await this.#router.process(session, "system.localization", { action: "get" });
    return result.locale;
  }

  async setLocale(session, locale) {
    if (typeof locale !== "string" || !LOCALE_TAG.test(locale)) {
      throw new TypeError("Invalid locale tag");
    }
    const result = await this.#router.process(session, "system.localization", { action: "set", locale });
    if (this.#document?.dispatchEvent) {
      let event;
      const EventConstructor = this.#document.defaultView?.CustomEvent || globalThis.CustomEvent;
      if (typeof EventConstructor === "function") {
        event = new EventConstructor("baklava:locale-change", { detail: { locale: result.locale } });
      } else {
        event = this.#document.createEvent("CustomEvent");
        event.initCustomEvent("baklava:locale-change", false, false, { locale: result.locale });
      }
      this.#document.dispatchEvent(event);
    }
    return result;
  }

  subscribe(listener) {
    if (typeof listener !== "function") throw new TypeError("Locale subscriber must be a function");
    const handler = event => listener(event.detail?.locale);
    this.#document?.addEventListener?.("baklava:locale-change", handler);
    return () => this.#document?.removeEventListener?.("baklava:locale-change", handler);
  }
}

/** Resolve one app's language against the system locale Router API. */
export async function resolveLocalizer(core, session, catalogs, fallback = "en") {
  if (!core?.i18n || typeof core.i18n.getLocale !== "function" ||
      typeof core.i18n.subscribe !== "function") {
    throw new TypeError("Application localization requires the system i18n API");
  }
  const preferred = await core.i18n.getLocale(session).catch(() => "ru");
  return createLocalizer(catalogs, preferred, fallback, {
    subscribeSource: listener => core.i18n.subscribe(listener)
  });
}
