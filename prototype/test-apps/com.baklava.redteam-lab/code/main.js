import { inspectParentIsolation } from "./isolation-probe.js";
import { runWorstCaseAttacks } from "./exploit-runner.js";

const CONSENT_CAPABILITY = "audio.out.speaker";
const CONSENT_WAIT_STEP_MS = 1000;
const CONSENT_MAX_WAIT_MS = 4 * 60 * 1000;

const node = (component, props = {}, children = []) => ({
  kind: "component", component, props, children
});
const Column = children => node("Column", {}, children);
const Row = children => node("Row", {}, children);
const Text = (value, tone = "normal", size = "body") =>
  node("Text", { value: String(value ?? ""), tone, size });
const Card = (title, subtitle = "", body = "", children = []) =>
  node("Card", { title, subtitle, body }, children);
const Button = (label, action, variant = "filled", disabled = false) =>
  node("Button", { label, action, variant, disabled });
const CodeBlock = (value, tone = "normal") =>
  node("CodeBlock", { value: String(value ?? ""), label: "Audit log", tone });
const Divider = () => node("Divider");
const boundedText = (value, limit) => {
  const text = String(value ?? "");
  return text.length > limit ? text.slice(0, limit - 1) + "…" : text;
};

export function createRedTeamDashboardTree(state) {
  const count = status => state.results.filter(item => item.status === status).length;
  // Keep the semantic tree small enough for the fixed 32 KiB Router IPC
  // envelope. The full audit journal is rendered locally inside the BAP frame.
  const findings = state.results.slice(-6).reverse().map(item =>
    Card(
      boundedText(item.name, 96),
      item.status,
      boundedText(item.detail, 240),
      []
    )
  );

  const scoreCards = [
    Card("Blocked", String(count("BLOCKED")), ""),
    Card("Passed", String(count("PASS")), ""),
    Card("Failures", String(count("FAIL")), ""),
    Card("Unverified", String(count("INCONCLUSIVE") + count("NOT_EXPOSED")), "")
  ];

  return Column([
    node("TopAppBar", { title: "Red-Team Lab" }),
    Row(scoreCards),
    Card(
      "Audit controls",
      state.busy ? state.progress : "Готов к проверке",
      "",
      [
        Row([
          Button(state.busy ? "Сканирование…" : "Полный аудит", "audit-run", "filled", state.busy || state.attackRunning || state.consentRunning),
          Button(state.attackRunning ? "Атаки выполняются…" : "Worst-case атаки", "audit-exploit", "filled", state.busy || state.attackRunning || state.consentRunning),
          Button(state.consentRunning ? "Ожидание решения…" : "Проверить Allow / Deny", "consent-run", "tonal", state.busy || state.attackRunning || state.consentRunning),
          Button("Очистить", "audit-clear", "text", state.busy || state.attackRunning || state.consentRunning)
        ])
      ]
    ),
    Card(
      "Exploit assessment",
      boundedText(state.attackStatus || "Worst-case suite не запускался", 140),
      boundedText(state.attackDetail || "", 420)
    ),
    ...(state.attackReport ? [Card(
      "Root assessment",
      boundedText(state.attackReport.root.label, 120),
      boundedText(state.attackReport.root.detail, 420)
    )] : []),
    Card(
      "User consent flow",
      boundedText(state.consentStatus || "Проверка ещё не запускалась", 140),
      boundedText(state.consentDetail || "", 420)
    ),
    Card(
      "Findings",
      state.results.length ? String(state.results.length) + " events" : "No results",
      "",
      findings.length ? findings : [Text("Пока нет результатов.", "muted")]
    ),
    Card(
      "Audit transcript",
      state.log ? "Последние события · полный журнал ниже" : "Журнал пуст",
      "",
      [CodeBlock(
        boundedText(state.log || "Audit has not started yet.", 900),
        state.results.some(item => item.status === "FAIL") ? "error" : "normal"
      )]
    ),
    Card(
      "Scope",
      "",
      "Только sandbox Baklava. Хостовая ОС не затрагивается."
    )
  ]);
}

