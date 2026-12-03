import test from "node:test";
import assert from "node:assert/strict";
import { createLocalizer } from "../modules/localization.js";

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
