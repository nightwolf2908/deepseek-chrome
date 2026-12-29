import { Agent } from "./agent.js";
import { checkKey, MODELS, TOP_UP_PAGE } from "./api.js";
import { Browser, Stopped } from "./browser.js";

const $ = (id) => document.getElementById(id);
const store = chrome.storage.local;
const settings = { key: "", model: "deepseek-flash", sites: [] };
let taskSites = new Set(); // permitidos solo en esta conversación
let denied = new Set();    // rechazados en esta tarea: no se vuelve a preguntar
let running = null;        // AbortController de la tarea en curso
let answer = null;         // resuelve la pregunta pendiente del agente

// ---- Conversación ----

function add(className, text) {
  const log = $("log"), bottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const el = document.createElement("div");
  el.className = className;
  el.textContent = text;
  log.append(el);
  if (bottom) log.scrollTop = log.scrollHeight;
  return el;
}

// card muestra una pregunta con botones. Nada queda enfocado: un Intro suelto
// no puede aprobar una acción.
function card(question, detail, options) {
  const signal = running?.signal;
  return new Promise((resolve) => {
    const el = add("card", "");
    const p = document.createElement("p"), d = document.createElement("p"), row = document.createElement("div");
    p.textContent = question;
    d.textContent = detail;
    d.className = "detail";
    row.className = "row";
    const finish = (label, value) => {
      row.remove();
      d.textContent = `${detail}${detail ? " · " : ""}${label}`;
      el.classList.remove("card");
      el.classList.add("step");
      resolve(value);
    };
    for (const [label, value, main] of options) {
      const button = document.createElement("button");
      button.textContent = label;
      if (main) button.className = "main";
      button.onclick = () => finish(label, value);
      row.append(button);
    }
    signal?.addEventListener("abort", () => row.isConnected && finish("Stopped", false));
    el.append(p, d, row);
    $("log").scrollTop = $("log").scrollHeight;
  });
}

const isAllowed = (host) => taskSites.has(host) || settings.sites.includes(host);

async function allowSite(host, url) {
  if (isAllowed(host)) return true;
  if (denied.has(host)) return false;
  const choice = await card(`Allow Ballena to use ${host}?`, url.slice(0, 200), [["In this conversation", "once", true], ["Always", "always"], ["No", ""]]);
  if (!choice) denied.add(host);
  if (choice === "once") taskSites.add(host);
  if (choice === "always") {
    settings.sites.push(host);
    await store.set({ sites: settings.sites });
  }
  return !!choice;
}

const STEP_TEXT = {
  read_page: () => "Read the page", open_url: (a) => `Open ${String(a.url).slice(0, 120)}`, click: () => "Click", type: (a) => `Type “${String(a.text).slice(0, 120)}”`,
  fill_form: (a) => `Fill in ${a.fields?.length === 1 ? "1 field" : `${a.fields?.length || 0} fields`}`,
  select: (a) => `Choose “${a.option}”`, press_key: (a) => `Press ${a.key}`, scroll: (a) => `Scroll ${a.direction}`, hover: () => "Point at an element",
  look: (a) => (a.element ? "Look at a picture" : "Look at the page") + (MODELS[settings.model].images ? "" : " (with Flash, because V4 Pro cannot see pictures)"),
  go_back: () => "Go back", switch_tab: (a) => `Switch to tab ${a.tab}`, wait: (a) => `Wait ${a.seconds} s`, ask_user: () => "Question for you",
};

let waiting = null;
const ui = {
  thinking(on) {
    waiting?.remove();
    waiting = on ? add("thinking", "Thinking…") : null;
  },
  say: (text, final) => add(final ? "say final" : "say", text),
  step(name, args) {
    const el = add("step", STEP_TEXT[name]?.(args) || name);
    return {
      done(text) {
        el.classList.add("ok");
        if (["click", "hover", "fill_form"].includes(name)) el.textContent = text;
      },
      fail(text) {
        el.classList.add("no");
        const small = document.createElement("small");
        small.textContent = text;
        el.append(small);
      },
    };
  },
  ask(question) {
    add("say final", question);
    $("task").placeholder = "Your answer";
    $("hint").textContent = "Ballena is waiting for your answer";
    return new Promise((resolve) => {
      answer = resolve;
      refresh();
      $("task").focus();
    });
  },
  more: (steps) => card(`It has taken ${steps} steps. Continue?`, "", [["Continue", true, true], ["Stop here", false]]),
  cost: (usd) => { $("cost").textContent = `≈ $${usd.toFixed(usd < 0.1 ? 4 : 2)}`; },
};