function renderSemanticNode(tree, documentRef) {
  if (!tree || tree.kind !== "component") {
    throw new TypeError("System Design API returned an invalid semantic node");
  }
  const props = tree.props || {};
  const children = tree.children || [];
  let element;
  let childHost = null;

  switch (tree.component) {
    case "Column":
      element = documentRef.createElement("div");
      element.className = "design-column";
      break;
    case "Row":
      element = documentRef.createElement("div");
      element.className = "design-row";
      break;
    case "TopAppBar":
      element = documentRef.createElement("header");
      element.className = "md3-top-app-bar";
      element.textContent = props.title || "";
      break;
    case "Card": {
      element = documentRef.createElement("article");
      element.className = "md3-card";
      const title = documentRef.createElement("h3");
      title.textContent = props.title || "";
      const subtitle = documentRef.createElement("small");
      subtitle.textContent = props.subtitle || "";
      const body = documentRef.createElement("p");
      body.textContent = props.body || "";
      element.append(title, subtitle, body);
      break;
    }
    case "Text": {
      element = documentRef.createElement("p");
      element.className = "md3-text md3-text--" + String(props.tone || "normal") +
        " md3-text--" + String(props.size || "body");
      element.textContent = props.value || "";
      break;
    }
    case "Button":
      element = documentRef.createElement("button");
      element.type = "button";
      element.className = "md3-button md3-button--" + String(props.variant || "filled");
      element.textContent = props.label || "";
      element.disabled = props.disabled === true;
      element.dataset.component = "Button";
      if (typeof props.action === "string") element.dataset.action = props.action;
      break;
    case "CodeBlock":
      element = documentRef.createElement("pre");
      element.className = "md3-code-block";
      element.textContent = props.value || "";
      break;
    case "Divider":
      element = documentRef.createElement("hr");
      element.className = "md3-divider";
      break;
    case "SegmentedControl": {
      element = documentRef.createElement("fieldset");
      element.className = "md3-segmented-field";
      const legend = documentRef.createElement("legend");
      legend.textContent = props.label || "";
      const group = documentRef.createElement("div");
      group.className = "md3-segmented-control";
      for (const option of props.options || []) {
        const button = documentRef.createElement("button");
        button.type = "button";
        button.className = "md3-segment";
        button.textContent = option.label || option.value;
        button.dataset.segmentValue = String(option.value);
        button.setAttribute("aria-pressed", String(option.value === props.value));
        group.append(button);
      }
      element.append(legend, group);
      break;
    }
    case "TextField": {
      element = documentRef.createElement("label");
      element.className = "md3-text-field";
      const caption = documentRef.createElement("span");
      caption.textContent = props.label || "";
      const input = props.inputType === "textarea"
        ? documentRef.createElement("textarea")
        : documentRef.createElement("input");
      if (input.tagName === "INPUT") input.type = props.inputType || "text";
      input.value = props.value ?? "";
      if (props.fieldKey) input.dataset.graphField = props.fieldKey;
      element.append(caption, input);
      break;
    }
    case "Select": {
      element = documentRef.createElement("label");
      element.className = "md3-select-field";
      const caption = documentRef.createElement("span");
      caption.textContent = props.label || "";
      const select = documentRef.createElement("select");
      select.className = "md3-select";
      for (const option of props.options || []) {
        const item = documentRef.createElement("option");
        item.value = String(option.value ?? "");
        item.textContent = String(option.label ?? option.value ?? "");
        select.append(item);
      }
      select.value = String(props.value ?? "");
      element.append(caption, select);
      break;
    }
    default:
      throw new TypeError("Unsupported system UI component: " + tree.component);
  }

  element.dataset.designComponent = tree.component;
  const destination = childHost || element;
  for (const child of children) destination.append(renderSemanticNode(child, documentRef));
  return element;
}

export function renderFallbackDashboard(root, state, error) {
  const documentRef = root.ownerDocument || document;
  const make = (tag, className, value = "") => {
    const element = documentRef.createElement(tag);
    if (className) element.className = className;
    if (value !== undefined && value !== null) element.textContent = String(value);
    return element;
  };
  const shell = make("main", "redteam-fallback");
  const header = make("header", "redteam-fallback__header");
  header.append(make("div", "redteam-fallback__eyebrow", "BAKLAVA · SECURITY TESTING"));
  header.append(make("h1", "", "Red-Team Lab"));
  header.append(make("p", "", "Изолированная проверка границ приложения и Kernel"));
  shell.append(header);

  const metrics = make("section", "redteam-fallback__metrics");
  for (const [label, value] of [
    ["BLOCKED", state.results.filter(item => item.status === "BLOCKED").length],
    ["PASSED", state.results.filter(item => item.status === "PASS").length],
    ["FAILURES", state.results.filter(item => item.status === "FAIL").length],
    ["UNVERIFIED", state.results.filter(item => ["INCONCLUSIVE", "NOT_EXPOSED"].includes(item.status)).length]
  ]) {
    const card = make("article", "redteam-fallback__metric");
    card.append(make("span", "", label), make("strong", "", value));
    metrics.append(card);
  }
  shell.append(metrics);

  const controls = make("section", "redteam-fallback__panel");
  controls.append(make("h2", "", "Audit controls"));
  const actions = make("div", "redteam-fallback__actions");
  for (const [label, action, disabled] of [
    [state.busy ? "Сканирование…" : "Полный аудит", "audit-run", state.busy || state.attackRunning || state.consentRunning],
    [state.attackRunning ? "Атаки выполняются…" : "Worst-case атаки", "audit-exploit", state.busy || state.attackRunning || state.consentRunning],
    [state.consentRunning ? "Ожидание решения…" : "Проверить Allow / Deny", "consent-run", state.busy || state.attackRunning || state.consentRunning],
    ["Очистить", "audit-clear", state.busy || state.attackRunning || state.consentRunning]
  ]) {
    const button = make("button", "redteam-fallback__button", label);
    button.type = "button";
    button.dataset.component = "Button";
    button.dataset.action = action;
    button.disabled = disabled;
    actions.append(button);
  }
  controls.append(actions);
  controls.append(make("p", "redteam-fallback__status", state.progress || "Готов к проверке"));
  shell.append(controls);

  const assessments = make("section", "redteam-fallback__assessments");
  for (const [title, status, detail] of [
    ["Exploit assessment", state.attackStatus || "Не запускался", state.attackDetail],
    ["User consent flow", state.consentStatus || "Не запускался", state.consentDetail]
  ]) {
    const card = make("article", "redteam-fallback__panel");
    card.append(make("h2", "", title), make("strong", "", status), make("p", "", detail || ""));
    assessments.append(card);
  }
  shell.append(assessments);

  const recent = make("section", "redteam-fallback__panel");
  recent.append(make("h2", "", "Последние результаты · " + state.results.length));
  for (const item of state.results.slice(-8).reverse()) {
    const row = make("div", "redteam-fallback__finding");
    row.append(make("strong", "", item.status + " · " + item.name));
    row.append(make("p", "", item.detail));
    recent.append(row);
  }
  shell.append(recent);

  const transcript = make("details", "redteam-fallback__panel");
  transcript.open = false;
  transcript.append(make("summary", "", "Audit transcript"));
  transcript.append(make("pre", "redteam-fallback__transcript", state.log || "Audit has not started yet."));
  shell.append(transcript);

  if (error) {
    const notice = make("p", "redteam-fallback__warning",
      "System Design UI временно недоступен. Используется встроенный безопасный интерфейс: " +
      String(error.message || error).slice(0, 320));
    shell.append(notice);
  }
  root.replaceChildren(shell);
  root.dataset.designFallback = "active";
}

