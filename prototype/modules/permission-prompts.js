import { Column, Row, Dialog, Button, Select, Divider, Text } from "./semantic-components.js";
import { findAppPermission } from "./permissions-catalog.js";
import { getPermissionMockOptions } from "./permission-mock-data.js";

const nodeLabel = (value, locale) => {
  if (typeof value === "string") return value;
  return value?.[locale] || value?.en || value?.ru || "";
};

function fakeActionLabel(capability, locale) {
  const values = {
    "device.location": { ru: "Фиктивная геолокация", en: "Mock location" },
    "device.camera": { ru: "Фиктивная камера", en: "Mock camera" }
  };
  return values[capability]?.[locale] || (locale === "en" ? "Mock data" : "Фиктивные данные");
}

export function permissionScopeDescription(capability, scope = {}, locale = "ru") {
  const en = locale === "en";
  if (capability === "network.egress") {
    const origin = typeof scope.origin === "string" ? scope.origin : "";
    const methods = Array.isArray(scope.methods) ? scope.methods.join(", ") : "";
    if (!origin) return "";
    return en
      ? "Origin: " + origin + (methods ? " · Methods: " + methods : "")
      : "Адрес: " + origin + (methods ? " · Методы: " + methods : "");
  }
  if (capability === "files.user.read" || capability === "files.user.write") {
    return en
      ? "Scope: private app-data · " + (capability.endsWith(".read") ? "read" : "write")
      : "Область: собственное хранилище приложения · " + (capability.endsWith(".read") ? "чтение" : "запись");
  }
  if (capability === "audio.out.speaker" && scope.path) {
    return en ? "Audio route: " + scope.path : "Аудиовыход: " + scope.path;
  }
  if (scope && Object.keys(scope).length) {
    return (en ? "Scope: " : "Область: ") + JSON.stringify(scope);
  }
  return "";
}

