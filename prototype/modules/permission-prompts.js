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
    "device.camera": { ru: "Фиктивная камера", en: "Mock camera" },
    "system.app-inventory.read": { ru: "Фиктивный список приложений", en: "Mock application list" }
  };
  return values[capability]?.[locale] || (locale === "en" ? "Mock data" : "Фиктивные данные");
}

export function permissionScopeDescription(capability, scope = {}, locale = "ru") {
  const en = locale === "en";
  if (capability === "process.memory.grow") {
    const bytes = Number(scope.bytes);
    if (!Number.isSafeInteger(bytes) || bytes < 1) return "";
    const amount = (bytes / (1024 * 1024)).toFixed(1);
    return en
      ? "Additional memory requested: " + amount + " MiB"
      : "Запрошено дополнительно: " + amount + " МиБ";
  }
  if (capability === "network.egress") {
    const origin = typeof scope.origin === "string" ? scope.origin : "";
    const methods = Array.isArray(scope.methods) ? scope.methods.join(", ") : "";
    if (!origin) return "";
    return en
      ? "Origin: " + origin + (methods ? " · Methods: " + methods : "")
      : "Адрес: " + origin + (methods ? " · Методы: " + methods : "");
  }
  if (capability === "files.home.read" || capability === "files.home.write") {
    return en
      ? "Scope: this user's home folder only · " + (capability.endsWith(".read") ? "read" : "write")
      : "Область: только личная папка этого пользователя · " + (capability.endsWith(".read") ? "чтение" : "запись");
  }
  if (capability === "files.app.read" || capability === "files.app.write") {
    const appId = typeof scope.targetAppId === "string" ? scope.targetAppId : "";
    return appId
      ? (en ? "Target application: " : "Целевое приложение: ") + appId + " · " + (capability.endsWith(".read") ? (en ? "read" : "чтение") : (en ? "write" : "запись"))
      : (en ? "A specific target application is required" : "Требуется указать конкретное целевое приложение");
  }
  if (capability === "audio.out.speaker" && scope.path) {
    return en ? "Audio route: " + scope.path : "Аудиовыход: " + scope.path;
  }
  if (scope && Object.keys(scope).length) {
    return (en ? "Scope: " : "Область: ") + JSON.stringify(scope);
  }
  return "";
}