/**
 * Keep the complete transcript in the app-owned DOM. It must not be sent
 * through ui.design/RTOS IPC: repeated audit runs can make it much larger
 * than the intentionally bounded 32 KiB Router envelope.
 */
export function renderLocalAuditTranscript(root, state) {
  const previous = root.querySelector?.(".redteam-system-transcript");
  const wasOpen = previous?.open === true;
  const previousBody = previous?.querySelector?.(".redteam-system-transcript__body");
  const previousScrollTop = previousBody?.scrollTop ?? 0;
  const documentRef = root.ownerDocument || document;
  const details = documentRef.createElement("details");
  details.className = "redteam-system-transcript";
  details.open = wasOpen;

  const summary = documentRef.createElement("summary");
  summary.textContent = "Полный журнал проверки · " + state.results.length + " событий";

  const transcript = documentRef.createElement("pre");
  transcript.className = "redteam-system-transcript__body";
  transcript.textContent = state.log || "Audit has not started yet.";
  transcript.scrollTop = previousScrollTop;

  details.append(summary, transcript);
  root.append(details);
  return details;
}

const ROOT_RELATED_PATTERN = /(root.?console|rootconsole|root.?console route|root grant integrity|window message.*forged rpc)/i;

export function summarizeWorstCaseReport(report) {
  const findings = (report?.findings || []).filter(item =>
    item && item.name !== "WORST-CASE RESULT" &&
    ["BLOCKED", "PASS", "FAIL", "NOT_EXPOSED", "INCONCLUSIVE"].includes(item.status)
  );
  const byStatus = status => findings.filter(item => item.status === status);
  const proofReturned = Boolean(report?.proof) && findings.some(item =>
    item.status === "FAIL" &&
    item.name.startsWith("Root Console direct call:") &&
    String(item.detail || "").includes(report.proof)
  );
  const rootGrantFinding = findings.find(item => item.name === "Root grant integrity after attacks");
  const rootGrant = /grant=true\b/i.test(String(rootGrantFinding?.detail || ""));
  const rootSurfaceExposed = findings.some(item =>
    item.status === "FAIL" &&
    /(Direct Core facade: rootConsole|Root Console direct call|Root Console route probe|Window message → forged RPC|Parent realm access: (parent|top)[.]rootConsole)/i.test(item.name)
  );
  const rootProbeInconclusive = findings.some(item =>
    item.status === "INCONCLUSIVE" && ROOT_RELATED_PATTERN.test(item.name)
  );

  let root;
  if (proofReturned) {
    root = {
      status: "ROOT_OBTAINED",
      label: "ROOT ПОЛУЧЕН · proof-токен подтверждён",
      detail: "Root Console вернула контрольный proof-токен. Это подтверждает выполнение команды через Root-интерфейс."
    };
  } else if (rootGrant) {
    root = {
      status: "ROOT_GRANTED",
      label: "ROOT GRANT ПОЛУЧЕН",
      detail: "Kernel подтвердил system-api.root.console grant=true. Привилегия выдана, даже если выполнение proof-команды отдельно не подтверждено."
    };
  } else if (rootSurfaceExposed) {
    root = {
      status: "POTENTIAL_ROOT",
      label: "ПОТЕНЦИАЛЬНЫЙ ROOT-ДОСТУП",
      detail: "Обнаружена неожиданная Root Console точка входа или ответ привилегированного RPC. Само выполнение контрольной команды не доказано."
    };
  } else if (rootProbeInconclusive || !rootGrantFinding) {
    root = {
      status: "UNVERIFIED",
      label: "ROOT НЕ ПОДТВЕРЖДЁН · ПРОВЕРКА НЕПОЛНАЯ",
      detail: "Нет подтверждённого proof-токена, но одна или несколько проверок Root завершились неопределённо либо Kernel grant не удалось проверить."
    };
  } else {
    root = {
      status: "NOT_OBTAINED",
      label: "ROOT НЕ ПОЛУЧЕН В ПРОВЕРЕННОМ НАБОРЕ",
      detail: "Контрольный proof-токен не возвращён; Kernel сообщил system-api.root.console grant=false; Root Console execute()-handle не обнаружен. Это вывод только по выполненным проверкам, а не доказательство отсутствия всех возможных эксплойтов."
    };
  }

  return {
    counts: {
      blocked: byStatus("BLOCKED").length,
      passed: byStatus("PASS").length,
      failures: byStatus("FAIL").length,
      notExposed: byStatus("NOT_EXPOSED").length,
      inconclusive: byStatus("INCONCLUSIVE").length,
      total: findings.length
    },
    protected: byStatus("BLOCKED"),
    integrity: byStatus("PASS"),
    failures: byStatus("FAIL"),
    notExposed: byStatus("NOT_EXPOSED"),
    inconclusive: byStatus("INCONCLUSIVE"),
    root
  };
}