export function mountPermissionPrompts(root, { core, session, pollInterval = 450 }) {
  if (!root || !core?.kernel?.router || !core?.design || !session) {
    throw new TypeError("Permission prompt portal requires the system Router and Design APIs");
  }

  const locale = root.ownerDocument?.documentElement?.lang?.toLowerCase().startsWith("en") ? "en" : "ru";
  let current = null;
  let selectingMock = false;
  let selectedMockId = "";
  let busy = false;
  let statusMessage = "";
  let polling = false;
  let disposed = false;

  function makeTree() {
    const descriptor = findAppPermission(current.capability);
    const permissionName = nodeLabel(descriptor?.label, locale) || current.capability;
    const mockOptions = getPermissionMockOptions(current.capability, locale);
    if (selectingMock) {
      return Dialog({
        title: fakeActionLabel(current.capability, locale),
        body: current.appName
      }, [
        Column([
          Select({
            label: locale === "en" ? "Sample data" : "Набор данных",
            options: mockOptions.map(item => ({ value: item.id, label: item.label })),
            value: selectedMockId,
            fieldKey: "permission-mock-source",
            disabled: busy
          }),
          Divider(),
          Row([
            Button({ label: locale === "en" ? "Back" : "Назад", variant: "text", action: "permission-fake-back", disabled: busy }),
            Button({ label: locale === "en" ? "Use data" : "Использовать", variant: "filled", action: "permission-fake-apply", disabled: busy || !selectedMockId })
          ])
        ])
      ]);
    }

    const requestBody = locale === "en"
      ? current.appName + " requests access to " + permissionName.toLowerCase() + "."
      : current.appName + " запрашивает доступ: " + permissionName.toLowerCase() + ".";
    const actions = [
      Button({ label: locale === "en" ? "Allow" : "Разрешить", variant: "filled", action: "permission-allow", disabled: busy }),
      Button({ label: locale === "en" ? "Deny" : "Запретить", variant: "text", action: "permission-deny", disabled: busy })
    ];
    if (mockOptions.length) {
      actions.push(Button({
        label: fakeActionLabel(current.capability, locale),
        variant: "outlined",
        action: "permission-fake",
        disabled: busy
      }));
    }
    const scopeDescription = permissionScopeDescription(current.capability, current.scope, locale);
    const dialogChildren = [];
    if (statusMessage) {
      dialogChildren.push(Column([
        Text({ value: statusMessage, tone: "muted", size: "small" })
      ]));
    }
    if (scopeDescription) {
      dialogChildren.push(Column([
        Text({ value: scopeDescription, tone: "muted", size: "small" })
      ]));
    }
    dialogChildren.push(Row(actions));
    return Dialog({
      title: locale === "en" ? "Permission request" : "Запрос разрешения",
      body: requestBody
    }, dialogChildren);
  }

  async function render() {
    if (disposed) return;
    if (!current) {
      root.hidden = true;
      root.replaceChildren();
      return;
    }
    root.hidden = false;
    await core.design.render(makeTree(), root, session);
    root.dataset.permissionRequest = current.requestId;
    // Bind actions to the concrete MD3 controls produced by the system renderer.
    // The overlay is re-rendered for every state change, so listeners never outlive a view.
    for (const button of root.querySelectorAll("button[data-component='Button'][data-action]")) {
      button.addEventListener("click", () => {
        void handleAction(button.dataset.action);
      });
    }
  }

  async function poll() {
    if (disposed || polling || busy) return;
    polling = true;
    try {
      const requests = await core.kernel.router.process(session, "system.permissions", { action: "pending" });
      const next = Array.isArray(requests) ? requests[0] || null : null;
      if (!next) {
        if (current) {
          current = null;
          selectingMock = false;
          selectedMockId = "";
          statusMessage = "";
          await render();
        }
      } else if (current?.requestId !== next.requestId) {
        current = next;
        selectingMock = false;
        selectedMockId = getPermissionMockOptions(next.capability, locale)[0]?.id || "";
        statusMessage = "";
        await render();
      } else if (current.appName !== next.appName || current.capability !== next.capability) {
        current = next;
        await render();
      }
    } catch (error) {
      console.error("Permission prompt polling failed", error);
    } finally {
      polling = false;
    }
  }

  async function decide(approved, mockId = null) {
    if (!current || busy) return;
    busy = true;
    statusMessage = locale === "en" ? "Saving decision…" : "Сохраняем решение…";
    const request = current;
    await render();
    try {
      const result = await core.kernel.router.process(session, "system.permissions", {
        action: "decide",
        requestId: request.requestId,
        capability: request.capability,
        approved,
        mock: Boolean(approved && mockId),
        mockId: mockId || undefined
      });
      if (result?.status !== (approved ? "granted" : "denied")) {
        throw new Error(locale === "en" ? "Kernel did not confirm the permission decision" : "Ядро не подтвердило решение о разрешении");
      }
      if (current?.requestId === request.requestId) {
        current = null;
        await render();
      }
      selectingMock = false;
      selectedMockId = "";
      statusMessage = "";
    } catch (error) {
      statusMessage = (locale === "en" ? "Could not save decision: " : "Не удалось сохранить решение: ") +
        String(error?.message || error);
      console.error("Permission decision failed", error);
    } finally {
      busy = false;
      if (current?.requestId === request.requestId) await render();
      await poll();
    }
  }

  async function handleAction(action) {
    if (busy || !current) return;
    switch (action) {
      case "permission-allow":
        decide(true).catch(error => console.error(error));
        break;
      case "permission-deny":
        decide(false).catch(error => console.error(error));
        break;
      case "permission-fake":
        selectingMock = true;
        statusMessage = "";
        render().catch(error => console.error(error));
        break;
      case "permission-fake-back":
        selectingMock = false;
        statusMessage = "";
        render().catch(error => console.error(error));
        break;
      case "permission-fake-apply":
        if (selectedMockId) decide(true, selectedMockId).catch(error => console.error(error));
        break;
    }
  }

  function handleChange(event) {
    if (event.target?.matches?.('[data-graph-field="permission-mock-source"]')) {
      selectedMockId = event.target.value;
      const apply = root.querySelector('[data-action="permission-fake-apply"]');
      if (apply) apply.disabled = !selectedMockId || busy;
    }
  }

  root.addEventListener("change", handleChange);
  const timer = setInterval(poll, Math.max(250, pollInterval));
  poll().catch(error => console.error(error));

  return () => {
    disposed = true;
    clearInterval(timer);
    root.removeEventListener("change", handleChange);
    root.hidden = true;
    root.replaceChildren();
  };
}