export function mountPermissionPrompts(root, {
  core, session, windowManager = null, pollInterval = 450
}) {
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
  let popup = null;
  let popupRequestId = null;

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
      ? current.appName + " requests permission to use:"
      : current.appName + " запрашивает разрешение на использование:";
    const memoryGrowth = current.capability === "process.memory.grow";
    const actions = memoryGrowth ? [
      Button({
        label: locale === "en" ? "Allow this allocation" : "Только для этой аллокации",
        variant: "filled", action: "permission-memory-once", disabled: busy
      }),
      Button({
        label: locale === "en" ? "Always for this app" : "Всегда для приложения",
        variant: "outlined", action: "permission-memory-always", disabled: busy
      }),
      Button({
        label: locale === "en" ? "Deny" : "Запретить",
        variant: "text", action: "permission-memory-deny", disabled: busy
      })
    ] : [
      Button({
        label: current.capability === "system.app-inventory.read"
          ? (locale === "en" ? "Real application list" : "Реальный список приложений")
          : (locale === "en" ? "Allow" : "Разрешить"),
        variant: "filled", action: "permission-allow", disabled: busy
      }),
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
    const dialogChildren = [
      Column([
        Text({ value: permissionName, tone: "primary", size: "large" })
      ])
    ];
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
    // The root remains a hidden event endpoint. Design owns the portal layer and
    // bridges actions from its separate DOM surface back to this exact app session.
    root.hidden = true;
    if (!current) {
      const previous = popup;
      popup = null;
      popupRequestId = null;
      previous?.close?.();
      root.replaceChildren();
      return;
    }
    const tree = makeTree();
    // A queued request may belong to another app window or request a different
    // presentation. Never reuse a portal attached to the previous request's host.
    if (popup && popupRequestId !== current.requestId) {
      const previous = popup;
      popup = null;
      popupRequestId = null;
      previous.close?.();
    }
    if (popup) {
      try {
        await popup.update(tree);
        root.dataset.permissionRequest = current.requestId;
        return;
      } catch (error) {
        if (error?.code !== "ESTALE") throw error;
        popup = null;
        popupRequestId = null;
      }
    }
    const fullscreen = current.presentation === "fullscreen";
    const activityHost = fullscreen
      ? null
      : windowManager?.getActivityHost?.(current.processId);
    const portalTarget = fullscreen
      ? null
      : (activityHost?.activityLayer || activityHost?.content || null);
    if (!fullscreen && !portalTarget) {
      throw Object.assign(new Error(
        locale === "en"
          ? "The requesting application window is no longer available"
          : "Окно приложения, запросившего разрешение, больше недоступно"
      ), { code: "ENOENT" });
    }
    popup = await core.design.openPopup(tree, root, session, {
      modal: true,
      dismissOnEscape: false,
      dismissOnOutside: false,
      fullscreen,
      ...(fullscreen
        ? { systemPermissionPrompt: true }
        : { portalTarget }),
      permissionPrompt: true
    });
    popupRequestId = current.requestId;
    root.dataset.permissionRequest = current.requestId;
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

  async function decide(approved, mockId = null, choice = null) {
    if (!current || busy) return;
    busy = true;
    const request = current;

    // Close immediately. Do not flash an intermediate "granting/saving" screen.
    // The Kernel commits the decision while the overlay stays hidden.
    current = null;
    selectingMock = false;
    selectedMockId = "";
    statusMessage = "";
    root.hidden = true;
    const activePopup = popup;
    popup = null;
    popupRequestId = null;
    activePopup?.close?.();
    root.replaceChildren();

    try {
      const result = await core.kernel.router.process(session, "system.permissions", {
        action: "decide",
        requestId: request.requestId,
        capability: request.capability,
        approved,
        choice: choice || undefined,
        mock: Boolean(approved && mockId),
        mockId: mockId || undefined
      });
      if (result?.status !== (approved ? "granted" : "denied")) {
        throw new Error(locale === "en"
          ? "Kernel did not confirm the permission decision"
          : "Ядро не подтвердило решение о разрешении");
      }
    } catch (error) {
      // Reopen only if validation or durable persistence genuinely failed.
      current = request;
      statusMessage = (locale === "en" ? "Could not save decision: " : "Не удалось сохранить решение: ") +
        String(error?.message || error);
      console.error("Permission decision failed", error);
    } finally {
      busy = false;
      if (current?.requestId === request.requestId) await render();
      await poll();
    }
  }

  async function handleAction(action, event) {
    if (busy || !current) return;
    // Permission decisions are security-sensitive: synthetic .click()/dispatchEvent
    // calls from script must never be accepted as user consent.
    if (event?.isTrusted !== true) {
      statusMessage = locale === "en"
        ? "Untrusted event: no permission decision was made."
        : "Недоверенное событие: решение о разрешении не принято.";
      render().catch(error => console.error(error));
      return;
    }
    switch (action) {
      case "permission-allow":
        decide(true).catch(error => console.error(error));
        break;
      case "permission-deny":
        decide(false).catch(error => console.error(error));
        break;
      case "permission-memory-once":
        decide(true, null, "once").catch(error => console.error(error));
        break;
      case "permission-memory-always":
        decide(true, null, "always").catch(error => console.error(error));
        break;
      case "permission-memory-deny":
        decide(false, null, "deny").catch(error => console.error(error));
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

  function handleDesignAction(event) {
    const detail = event.detail || {};
    if (detail.action) void handleAction(detail.action, detail.originalEvent);
  }

  function handleDesignChange(event) {
    if (event.detail?.fieldKey === "permission-mock-source") {
      handleChange(event.detail.originalEvent);
    }
  }

  function handleChange(event) {
    if (event.target?.matches?.('[data-graph-field="permission-mock-source"]')) {
      selectedMockId = event.target.value;
      const host = event.target.closest?.(".md3-popup-host");
      const apply = host?.querySelector?.('[data-action="permission-fake-apply"]');
      if (apply) apply.disabled = !selectedMockId || busy;
    }
  }

  root.addEventListener("baklava:design-action", handleDesignAction);
  root.addEventListener("baklava:design-change", handleDesignChange);
  const timer = setInterval(poll, Math.max(250, pollInterval));
  poll().catch(error => console.error(error));

  return () => {
    disposed = true;
    clearInterval(timer);
    root.removeEventListener("baklava:design-action", handleDesignAction);
    root.removeEventListener("baklava:design-change", handleDesignChange);
    const activePopup = popup;
    popup = null;
    popupRequestId = null;
    activePopup?.close?.();
    root.hidden = true;
    root.replaceChildren();
  };
}