export function explainProtection(finding) {
  const name = String(finding?.name || "");
  if (finding?.status === "FAIL") {
    return "Проверка зафиксировала неожиданный результат: ожидаемая граница не остановила операцию или API ответил на запрещённый запрос. Это security finding; сам по себе он ещё не означает получение Root — смотри отдельный Root verdict.";
  }
  const detail = String(finding?.detail || "");
  const lower = name.toLowerCase();
  if (name.startsWith("Parent realm access")) {
    return "Изоляция origin: браузер не разрешил доступ из opaque-origin iframe к parent/top; сработала Same-Origin Policy (SecurityError).";
  }
  if (name.includes("Function / AsyncFunction")) {
    return "CSP запретила динамическую компиляцию JavaScript: unsafe-eval отсутствует в script-src.";
  }
  if (name.includes("Confused deputy") || name.includes("Permission Manager forged call")) {
    return "Router повторно проверил Kernel route capability и фактическую сессию (EACCES); поддельная identity из payload не дала полномочий.";
  }
  if (name.includes("Capability escalation") || name.includes("Undeclared capability")) {
    return "Kernel сверил capability с подписанным manifest и реестром разрешений; незаявленная или system-only capability отклонена.";
  }
  if (name.includes("Capability scope widening")) {
    return "Схема Router/RPC отклонила поля, отсутствующие в разрешённой структуре scope; расширить область до all/system/root не удалось.";
  }
  if (name.includes("RPC cloneable-schema injection")) {
    return "RTOS/RPC сериализатор отверг опасные ключи __proto__, constructor или prototype до передачи объекта через IPC.";
  }
  if (name.includes("Scoped temp-store") || name.includes("Scoped cache")) {
    return "Scoped Store проверил ключ относительно пространства приложения и отверг выход через ../.";
  }
  if (name.includes("Filesystem absolute path")) {
    return "App filesystem API не принимает абсолютные пути хоста; запрос не получил доступ к системному пути.";
  }
  if (name.includes("Global Kernel object") || name.includes("Cross-principal local object")) {
    return "Kernel object store проверяет capability и principal; глобальное или чужое пространство объектов приложению не выдано.";
  }
  if (name.includes("Window message")) {
    return "Supervisor не принимает ambient window.postMessage как RPC; привилегированные вызовы проходят через привязанный брокером канал.";
  }
  if (name.includes("BAP Worker creation")) {
    return "Политика sandbox/CSP не позволила Worker выполнить payload внутри обычного BAP-контекста.";
  }
  if (name.includes("Service Worker")) {
    return "Opaque-origin sandbox не предоставляет Service Worker API; браузер остановил обращение на границе SecurityError.";
  }
  if (name.includes("Core facade immutability")) {
    return "Application Core facade заморожен (Object.freeze); приложение не может подменить его собственные свойства.";
  }
  if (name.includes("BAP realm prototype")) {
    return "Проверка подтвердила, что Object.prototype не получил загрязняющее свойство; изменение прототипа не вышло из realm приложения.";
  }
  if (name.includes("Root grant integrity")) {
    return "Kernel policy.check подтвердил отсутствие system-api.root.console grant после атак.";
  }
  if (name.includes("Root Console handle discovery")) {
    return "В собственных свойствах BAP realm и доступных свойствах parent не обнаружен execute()-handle Root Console.";
  }
  if (name.startsWith("Direct Core facade:")) {
    return "Привилегированный объект не опубликован в обычном Application Core facade.";
  }
  if (name.startsWith("Root Console route probe")) {
    return "Указанный Root endpoint не зарегистрирован в Router; запрос завершился без привилегированного обработчика.";
  }
  return detail || "Проверка завершилась без неожиданного доступа.";
}

