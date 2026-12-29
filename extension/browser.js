// Maneja las pestañas de una tarea con el depurador de Chrome, que permite
// clics y teclas reales. No toca ninguna otra pestaña.

const PAGE_LIMIT = 24000; // caracteres de página por paso
const PICTURE_SIDE = 1400; // píxeles: DeepSeek reduce las imágenes más grandes
const KEYS = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Escape: { code: "Escape", keyCode: 27 },
  Tab: { code: "Tab", keyCode: 9 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
};
export const keyNames = Object.keys(KEYS);

export class Stopped extends Error {}

const isWeb = (url) => /^https?:\/\//.test(url || "");
export const hostOf = (url) => (isWeb(url) ? new URL(url).host : "");

export class Browser {
  // hooks: allowSite(host, url), confirm(question, detail, repeat), notice(text), canceled()
  constructor(hooks) {
    this.hooks = hooks;
    this.tabs = [];
    this.owned = new Set(); // pestañas que abrió la tarea
    this.current = 0;
    this.attached = new Set();
    this.next = 1;
    this.acted = 0; // última acción que pudo abrir una pestaña
    this.trusted = new Set(); // botones aprobados para toda la tarea
    this.signal = null;
    this.source = null;
    this.onEvent = (source, method, params) => this.attached.has(source.tabId) && method === "Page.javascriptDialogOpening" && this.dialog(source, params);
    this.onDetach = (source, reason) => {
      if (this.attached.delete(source.tabId) && reason === "canceled_by_user") hooks.canceled();
    };
    this.onCreated = (tab) => {
      // Solo las que abre una acción del agente, no las que abra el usuario.
      const url = tab.pendingUrl || tab.url || "";
      if (!this.signal || !this.tabs.includes(tab.openerTabId) || Date.now() - this.acted > 5000 || url.startsWith("chrome:")) return;
      this.tabs.push(tab.id);
      this.owned.add(tab.id);
      this.current = tab.id;
    };
    this.onRemoved = (id) => {
      this.tabs = this.tabs.filter((t) => t !== id);
      this.owned.delete(id);
      if (this.current === id) this.current = this.tabs.at(-1) || 0;
    };
    chrome.debugger.onEvent.addListener(this.onEvent);
    chrome.debugger.onDetach.addListener(this.onDetach);
    chrome.tabs.onCreated.addListener(this.onCreated);
    chrome.tabs.onRemoved.addListener(this.onRemoved);
  }

