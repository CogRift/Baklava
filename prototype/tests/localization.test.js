import test from "node:test";
import assert from "node:assert/strict";
import { createLocalizer, loadPackageLocalization, LocalizationClient } from "../modules/localization.js";

test("localization substitutes named placeholders and preserves unknown ones", () => {
  const localizer = createLocalizer({
    ru: { installError: "Ошибка установки: {error}", completed: "Установлено: {name} {version}" },
    en: { installError: "Install failed: {error}", completed: "Installed: {name} {version}" }
  }, "ru");
  assert.equal(localizer.t("installError", { error: "Подпись недействительна" }),
    "Ошибка установки: Подпись недействительна");
  assert.equal(localizer.t("completed", { name: "Red-Team Lab", version: "1.0.0" }),
    "Установлено: Red-Team Lab 1.0.0");
  assert.equal(localizer.t("installError"), "Ошибка установки: {error}");
});
test("localizer applies system-language changes to an already mounted application immediately", () => {
  let publish;
  const localizer = createLocalizer({
    ru: { title: "Настройки" },
    en: { title: "Settings" }
  }, "ru", "en", { subscribeSource(listener) { publish = listener; return () => { publish = null; }; } });
  const changes = [];
  const unsubscribe = localizer.subscribe(locale => changes.push(locale));
  assert.equal(localizer.t("title"), "Настройки");
  publish("en");
  assert.equal(localizer.locale, "en");
  assert.equal(localizer.t("title"), "Settings");
  assert.deepEqual(changes, ["en"]);
  unsubscribe();
  assert.equal(publish, null);
});

test("package localization reads the actual system locale and only declared catalogs", async () => {
  const reads = [];
  const result = await loadPackageLocalization({
    metadata: { default: "ru", available: ["ru", "en"] },
    getSystemLocale: async () => "en",
    readLocale: async locale => {
      reads.push(locale);
      return JSON.stringify({ title: locale.toUpperCase() });
    }
  });
  assert.equal(result.locale, "en");
  assert.deepEqual(reads, ["ru", "en"]);
  assert.deepEqual(result.catalogs, { ru: { title: "RU" }, en: { title: "EN" } });
});

test("package localization falls back when the system locale is not declared", async () => {
  const result = await loadPackageLocalization({
    metadata: { default: "ru", available: ["ru", "en"] },
    preferredLocale: "et",
    readLocale: async locale => ({ title: locale })
  });
  assert.equal(result.locale, "ru");
  assert.deepEqual(Object.keys(result.catalogs), ["ru"]);
});

test("LocalizationClient sets document language and synchronously emits the system event", async () => {
  const documentRef = new EventTarget();
  documentRef.documentElement = { lang: "ru" };
  documentRef.defaultView = { CustomEvent };
  const client = new LocalizationClient({
    process: async (_session, route, request) => {
      assert.equal(route, "system.localization");
      assert.deepEqual(request, { action: "set", locale: "en" });
      return { locale: "en", available: ["ru", "en"] };
    }
  }, { documentRef });
  const received = [];
  const unsubscribe = client.subscribe(locale => received.push(locale));
  await client.setLocale({ appId: "com.system.settings" }, "en");
  assert.equal(documentRef.documentElement.lang, "en");
  assert.deepEqual(received, ["en"]);
  unsubscribe();
});


test("application localization supports both flat dotted keys and nested dictionaries", () => {
  const localizer = createLocalizer({
    ru: {
      "dialog.createFolder": "Новая папка",
      dialog: { name: "Имя", cancel: "Отмена", ok: "Продолжить" }
    },
    en: {
      "dialog.createFolder": "New folder",
      dialog: { name: "Name", cancel: "Cancel", ok: "Continue" }
    }
  }, "ru", "en");
  assert.equal(localizer.t("dialog.createFolder"), "Новая папка");
  assert.equal(localizer.t("dialog.name"), "Имя");
  assert.equal(localizer.t("dialog.cancel"), "Отмена");
  assert.equal(localizer.t("dialog.ok"), "Продолжить");
  localizer.setLocale("en");
  assert.equal(localizer.t("dialog.createFolder"), "New folder");
  assert.equal(localizer.t("dialog.cancel"), "Cancel");
});