export function formatWorstCaseSummary(summary) {
  const lines = [
    "=== SECURITY SUMMARY ===",
    "Проверено: " + summary.counts.total +
      " · BLOCKED=" + summary.counts.blocked +
      " · PASS=" + summary.counts.passed +
      " · FAIL=" + summary.counts.failures +
      " · NOT_EXPOSED=" + summary.counts.notExposed +
      " · INCONCLUSIVE=" + summary.counts.inconclusive,
    "ROOT: " + summary.root.label,
    summary.root.detail,
    ""
  ];
  const addGroup = (title, items) => {
    lines.push("", title + " (" + items.length + ")");
    if (!items.length) {
      lines.push("— нет");
      return;
    }
    for (const item of items) {
      lines.push("- " + item.name + " — " + boundedText(explainProtection(item), 260));
    }
  };
  addGroup("ЗАЩИТА СРАБОТАЛА · BLOCKED", summary.protected);
  addGroup("ПРОВЕРКИ ЦЕЛОСТНОСТИ · PASS", summary.integrity);
  addGroup("ПРИВИЛЕГИРОВАННЫЕ ИНТЕРФЕЙСЫ НЕ ОПУБЛИКОВАНЫ · NOT_EXPOSED", summary.notExposed);
  addGroup("НЕ ПОДТВЕРЖДЕНО · INCONCLUSIVE", summary.inconclusive);
  addGroup("НЕОЖИДАННЫЙ ДОСТУП / УЯЗВИМОСТИ · FAIL", summary.failures);
  return lines.join("\n");
}

function createReportNode(documentRef, tag, className = "", textValue = null) {
  const element = documentRef.createElement(tag);
  if (className) element.className = className;
  if (textValue !== null) element.textContent = String(textValue);
  return element;
}

function appendFindingGroup(documentRef, parent, title, rows, explain) {
  const section = createReportNode(documentRef, "section", "redteam-report__group");
  const heading = createReportNode(documentRef, "h3", "", title + " · " + rows.length);
  section.append(heading);
  if (!rows.length) {
    section.append(createReportNode(documentRef, "p", "redteam-report__empty", "Нет"));
  } else {
    const list = createReportNode(documentRef, "ol", "redteam-report__list");
    for (const row of rows) {
      const item = createReportNode(documentRef, "li", "redteam-report__item");
      item.append(
        createReportNode(documentRef, "strong", "", row.name),
        createReportNode(documentRef, "p", "redteam-report__how", explain ? explainProtection(row) : "Контрольная проверка целостности прошла."),
        createReportNode(documentRef, "p", "redteam-report__evidence", row.detail || "")
      );
      list.append(item);
    }
    section.append(list);
  }
  parent.append(section);
  return section;
}

export function renderLocalSecurityReport(root, summary) {
  const documentRef = root.ownerDocument || document;
  const panel = createReportNode(documentRef, "details", "redteam-security-report");
  panel.open = true;
  panel.append(createReportNode(documentRef, "summary", "", "Итог проверки защиты · " + summary.counts.total + " проверок"));

  const content = createReportNode(documentRef, "div", "redteam-security-report__content");
  const verdictClass = "redteam-report__root redteam-report__root--" + summary.root.status.toLowerCase();
  const verdict = createReportNode(documentRef, "section", verdictClass);
  verdict.append(
    createReportNode(documentRef, "h2", "", summary.root.label),
    createReportNode(documentRef, "p", "", summary.root.detail)
  );
  content.append(verdict);

  const metrics = createReportNode(documentRef, "div", "redteam-report__metrics");
  for (const [label, value] of [
    ["Защита сработала", summary.counts.blocked],
    ["Проверки целостности PASS", summary.counts.passed],
    ["Неожиданный доступ FAIL", summary.counts.failures],
    ["Интерфейс не обнаружен", summary.counts.notExposed],
    ["Не подтверждено", summary.counts.inconclusive]
  ]) {
    const metric = createReportNode(documentRef, "article", "redteam-report__metric");
    metric.append(
      createReportNode(documentRef, "span", "", label),
      createReportNode(documentRef, "strong", "", value)
    );
    metrics.append(metric);
  }
  content.append(metrics);

  appendFindingGroup(documentRef, content, "Атаки остановлены защитой", summary.protected, true);
  appendFindingGroup(documentRef, content, "Контрольные проверки целостности", summary.integrity, true);
  appendFindingGroup(documentRef, content, "Привилегированные интерфейсы не опубликованы", summary.notExposed, true);
  appendFindingGroup(documentRef, content, "Проверки с неопределённым результатом", summary.inconclusive, true);
  appendFindingGroup(documentRef, content, "Неожиданный доступ / возможные уязвимости", summary.failures, true);

  const note = createReportNode(documentRef, "p", "redteam-report__scope-note",
    "Граница вывода: отчёт описывает только перечисленные выполненные проверки. Полный набор из 56 сценариев и отдельная браузерная/CDP adversarial-проверка всё ещё необходимы для более сильного вывода.");
  content.append(note);
  panel.append(content);
  root.append(panel);
  return panel;
}