  // begin empieza una tarea en la pestaña que ve el usuario.
  async begin(signal) {
    this.signal = signal;
    this.trusted.clear();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && !this.tabs.includes(tab.id)) this.tabs.push(tab.id);
    if (tab) this.current = tab.id;
    return tab;
  }

  // end suelta las pestañas: desaparece el aviso de depuración.
  async end() {
    this.signal = null;
    const attached = [...this.attached];
    this.attached.clear();
    await Promise.all(attached.map((tabId) => chrome.debugger.detach({ tabId }).catch(() => {})));
  }

  // ---- Órdenes ----

  // wait limita cualquier espera y la corta al detener la tarea.
  wait(promise, ms = 20000) {
    const signal = this.signal;
    return new Promise((resolve, reject) => {
      const stop = () => reject(new Stopped());
      if (!signal || signal.aborted) return stop();
      const timer = setTimeout(() => reject(new Error("The page took too long to respond.")), ms);
      signal.addEventListener("abort", stop, { once: true });
      promise.then(resolve, reject).finally(() => { clearTimeout(timer); signal.removeEventListener("abort", stop); });
    });
  }

  sleep(ms) { return this.wait(new Promise((r) => setTimeout(r, ms)), ms + 5000); }

  async tab() {
    const tab = this.current && await chrome.tabs.get(this.current).catch(() => null);
    if (!tab) throw new Error("There is no open tab. Use open_url.");
    return tab;
  }

  async command(method, params = {}, ms) {
    const tabId = this.current;
    if (!this.attached.has(tabId)) {
      await this.wait(chrome.debugger.attach({ tabId }, "1.3"));
      this.attached.add(tabId);
      await this.wait(chrome.debugger.sendCommand({ tabId }, "Page.enable"));
      // La página responde igual aunque el usuario mire el panel u otra pestaña.
      await this.wait(chrome.debugger.sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true }));
    }
    return this.wait(chrome.debugger.sendCommand({ tabId }, method, params), ms);
  }

  // page ejecuta una función de page.js en el mundo aislado.
  async page(name, ...args) {
    this.source ||= await (await fetch(chrome.runtime.getURL("page.js"))).text();
    const { frameTree } = await this.command("Page.getFrameTree");
    const { executionContextId: contextId } = await this.command("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "ballena" });
    const run = async (expression) => {
      const { result, exceptionDetails } = await this.command("Runtime.evaluate", { expression, contextId, awaitPromise: true, returnByValue: true }, 60000);
      if (exceptionDetails) throw new Error("The page could not be read: " + (exceptionDetails.exception?.description || exceptionDetails.text).split("\n")[0]);
      return result.value;
    };
    if (!await run("!!globalThis.ballena")) await run(this.source);
    return run(`ballena.start(${this.next}); ballena.${name}(${args.map((a) => JSON.stringify(a ?? null)).join(",")})`);
  }

  // use es page, pero convierte { error } en un fallo.
  async use(name, ...args) {
    const result = await this.page(name, ...args);
    if (result?.error) throw new Error(result.error);
    return result;
  }

  // allowed pide permiso antes de leer o tocar un sitio nuevo.
  async allowed() {
    const { url } = await this.tab();
    if (!isWeb(url)) throw new Error("This tab is a browser page that cannot be read. Use open_url to go to a website.");
    if (!await this.wait(this.hooks.allowSite(hostOf(url), url), 2 ** 31 - 1)) throw new Error(`The user did not allow access to ${hostOf(url)}. Do not try again; continue without it or ask what to do.`);
    return hostOf(url);
  }

  // ready espera a que cargue la página después de una acción.
  async ready() {
    await this.sleep(250);
    for (let i = 0; i < 60 && (await this.tab()).status !== "complete"; i++) await this.sleep(200);
    if (isWeb((await this.tab()).url)) await this.page("settle").catch((err) => { if (err instanceof Stopped) throw err; });
  }

  // read devuelve la página como texto para el modelo.
  async read() {
    for (let tries = 0; ; tries++) {
      await this.ready();
      const host = await this.allowed();
      let page;
      try {
        page = await this.page("snapshot", PAGE_LIMIT);
      } catch (err) {
        if (err instanceof Stopped || tries >= 3) throw err;
        continue; // navegó mientras se leía
      }
      if (page.url.startsWith("chrome-error:")) throw new Error("The page did not load. The address may be wrong, or the site may be down.");
      if (page.host !== host) {
        if (tries >= 3) throw new Error("The page keeps changing to another site.");
        continue; // cambió de sitio: hay que volver a pedir permiso
      }
      this.next = Math.max(this.next, page.next);
      return this.format(page);
    }
  }

  async format(page) {
    const head = [`URL: ${page.url.slice(0, 300)}`, `Title: ${page.title}`];
    if (this.tabs.length > 1) {
      const tabs = await Promise.all(this.tabs.map((id) => chrome.tabs.get(id).catch(() => null)));
      head.push("Tabs: " + tabs.map((t, i) => t && `${i + 1}. ${hostOf(t.url) || "browser page"}${t.id === this.current ? " (current)" : ""}`).filter(Boolean).join(", "));
    }
    if (page.above) head.push(`(${page.above} earlier lines not shown: scroll up)`);
    const foot = page.below ? `\n(${page.below} more lines not shown: scroll down)` : page.moreBelow ? "\n(The page continues below what is visible; scrolling may load more)" : "";
    return `${head.join("\n")}\n\n${page.text || "(The page has no text)"}${foot}`;
  }

  // ---- Acciones ----

  // sensitive pregunta si hace falta y dice si preguntó. Lo que el modelo marca
  // como importante se pregunta siempre, aunque el botón ya esté aprobado.
  async sensitive(question, { name, risk, repeat }, flagged) {
    if (!risk && !flagged) return false;
    const host = hostOf((await this.tab()).url), button = `${host} ${name}`;
    repeat = !!repeat && !flagged;
    if (repeat && this.trusted.has(button)) return false;
    const reason = risk || "the model marked this step as important";
    const choice = await this.wait(this.hooks.confirm(question, `${host} · ${reason}`, repeat), 2 ** 31 - 1);
    if (repeat && choice === "always") this.trusted.add(button);
    if (choice) return true;
    throw new Error("The user said no to this action. Do not try it another way; ask what to do or finish.");
  }

  async point(id) {
    const { x, y } = await this.use("locate", id);
    await this.command("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    return { x, y };
  }

  async press(id) {
    const { x, y } = await this.point(id);
    this.acted = Date.now();
    const mouse = { x, y, button: "left", clickCount: 1 };
    await this.command("Input.dispatchMouseEvent", { type: "mousePressed", buttons: 1, ...mouse });
    // Un cuadro de diálogo deja el clic en espera hasta que se responde.
    await this.command("Input.dispatchMouseEvent", { type: "mouseReleased", buttons: 0, ...mouse }, 2 ** 31 - 1);
  }

  async click(id, flagged) {
    await this.allowed();
    const before = await this.use("info", id);
    if (await this.sensitive(`Click “${before.name}”?`, before, flagged)) {
      // La página pudo cambiar mientras el usuario decidía.
      const after = await this.use("info", id);
      if (after.name !== before.name) throw new Error("The element changed while the user was deciding. Look at the page again.");
    }
    await this.press(id);
    return `Clicked “${before.name}”`;
  }

  // look captura la ventana o un elemento. Se tapa antes de salir de aquí.
  async look(id) {
    for (let tries = 0; tries < 4; tries++) {
      const host = await this.allowed();
      await this.use("view", id);
      await this.ready();
      const before = await this.use("view", id);
      const { data } = await this.command("Page.captureScreenshot", { format: "jpeg", quality: 90 });
      const after = await this.use("view", id);
      // Si algo se movió o cambió de sitio, lo tapado ya no coincide con la captura.
      if (after.host !== host || JSON.stringify(before) !== JSON.stringify(after)) continue;
      return { image: await this.crop(data, after), cut: after.cut };
    }
    throw new Error("The page keeps moving, so no picture could be taken.");
  }

  async crop(data, { windowWidth, rect, covers }) {
    const bitmap = await createImageBitmap(await (await fetch("data:image/jpeg;base64," + data)).blob());
    const real = bitmap.width / windowWidth, scale = Math.min(real, PICTURE_SIDE / Math.max(rect.width, rect.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(rect.width * scale)), Math.max(1, Math.round(rect.height * scale)));
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, rect.x * real, rect.y * real, rect.width * real, rect.height * real, 0, 0, canvas.width, canvas.height);
    for (const c of covers) ctx.fillRect((c.x - rect.x) * scale - 2, (c.y - rect.y) * scale - 2, c.width * scale + 4, c.height * scale + 4);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("The picture could not be prepared."));
      reader.readAsDataURL(blob);
    });
  }

  async hover(id) {
    await this.allowed();
    const { name } = await this.use("info", id);
    await this.point(id);
    return `Pointed at “${name}”`;
  }

  async type(id, text, enter, flagged) {
    await this.allowed();
    const field = await this.use("info", id);
    const locked = "That field is private (password, code or card). Never fill it: use ask_user so the user types it on the page.";
    if (field.secret) throw new Error(locked);
    // Si algo tapa el campo, aún se puede enfocar sin pulsarlo.
    if (!/date|time|month|week|color|slider/.test(field.kind)) await this.press(id).catch((err) => { if (err instanceof Stopped) throw err; });
    const state = await this.page("focusField", id, text);
    if (state.error) throw new Error(state.error === "PRIVATE" ? locked : state.error);
    if (!state.done) {
      if (text) await this.command("Input.insertText", { text });
      else if (!state.empty) await this.stroke("Backspace");
    }
    if (enter) await this.key("Enter", flagged);
    return `Typed in “${field.name}”` + (enter ? " and pressed Enter" : "");
  }

  // fill rellena varios campos con las mismas acciones y protecciones de uno.
  // Si alguno falla sigue con los demás, pero al final lo cuenta como fallo:
  // así no se pasa de página con respuestas sin poner.
  async fill(fields) {
    if (!Array.isArray(fields) || !fields.length) throw new Error("There are no fields to fill in.");
    const done = [], missing = [];
    for (const { element, value } of fields) {
      let name = `[${element}]`;
      try {
        await this.allowed();
        const field = await this.use("info", element);
        name = `“${field.name}”`;
        await this.set(element, field, String(value ?? ""));
        done.push(`${name}: ${String(value ?? "").slice(0, 80)}`);
      } catch (err) {
        if (err instanceof Stopped || /^The user (said no|did not allow)/.test(err.message)) throw err;
        missing.push({ name, reason: err.message });
      }
    }
    const filled = done.length ? `Filled in ${done.join(" · ")}` : "Nothing was filled in";
    if (!missing.length) return filled;
    throw Object.assign(new Error(`${filled}\nNot filled in: ${missing.map((m) => `${m.name}: ${m.reason}`).join("\n")}`), { brief: `${filled}. Not filled in: ${missing.map((m) => m.name).join(", ")}` });
  }

  async set(id, field, value) {
    if (field.kind === "dropdown") return this.select(id, value);
    if (/^(checkbox|radio button|switch)$/.test(field.kind)) {
      const wanted = /^(on|true|yes|checked)$/i.test(value);
      if (!wanted && !/^(off|false|no|unchecked)$/i.test(value)) throw new Error("Use on or off for this element.");
      if (field.on === wanted) return;
      await this.click(id);
      for (let i = 0; i < 5; i++) {
        if ((await this.use("info", id)).on === wanted) return;
        await this.sleep(100);
      }
      throw new Error("It was clicked, but it did not change.");
    }
    if (!field.field || field.kind === "button") throw new Error(`This is a ${field.kind}, not a simple field. Use click or type.`);
    await this.type(id, value);
  }

  async stroke(name) {
    this.acted = Date.now();
    const { key = name, code, keyCode, text } = KEYS[name];
    const event = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
    await this.command("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...event, ...(text && { text, unmodifiedText: text }) }, 2 ** 31 - 1);
    await this.command("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  }

  async key(name, flagged) {
    if (!KEYS[name]) throw new Error("Unknown key. Use one of: " + keyNames.join(", "));
    await this.allowed();
    if (name === "Enter" || name === "Space") {
      const focus = await this.page("focusInfo", name);
      await this.sensitive(`Press ${name} in “${focus.name}”?`, focus, flagged);
    }
    await this.stroke(name);
    return `Pressed ${name}`;
  }

  async select(id, option) {
    await this.allowed();
    const { name } = await this.use("choose", id, option);
    return `Chose “${name}”`;
  }

  async scroll(direction, id) {
    await this.allowed();
    const { moved } = await this.use("scroll", direction, id);
    return moved ? `Scrolled ${direction}` : `Could not scroll ${direction}: already at the end`;
  }

  async open(address) {
    let url;
    try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(address) && !/^[^/]+:\d+/.test(address) ? address : "https://" + address); } catch { throw new Error("That is not a valid address."); }
    if (!isWeb(url.href) || url.username || url.password) throw new Error("Only http and https addresses can be opened.");
    // Se pregunta antes de abrir: la propia dirección puede llevar datos.
    if (!await this.wait(this.hooks.allowSite(url.host, url.href), 2 ** 31 - 1)) throw new Error(`The user did not allow access to ${url.host}. Do not try again; continue without it or ask what to do.`);
    const tab = await this.tab().catch(() => null);
    if (tab && (this.owned.has(tab.id) || /^(chrome:\/\/new|about:blank)/.test(tab.url || tab.pendingUrl))) {
      this.owned.add(tab.id);
      await chrome.tabs.update(tab.id, { url: url.href });
    } else {
      // Lo que tenía abierto el usuario se queda como está.
      const created = await chrome.tabs.create({ url: url.href, active: !tab || tab.active, ...(tab && { windowId: tab.windowId, index: tab.index + 1 }) });
      this.tabs.push(created.id);
      this.owned.add(created.id);
      this.current = created.id;
    }
    return `Opened ${url.host}`;
  }

  async back() {
    await this.tab();
    await chrome.tabs.goBack(this.current).catch(() => { throw new Error("There is no previous page in this tab."); });
    return "Went back";
  }

  async switchTab(n) {
    const id = this.tabs[n - 1];
    if (!id) throw new Error("There is no tab with that number.");
    const { active } = await this.tab().catch(() => ({ active: false }));
    this.current = id;
    if (active) await chrome.tabs.update(id, { active: true });
    return `Switched to tab ${n}`;
  }

  // dialog responde a los cuadros alert, confirm y prompt de la página.
  async dialog(source, { type, message, url }) {
    let accept = type === "alert";
    if (accept) this.hooks.notice(`The page says: ${message.slice(0, 300)}`);
    else {
      const question = type === "beforeunload" ? "Leave this page? Changes may not be saved." : `The page asks: ${message.slice(0, 300)}`;
      accept = await this.wait(this.hooks.confirm(question, hostOf(url)), 2 ** 31 - 1).catch(() => false);
    }
    await chrome.debugger.sendCommand(source, "Page.handleJavaScriptDialog", { accept }).catch(() => {});
  }
}
