export async function mount(root, { core, session }) {
  let disposed = false;
  const capabilities = [
    ["audio.out.speaker", "Доступ к аудиовыходу"],
    ["fs.io.transform", "Трансформация файлового потока"]
  ];

  root.innerHTML = [
    '<section class="lab">',
    '<h2>Permission Lab</h2>',
    '<p>Запрос, выдача, проверка и отзыв разрешений</p>',
    '<div id="rows"></div><pre id="log"></pre>',
    '</section>'
  ].join("");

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
      title.textContent = label;
      const code = document.createElement("code");
      code.textContent = capability;
      const state = document.createElement("span");
      state.textContent = states[index] ? "ВЫДАНО" : "НЕ ВЫДАНО";
      box.append(title, code, state);

      const actions = [
        ["Запросить", async () => {
          const result = await core.policy.request(capability, scope);
          write("REQUEST " + capability + ": " + JSON.stringify(result));
        }],
        ["Проверить", async () => {
          const granted = await core.policy.check(capability, scope);
          write("CHECK " + capability + ": " + granted);
        }],
        ["Отозвать", async () => {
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

  await render();
  const timer = setInterval(() => {
    render().catch(error => write((error.code || "ERROR") + " " + error.message));
  }, 1500);

  return () => {
    disposed = true;
    clearInterval(timer);
    root.replaceChildren();
  };
}