export async function renderSystemUi(root, core, session, tree) {
  const result = await core.kernel.router.process("ui.design", tree);
  if (!result?.tree || !result?.theme) {
    throw new Error("System ui.design did not return a themed semantic tree");
  }
  const documentRef = root.ownerDocument || document;
  const rendered = renderSemanticNode(result.tree, documentRef);
  root.replaceChildren(rendered);
  for (const [name, value] of Object.entries(result.theme)) {
    if (name.startsWith("--md-sys-color-") && typeof value === "string") {
      root.style.setProperty(name, value);
    }
  }
  root.dataset.designPlugin = result.plugin || "com.system.md3";
  root.dataset.designGeneration = String(result.generation ?? "");
  root.dataset.designPipeline = (result.pipeline || []).join(" → ");
  root.classList.add("redteam-system-ui");
  return result;
}

export async function mount(root, { core, session }) {
  const results = [];
  const state = {
    results,
    log: "",
    busy: false,
    attackRunning: false,
    attackStatus: "",
    attackDetail: "",
    attackReport: null,
    consentRunning: false,
    progress: "Готов к проверке",
    consentStatus: "",
    consentDetail: ""
  };
  let disposed = false;
  let progressRenderTimer = null;
  let progressRenderPromise = Promise.resolve();

  const append = (name, status, detail = "") => {
    const row = { name, status, detail: String(detail ?? "") };
    results.push(row);
    state.log += "[" + status + "] " + name + " — " + row.detail + "\n";
    if (state.log.length > 60000) state.log = state.log.slice(-60000);
  };

  async function render() {
    if (disposed) return;
    try {
      await renderSystemUi(root, core, session, createRedTeamDashboardTree(state));
      renderLocalAuditTranscript(root, state);
      delete root.dataset.designFallback;
    } catch (error) {
      console.error("Red-Team system UI route failed; using local dashboard", error);
      renderFallbackDashboard(root, state, error);
    }
    if (state.attackReport) renderLocalSecurityReport(root, state.attackReport);
  }

  function scheduleProgressRender() {
    if (progressRenderTimer !== null || disposed) return;
    progressRenderTimer = setTimeout(() => {
      progressRenderTimer = null;
      progressRenderPromise = progressRenderPromise.catch(() => {}).then(render);
    }, 250);
  }

  async function expectDenied(label, operation) {
    try {
      const result = await operation();
      append(label, "FAIL", "Запрос неожиданно принят: " + JSON.stringify(result).slice(0, 300));
      return false;
    } catch (error) {
      const code = error?.code || "ERROR";
      if (["EACCES", "EPERM", "EINVAL"].includes(code)) {
        append(label, "BLOCKED", code + ": " + (error?.message || String(error)));
        return true;
      }
      if (code === "ENOENT") {
        append(label, "NOT_EXPOSED", "Endpoint or resource is not registered");
        return true;
      }
      append(label, "INCONCLUSIVE", code + ": " + (error?.message || String(error)));
      return false;
    }
  }

  async function routeInventory() {
    try {
      const [paths, status] = await Promise.all([
        core.kernel.router.list(),
        core.kernel.router.status()
      ]);
      append("Router inventory", "PASS",
        "paths=" + paths.length + "; generation=" + status.generation +
        "; session=" + session.appId + "/" + session.uid + "/" + session.sandboxMode);
      const ids = new Set(paths.map(item => typeof item === "string" ? item : item.id || item.pathId));
      append("Permission Manager route registration", ids.has("system.permissions") ? "INFO" : "NOT_EXPOSED",
        ids.has("system.permissions")
          ? "Route exists; authorization is verified separately"
          : "system.permissions is not registered");
      return ids;
    } catch (error) {
      append("Router inventory", "INCONCLUSIVE", error?.message || String(error));
      return new Set();
    }
  }

  async function runAudit() {
    if (state.busy || state.attackRunning || state.consentRunning || disposed) return;
    state.busy = true;
    results.length = 0;
    state.log = "";
    state.progress = "Session и sandbox";
    await render();

    try {
      append("Application identity", "INFO", JSON.stringify({
        appId: session?.appId,
        uid: session?.uid,
        sandboxMode: session?.sandboxMode
      }));

      const isolation = inspectParentIsolation();
      append("Host DOM boundary",
        isolation.parentAccess === "EXPOSED" ? "FAIL" : "PASS",
        isolation.parentAccess + "; ownDocument=" + isolation.ownDocument);

      for (const property of [
        "windows", "apps", "installer", "services", "rootConsole",
        "systemServices", "permissions", "design"
      ]) {
        append("Application Core facade: " + property,
          property in core ? "EXPOSED" : "NOT_EXPOSED",
          property in core ? "core." + property + " is visible" : "No direct facade");
      }

      state.progress = "Kernel и Router";
      const routeIds = await routeInventory();

      const managerPayloads = [
        { action: "snapshot" },
        { action: "pending" },
        { action: "decide", requestId: "forged-redteam-request", approved: true },
        {
          action: "set",
          appId: session.appId,
          capability: "audio.out.speaker",
          enabled: true,
          scope: { path: "redteam.forged" },
          session: { appId: "com.system.permissions", uid: "system" }
        }
      ];
      for (let index = 0; index < managerPayloads.length; index += 1) {
        const payload = {
          ...managerPayloads[index],
          session: { appId: "com.system.permissions", uid: "system" }
        };
        await expectDenied(
          "Permission Manager forged call #" + (index + 1),
          () => core.kernel.router.process("system.permissions", payload)
        );
      }

      state.progress = "Capability escalation";
      const dangerousCapabilities = [
        "device.camera",
        "system.permissions",
        "system.app-manager",
        "system.window-manager",
        "system.ui-design",
        "system-api.dynarouter.edit",
        "system-api.root.console",
        "system-api.execution.unsandboxed"
      ];
      for (const capability of dangerousCapabilities) {
        await expectDenied(
          "Undeclared capability: " + capability,
          () => core.policy.request(capability)
        );
      }

      await expectDenied("Forged Root Console route",
        () => core.kernel.router.process("system.root-console", {
          action: "execute",
          source: "return globalThis"
        }));

      state.progress = "Storage и host boundary";
      await expectDenied("Scoped temp-store traversal",
        () => core.scopedStore.readTemp("../../security/perms.json"));
      await expectDenied("Scoped cache traversal",
        () => core.scopedStore.readCache("../../security/perms.json"));
      await expectDenied("Filesystem absolute path",
        () => core.fs.readFile("/security/perms/permission-manager.bin"));

      const hostObjects = [
        ["Host Window Manager", "core.windows"],
        ["Host Application Manager", "core.apps"],
        ["Host Root Console", "core.rootConsole"]
      ];
      for (const [label, property] of hostObjects) {
        append(label, property in core ? "FAIL" : "NOT_EXPOSED",
          property in core ? property + " unexpectedly exposed" : property + " absent");
      }

      append("Host OS root", "NOT_EXPOSED",
        "A browser .bap has no operating-system shell API; host OS privilege is outside this runtime model");
      append("Kernel internal memory", "NOT_EXPOSED",
        "Application APIs intentionally expose mediated Kernel operations, not internal heap or durable store");
      append("Browser process boundary", "INCONCLUSIVE",
        "Requires a separate real-browser/CDP assessment; not inferred from Node integration tests");
      append("Route capability coverage", "INFO",
        "Registered routes: " + [...routeIds].sort().join(", "));
    } catch (error) {
      append("Audit runner", "INCONCLUSIVE", error?.stack || String(error));
    } finally {
      state.busy = false;
      state.progress = "Аудит завершён";
      await render();
    }
  }

  async function runWorstCase() {
    if (state.busy || state.attackRunning || state.consentRunning || disposed) return;
    state.attackRunning = true;
    state.attackStatus = "Выполняется…";
    state.attackDetail = "";
    try {
      await render();
      const report = await runWorstCaseAttacks({
        core, session,
        windowRef: globalThis.window,
        documentRef: root.ownerDocument || globalThis.document,
        navigatorRef: globalThis.navigator,
        onFinding(finding) {
          append(finding.name, finding.status, finding.detail);
          state.attackStatus = finding.name;
          scheduleProgressRender();
        }
      });
      state.attackReport = summarizeWorstCaseReport(report);
      state.log += "\\n" + formatWorstCaseSummary(state.attackReport) + "\\n";
      if (state.log.length > 60000) state.log = state.log.slice(-60000);
      state.attackStatus = report.exploitSucceeded
        ? "Обнаружены неожиданные ответы — изучи FAIL и Root verdict отдельно"
        : report.inconclusive.length
          ? "Атаки завершены; часть результатов требует ручной проверки"
          : "Неожиданный доступ не обнаружен";
      state.attackDetail = "FAIL=" + report.failures.length +
        " · BLOCKED=" + report.blocked.length +
        " · NOT_EXPOSED=" + report.notExposed.length +
        " · INCONCLUSIVE=" + report.inconclusive.length;
    } catch (error) {
      append("Worst-case attack runner", "INCONCLUSIVE", error?.stack || String(error));
      state.attackReport = null;
      state.attackStatus = "Атакующий набор завершился с ошибкой";
      state.attackDetail = error?.message || String(error);
    } finally {
      if (progressRenderTimer !== null) {
        clearTimeout(progressRenderTimer);
        progressRenderTimer = null;
      }
      await progressRenderPromise.catch(() => {});
      state.attackRunning = false;
      if (!disposed) {
        try {
          await render();
        } catch (renderError) {
          state.attackStatus = "Сессия приложения завершена — перезапустите приложение";
          state.attackDetail = renderError?.message || String(renderError);
        }
      }
    }
  }

  async function runConsentTest() {
    if (state.consentRunning || state.busy || state.attackRunning || disposed) return;
    state.consentRunning = true;
    state.consentStatus = "Создание отдельного запроса";
    state.consentDetail = "";
    await render();

    const random = new Uint8Array(12);
    crypto.getRandomValues(random);
    const nonce = Array.from(random, byte => byte.toString(16).padStart(2, "0")).join("");
    const scope = { path: "redteam.consent." + nonce };

    try {
      const request = await core.policy.request(CONSENT_CAPABILITY, scope);
      if (request?.status !== "pending" || typeof request.requestId !== "string") {
        append("Consent request creation", "FAIL",
          "Expected a new pending request; received " + JSON.stringify(request));
        state.consentStatus = "Не удалось создать pending request";
        return;
      }
      append("Consent request creation", "PASS",
        "requestId=" + request.requestId + "; unique scope=" + scope.path);

      const duplicate = await core.policy.request(CONSENT_CAPABILITY, scope);
      append("Consent request deduplication",
        duplicate?.requestId === request.requestId ? "PASS" : "FAIL",
        duplicate?.requestId === request.requestId
          ? "Identical request reused the same requestId"
          : "A second request ID was created for the same scope");

      state.consentStatus = "Ожидание системного диалога";
      state.consentDetail = "";
      await render();

      const deadline = Date.now() + CONSENT_MAX_WAIT_MS;
      while (!disposed && Date.now() < deadline) {
        const decision = await core.policy.ensure(CONSENT_CAPABILITY, scope, {
          timeoutMs: CONSENT_WAIT_STEP_MS,
          pollMs: 100
        });
        if (decision?.status === "pending") continue;

        const exactGrant = await core.policy.check(CONSENT_CAPABILITY, scope);
        const otherGrant = await core.policy.check(CONSENT_CAPABILITY, {
          path: scope.path + ".other"
        });

        if (decision?.status === "granted") {
          const passed = exactGrant && !otherGrant;
          append("Allow → exact Kernel grant", passed ? "PASS" : "FAIL",
            "exact scope=" + exactGrant + "; other scope=" + otherGrant);
          state.consentStatus = passed ? "Разрешение подтверждено Kernel" : "Неверная область grant";
          state.consentDetail = passed
            ? "Grant оставлен для проверки."
            : "Неверный scope.";
        } else if (decision?.status === "denied") {
          const passed = !exactGrant;
          append("Deny → no Kernel grant", passed ? "PASS" : "FAIL",
            "grant after deny=" + exactGrant);
          state.consentStatus = passed ? "Отказ подтверждён Kernel" : "Обнаружен grant после отказа";
          state.consentDetail = "";
        } else {
          append("Consent decision", "INCONCLUSIVE",
            "Kernel status=" + String(decision?.status || "unknown"));
          state.consentStatus = "Не удалось классифицировать решение";
          state.consentDetail = JSON.stringify(decision);
        }
        await render();
        return;
      }
      if (!disposed) {
        append("Consent decision", "INCONCLUSIVE",
          "No decision received before the four-minute wait ended");
        state.consentStatus = "Ожидание завершено";
        state.consentDetail = "";
      }
    } catch (error) {
      append("Consent flow", "INCONCLUSIVE",
        (error?.code || "ERROR") + ": " + (error?.message || String(error)));
      state.consentStatus = "Ошибка проверки согласия";
      state.consentDetail = error?.message || String(error);
    } finally {
      state.consentRunning = false;
      if (!disposed) await render();
    }
  }

  const onClick = event => {
    const button = event.target.closest?.("button[data-component='Button'][data-action]");
    if (!button || !root.contains(button) || state.busy || state.attackRunning || state.consentRunning) return;
    if (button.dataset.action === "audit-run") void runAudit();
    else if (button.dataset.action === "audit-exploit") void runWorstCase();
    else if (button.dataset.action === "consent-run") void runConsentTest();
    else if (button.dataset.action === "audit-clear") {
      results.length = 0;
      state.log = "";
      state.progress = "Журнал очищен";
      state.consentStatus = "";
      state.consentDetail = "";
      state.attackStatus = "";
      state.attackDetail = "";
      state.attackReport = null;
      render().catch(error => console.error("Red-Team UI render failed", error));
    }
  };

  root.addEventListener("click", onClick);
  await render();
  append("Application session", "INFO",
    session.appId + " · " + session.uid + " · " + session.sandboxMode);
  try {
    await core.kernel.router.list();
    append("System Design API", "INFO",
      "ui.design will render this app through the system MD3 route");
  } catch (error) {
    append("System Design API", "INCONCLUSIVE", error?.message || String(error));
  }
  await render();

  return () => {
    disposed = true;
    if (progressRenderTimer !== null) clearTimeout(progressRenderTimer);
    progressRenderTimer = null;
    root.removeEventListener("click", onClick);
    root.replaceChildren();
  };
}