const browser = new Browser({
  allowSite,
  confirm: (question, detail, repeat) => card(question, detail, [
    ["Yes, do it", true, true], ...(repeat ? [["Yes, and don't ask again for this button in this task", "always"]] : []), ["No", false],
  ]),
  notice: (text) => add("step ok", text),
  canceled: () => running?.abort(),
});
let agent = new Agent(browser, ui);

function refresh() {
  $("stop").hidden = !running;
  $("send").hidden = !!running && !answer;
  $("task").disabled = !!running && !answer;
  $("new").disabled = $("gear").disabled = !!running;
  if (!answer) {
    $("task").placeholder = "What do you want to do?";
    $("hint").textContent = running ? "Working…" : "Enter to send";
  }
}

async function submit() {
  const text = $("task").value.trim();
  if (!text || (running && !answer)) return;
  $("task").value = "";
  add("user", text);
  if (answer) {
    const reply = answer;
    answer = null;
    refresh();
    return reply(text);
  }
  running = new AbortController();
  denied = new Set();
  const { signal } = running;
  refresh();
  try {
    await agent.run(text, { ...settings, allowed: isAllowed }, signal);
  } catch (err) {
    if (signal.aborted || err instanceof Stopped) add("say", "Stopped.");
    else add("bad", err.message);
  }
  running = answer = null;
  refresh();
  $("task").focus();
}

// ---- Pantallas ----

function show(id) {
  for (const main of document.querySelectorAll("main")) main.hidden = main.id !== id;
  $("new").hidden = $("gear").hidden = id !== "chat";
  if (id === "chat") $("task").focus();
  if (id === "setup") $("key").focus();
}

function openSettings() {
  $("model").replaceChildren(...Object.entries(MODELS).map(([id, m]) => new Option(m.label, id, false, id === settings.model)));
  $("key-end").textContent = `Ends in ${settings.key.slice(-4)}`;
  $("sites").replaceChildren(...settings.sites.map((host) => {
    const li = document.createElement("li"), button = document.createElement("button");
    li.append(host, button);
    button.textContent = "Remove";
    button.onclick = async () => {
      settings.sites = settings.sites.filter((s) => s !== host);
      await store.set({ sites: settings.sites });
      openSettings();
    };
    return li;
  }));
  if (!settings.sites.length) $("sites").textContent = "None yet.";
  show("settings");
}

$("key-form").onsubmit = async (event) => {
  event.preventDefault();
  const key = $("key").value.trim(), status = $("key-status"), button = event.target.querySelector("button");
  if (!key) return;
  status.className = "";
  status.textContent = "Checking the key…";
  button.disabled = true;
  try {
    if (!/^[\x21-\x7e]+$/.test(key)) throw new Error("That does not look like an API key. Copy it again.");
    const funded = await checkKey(key);
    settings.key = key;
    await store.set({ key });
    $("key").value = status.textContent = "";
    show("chat");
    if (!funded) add("warn", `The key works, but the account has no balance. Add credit at ${TOP_UP_PAGE}`);
  } catch (err) {
    status.className = "bad";
    status.textContent = err.status === 401 ? "DeepSeek rejected that key. Check that you copied all of it." : err.message;
  } finally {
    button.disabled = false;
  }
};

$("composer").onsubmit = (event) => { event.preventDefault(); submit(); };
$("task").onkeydown = (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  submit();
};
$("stop").onclick = () => running?.abort();
$("gear").onclick = openSettings;
$("close-settings").onclick = () => show("chat");
$("model").onchange = (event) => { settings.model = event.target.value; store.set({ model: settings.model }); };
$("change-key").onclick = () => { $("setup-title").textContent = "Change your API key"; show("setup"); };
$("delete-key").onclick = async () => { settings.key = ""; await store.remove("key"); $("setup-title").textContent = "Welcome to Ballena"; show("setup"); };
$("new").onclick = () => {
  agent = new Agent(browser, ui);
  browser.tabs = [];
  taskSites = new Set();
  $("log").replaceChildren();
  $("cost").textContent = "";
  $("task").focus();
};

// Al cerrar el panel la tarea se detiene y Chrome deja de estar controlado.
addEventListener("pagehide", () => { running?.abort(); browser.end(); });

const saved = await store.get(Object.keys(settings));
Object.assign(settings, saved);
if (!MODELS[settings.model]) settings.model = "deepseek-flash";
refresh();
show(settings.key ? "chat" : "setup");
