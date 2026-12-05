export async function mount(root, { core, session }) {
  let disposed = false;
  const t = key => core.i18n?.t?.(key) ?? key;
  const capabilities = [
    ["audio.out.speaker", "speaker"],
    ["fs.io.transform", "fileTransform"]
  ];

  root.innerHTML = [
    '<section class="lab">',
    '<h2></h2>',
    '<div id="rows"></div><pre id="log"></pre>',
    '</section>'
  ].join("");
  const heading = root.querySelector("h2");

  const rows = root.querySelector("#rows");
  const log = root.querySelector("#log");
  const write = message => {
    log.textContent = (new Date().toLocaleTimeString() + "  " + message + "\n" + log.textContent).slice(0, 10000);
  };

  async function render() {
    if (disposed) return;
    const states = await Promise.all(capabilities.map(async ([capability]) => {
      const scope = capability === "audio.out.speaker" ? { path: capability } : {};
      try {
        return await core.policy.check(capability, scope);
      } catch (error) {
        write("CHECK " + capability + ": " + (error.code || "ERROR") + " " + error.message);
        return false;
      }
    }));
    if (disposed) return;
    rows.replaceChildren();

    capabilities.forEach(([capability, label], index) => {
      const scope = capability === "audio.out.speaker" ? { path: capability } : {};
      const box = document.createElement("article");
      box.className = "item";
      const title = document.createElement("b");
      title.textContent = t(label);
      const code = document.createElement("code");
      code.textContent = capability;
      const state = document.createElement("span");
      state.textContent = states[index] ? t("granted") : t("notGranted");
      box.append(title, code, state);

      const actions = [
        [t("request"), async () => {
          const result = await core.policy.request(capability, scope);
          write("REQUEST " + capability + ": " + JSON.stringify(result));
        }],
        [t("check"), async () => {
          const granted = await core.policy.check(capability, scope);
          write("CHECK " + capability + ": " + granted);
        }],
        [t("revoke"), async () => {
          const result = await core.policy.revoke(capability);
          write("REVOKE " + capability + ": " + JSON.stringify(result));
        }]
      ];

      for (const [labelText, action] of actions) {
        const button = document.createElement("button");
        button.textContent = labelText;
        button.onclick = async () => {
          try {
            await action();
            await render();
          } catch (error) {
            write((error.code || "ERROR") + " " + error.message);
          }
        };
        box.append(button);
      }
      rows.append(box);
    });
  }

  function renderLocale() {
    heading.textContent = t("title");
    render().catch(error => write((error.code || "ERROR") + " " + error.message));
  }
  renderLocale();
  const unsubscribeLocale = core.i18n?.subscribe?.(renderLocale) || (() => {});
  const timer = setInterval(() => {
    render().catch(error => write((error.code || "ERROR") + " " + error.message));
  }, 1500);

  return () => {
    disposed = true;
    clearInterval(timer);
    unsubscribeLocale();
    root.replaceChildren();
  };
}
