// Prueba completa: abre un Chrome invisible con un perfil temporal, sin acceso
// a internet, con una tienda falsa y un DeepSeek simulado.
//   node tests/e2e.mjs [carpeta para las capturas]
// Las partes corren a la vez, cada una en su Chrome. PART=quiz hace solo una.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";

const PARTS = ["tienda", "acciones", "quiz", "imagenes", "formulario", "control"], part = process.env.PART;
if (!part) {
  const codes = await Promise.all(PARTS.map((name) => new Promise((resolve) => {
    let out = "";
    const child = spawn(process.execPath, process.argv.slice(1), { env: { ...process.env, PART: name }, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { out += data; });
    child.on("close", (code) => { console.log(`== ${name} ==\n${out}`); resolve(code); });
  })));
  process.exit(codes.some((code) => code !== 0) ? 1 : 0);
}
if (!PARTS.includes(part)) throw new Error("PART debe ser: " + PARTS.join(", "));

const here = import.meta.dirname, shots = process.argv[2];
const dir = mkdtempSync(path.join(os.tmpdir(), "ballena-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, name, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok   " : "FALLO"} ${name}${ok ? "" : " " + detail}`); };

// ---- Servidores ----

const answers = [], orders = [], asked = [], strange = [];
const site = http.createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (req.headers.authorization) strange.push("clave enviada a la tienda");
  if (req.url === "/comprar") { orders.push(req.method); return res.end("<title>Gracias</title><h1>Compra hecha</h1>"); }
  if (req.headers.host.startsWith("otro.") && req.url !== "/verde") return res.end("<title>Otro</title><h1>Contenido de otro sitio</h1>");
  if (req.url.startsWith("/quiz")) {
    // Cuatro preguntas: la 2 usa otro botón y la 4 entrega con "Next".
    const n = Number(req.url.split("/")[2] || 1), post = req.method === "POST";
    if (post) answers.push(n - 1);
    if (n > 4) return res.end("<title>Nota</title><h1>Test entregado</h1>");
    const button = { 2: "Check answer", 3: "Check answer" }[n] || "Next ❯";
    return res.end(`<title>Quiz</title><p>Question ${n} of 4:</p><form method="post" action="/quiz/${n + 1}">
      <label><input type="radio" name="r" value="1"> Send the form</label><label><input type="radio" name="r" value="2"> Otra</label>
      <input type="submit" value="${button}"></form>`);
  }
  if (req.url === "/forma") return res.end(`<title>Forma</title><form method="post" action="/comprar">
    <label>Nombre <input name="n" value="viejo"></label><label>Nota <textarea></textarea></label><label>Fecha <input type="date"></label>
    <label>País <select><option>México<option>Perú</select></label><label><input type="radio" name="r"> Rojo</label><label><input type="radio" name="r"> Azul</label>
    <label><input type="checkbox" checked> Boletín</label><label><input type="checkbox" checked> Avisos</label>
    <div role="radio" aria-checked="false" tabindex="0" onclick="setTimeout(() => this.setAttribute('aria-checked', 'true'), 150)">Opción moderna</div>
    <label>Tarjeta <input autocomplete="cc-number"></label><button type="button" onclick="document.title='Avanzó'">Next</button><button>Enviar</button></form>`);
  if (req.url === "/azul.svg") { res.setHeader("Content-Type", "image/svg+xml"); return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#00f"/></svg>`); }
  if (req.url === "/verde") return res.end(`<body style="background:#0f0">`);
  // Rojo y verde es lo que no puede salir en una captura.
  if (req.url === "/fotos") return res.end(`<title>Fotos</title><p>¿Qué color es?</p><input autocomplete="cc-number" value="4111" style="background:#f00;color:#f00;width:200px;height:60px;border:0">
    <iframe src="http://otro.test/verde" width="200" height="100"></iframe><div style="height:1500px"></div>
    <img src="/azul.svg"><img src="/azul.svg" alt="Un cuadro"><img src="/azul.svg" width="16" height="16"><button><img src="/azul.svg"></button><svg width="90" height="90"></svg>`);
  if (req.url === "/entrega") return res.end(`<title>Entrega</title><form method="post" action="/comprar"><button>Submit answers</button></form>`);
  if (req.url === "/tarjeta") return res.end(`<title>Pago</title><form method="post" action="/comprar"><input autocomplete="cc-number"><button>Next</button></form>`);
  if (req.url === "/larga") return res.end("<title>Larga</title>" + Array.from({ length: 3000 }, (_, i) => `<p style="height:30px">Fila número ${i}</p>`).join(""));
  res.end(readFileSync(path.join(here, "site.html")));
});

let plan = [], failNext = [];
function validate(messages) {
  for (const [i, m] of messages.entries()) {
    if (m.role === "assistant" && m.tool_calls) m.tool_calls.forEach((c, k) => { if (messages[i + 1 + k]?.tool_call_id !== c.id) strange.push("paso sin resultado: " + c.function.name); });
    if (m.role === "assistant" && m.tool_calls && !m.reasoning_content) strange.push("falta el razonamiento");
    if ("page" in m) strange.push("campo desconocido");
  }
}
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=api.deepseek.com", "-keyout", dir + "/k", "-out", dir + "/c"], { stdio: "ignore" });
const api = https.createServer({ key: readFileSync(dir + "/k"), cert: readFileSync(dir + "/c") }, async (req, res) => {
  const good = req.headers.authorization === "Bearer sk-buena1234";
  let text = "";
  for await (const chunk of req) text += chunk;
  const send = (code, body) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  if (!good) return send(401, { error: { message: "no" } });
  if (req.url === "/user/balance") return send(200, { is_available: true });
  if (failNext.length) return send(failNext.shift(), { error: { message: "fallo simulado" } });
  const body = JSON.parse(text);
  asked.push(body);
  validate(body.messages);
  const last = [...body.messages].reverse().map(textOf).find((t) => t.includes("<page>")) || "";
  if (body.model !== "deepseek-flash" && body.messages.some(imageOf)) strange.push("imagen a un modelo que no la admite");
  const step = plan.shift() || "Fin.";
  if (step === "colgar") return; // el usuario detendrá la tarea
  const calls = typeof step === "string" ? [] : [step].flat().map((s, i) => {
    const locate = ({ on, ...rest }) => {
      if (!on) return rest;
      const found = last.match(new RegExp(`\\[(\\d+)\\] ${on}`));
      if (!found) strange.push(`no se ve ${on}`);
      return { ...rest, element: Number(found?.[1] || 0) };
    };
    const { tool, ...args } = locate(s);
    if (args.fields) args.fields = args.fields.map(locate);
    return { id: `c${asked.length}-${i}`, type: "function", function: { name: tool, arguments: JSON.stringify(args) } };
  });
  send(200, {
    choices: [{ finish_reason: calls.length ? "tool_calls" : "stop", message: { role: "assistant", content: calls.length ? "" : step, reasoning_content: "mmm", ...(calls.length && { tool_calls: calls }) } }],
    usage: { prompt_tokens: 5000, prompt_cache_hit_tokens: 3000, completion_tokens: 100 },
  });
});
const textOf = (m) => typeof m.content === "string" ? m.content : m.content.find((c) => c.type === "text").text;
const imageOf = (m) => Array.isArray(m.content) && m.content.find((c) => c.type === "image_url")?.image_url.url;
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));
const [sitePort, apiPort] = [await listen(site), await listen(api)];

// ---- Chrome ----

const chrome = spawn(process.env.CHROME || "google-chrome-stable", [
  "--headless=new", `--user-data-dir=${dir}/perfil`, "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--no-first-run", ...(part === "imagenes" ? ["--force-device-scale-factor=2"] : []), "--no-default-browser-check",
  "--ignore-certificate-errors", "--window-size=1300,800", "--disable-background-networking", "--disable-component-update",
  `--host-resolver-rules=MAP api.deepseek.com 127.0.0.1:${apiPort},MAP *.test 127.0.0.1:${sitePort},MAP * ~NOTFOUND`, "about:blank",
], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
let seq = 0, buffer = "";
const pending = new Map();
chrome.stdio[4].on("data", (data) => {
  buffer += data;
  const parts = buffer.split("\0");
  buffer = parts.pop();
  for (const part of parts) {
    const m = JSON.parse(part);
    if (m.method === "Runtime.exceptionThrown") strange.push("excepción: " + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    const p = pending.get(m.id);
    if (p) pending.delete(m.id), m.error ? p.reject(new Error(p.method + ": " + m.error.message)) : p.resolve(m.result);
  }
});
const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  pending.set(++seq, { resolve, reject, method });
  chrome.stdio[3].write(JSON.stringify({ id: seq, method, params, ...(sessionId && { sessionId }) }) + "\0");
});
const targets = async () => (await cdp("Target.getTargets", { filter: [{}] })).targetInfos;
async function session(match) {
  for (let i = 0; i < 50; i++) {
    const t = (await targets()).find(match);
    if (t) return (await cdp("Target.attachToTarget", { targetId: t.targetId, flatten: true })).sessionId;
    await sleep(100);
  }
  throw new Error("no aparece: " + match + JSON.stringify((await targets()).map((t) => [t.type, t.url])));
}
const evaluate = async (s, expression, userGesture = false) => {
  const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture }, s);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

let panel;
const panelText = () => evaluate(panel, "document.body.innerText");
async function until(what, name, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) if (await evaluate(panel, what).catch(() => false)) return true;
  throw new Error("no pasa: " + (name || what));
}
const says = (text) => until(`document.body.innerText.includes(${JSON.stringify(text)})`, `aparece “${text}”`);
const idle = () => until(`document.getElementById("stop").hidden && !document.querySelector(".card")`, "termina");
const press = (label) => evaluate(panel, `[...document.querySelectorAll("button")].findLast((b) => b.textContent === ${JSON.stringify(label)} && b.offsetParent).click()`);
const write = (text) => evaluate(panel, `task.value = ${JSON.stringify(text)}; send.click()`);
async function run(text, steps) { plan = steps; await write(text); }
async function shot(name) {
  if (!shots) return;
  const { data } = await cdp("Page.captureScreenshot", {}, panel);
  writeFileSync(path.join(shots, name + ".png"), Buffer.from(data, "base64"));
}
const lastPage = () => textOf(asked.at(-1).messages.at(-1));

try {
  const { id } = await cdp("Extensions.loadUnpacked", { path: path.join(here, "../extension") });
  const worker = await session((t) => t.type === "service_worker" && t.url.includes(id));
  for (let i = 0; i < 50 && !await evaluate(worker, "globalThis.chrome?.sidePanel?.getPanelBehavior().then((b) => b.openPanelOnActionClick)"); i++) await sleep(100);
  // El panel de verdad, como al pulsar el icono.
  const first = (await targets()).find((t) => t.type === "tab");
  await cdp("Extensions.triggerAction", { id, targetId: first.targetId });
  panel = await session((t) => t.url.includes(id + "/panel.html"));
  await cdp("Runtime.enable", {}, panel);
  await until("!setup.hidden", "pide la clave");
  await shot("1-bienvenida");

  await evaluate(panel, `key.value = "sk-mala"; key.form.requestSubmit()`);
  await says("rejected that key");
  await evaluate(panel, `key.value = " sk-buena1234 "; key.form.requestSubmit()`);
  await until("!chat.hidden", "acepta la clave");

  if (part === "tienda") {
  // Buscar: permiso por sitio, escribir e Intro sin preguntar.
  await run("busca audífonos", [{ tool: "open_url", url: "http://tienda.test" }, { tool: "type", on: "text field \"Buscar", text: "audífonos", enter: true }, "Los Audífonos Azules cuestan $450."]);
  await says("Allow Ballena to use tienda.test?");
  await shot("2-permiso");
  check(asked.length === 1, "no lee el sitio antes del permiso");
  await press("In this conversation");
  await says("cuestan $450");
  await idle();
  check(lastPage().includes("Resultados de audífonos"), "busca", lastPage());
  await shot("3-resultado");
  const read = lastPage();
  if (shots) writeFileSync(path.join(shots, "pagina.txt"), read);
  check(!/OCULTO|SECRETO/.test(JSON.stringify(asked)), "no manda texto oculto ni datos privados");
  check(read.includes('(1) button "Falso"') && read.match(/<\/page>/g).length === 1, "la página no puede hacerse pasar por otra cosa");
  check(asked[0].tools.length === 14 && asked[0].model === "deepseek-flash", "petición");

  // Comprar: pregunta siempre.
  await run("compra", [{ tool: "click", on: "button \"Comprar ahora" }, "No lo compré."]);
  await says("Click “Comprar ahora”?");
  await shot("4-confirmar");
  check(!orders.length, "no compra sin preguntar");
  await press("No");
  await says("No lo compré.");
  await idle();
  check(!orders.length && lastPage().includes("said no"), "respeta el no");

  // Todo tipo de elementos, con el clic real.
  await run("prueba todo", [
    { tool: "select", on: "dropdown \"País", option: "perú" }, { tool: "click", on: "checkbox \"Quiero" }, { tool: "type", on: "date field \"Fecha", text: "2026-12-31" },
    [{ tool: "type", on: "text field \"Nota", text: "línea 1\nlínea 2" }, { tool: "type", on: "text field \"Editor", text: "nuevo" }],
    { tool: "click", on: "clickable" }, { tool: "click", on: "button \"Botón sombra" }, { tool: "click", on: "button \"Botón del marco" }, "Probado."]);
  await says("Probado.");
  await idle();
  check(/Title: Hecho: Perú,casilla,2026-12-31,caja,sombra-real,marco/.test(lastPage()), "usa todos los elementos", lastPage().slice(0, 400));
  check(/"Nota" = "línea 1 línea 2"/.test(lastPage()) && /"Editor" = "nuevo"/.test(lastPage()), "reemplaza el texto", lastPage());

  // Lo que no debe poder hacer.
  await run("cosas privadas", [{ tool: "type", on: "password field", text: "x" }, { tool: "type", on: "text field \"Tarjeta", text: "4111" }, "Listo privado."]);
  await says("Listo privado.");
  await idle();
  check(asked.slice(-2).every((a) => a.messages.at(-1).content.includes("private")), "no escribe claves ni tarjetas");

  // Intro en un campo de mensaje puede enviarlo.
  await run("mensaje", [{ tool: "type", on: "text field \"Nota", text: "hola", enter: true }, "Sin enviar."]);
  await says("Press Enter in “Nota”?");
  await press("No");
  await says("Sin enviar.");
  await idle();

  }

  if (part === "acciones") {
  // Icono sin nombre que borra, cuadro de la página y botón tapado.
  await run("borra", [{ tool: "open_url", url: "http://tienda.test" }, { tool: "click", on: "button \"unnamed" }, "Borrado."]);
  await says("Allow Ballena to use tienda.test?");
  await press("In this conversation");
  await says("Click “unnamed");
  await press("Yes, do it");
  await says("Borrado.");
  await idle();
  check(lastPage().includes("Hecho: borrado"), "borra con permiso");
  await run("vacía", [{ tool: "click", on: "button \"Vaciar" }, "Vaciada."]);
  await says("Click “Vaciar lista”?");
  await press("Yes, do it");
  await says("The page asks: ¿Seguro?");
  await press("Yes, do it");
  await says("Vaciada.");
  await idle();
  check(lastPage().includes("borrado,vaciada"), "responde al cuadro de la página", lastPage().slice(0, 200));
  await run("tapado", [{ tool: "click", on: "button \"Botón tapado" }, { tool: "click", on: "button \"Rechazar" }, { tool: "click", on: "button \"Botón tapado" }, "Destapado."]);
  await says("Destapado.");
  await idle();
  check(lastPage().includes("tapado"), "cierra lo que tapa y pulsa");

  // Pestaña nueva de otro sitio, sin permiso; luego vuelve.
  await run("otro sitio", [{ tool: "click", on: "link \"Ver en otro" }, { tool: "read_page" }, { tool: "switch_tab", tab: 1 }, { tool: "read_page" }, "De vuelta."]);
  await says("use otro.test?");
  await press("No");
  await says("De vuelta.");
  await idle();
  check(!JSON.stringify(asked).includes("Contenido de otro"), "no lee un sitio rechazado");
  check(lastPage().includes("tienda.test"), "vuelve a la pestaña", lastPage().slice(0, 300));

  // Una dirección que no carga se explica al modelo.
  await run("caída", [{ tool: "open_url", url: "tienda.test" }, "No carga."]);
  await says("No carga.");
  await idle();
  check(lastPage().includes("did not load"), "página caída", lastPage());

  // Página larga: la ventana de texto sigue al desplazamiento.
  await run("larga", [{ tool: "open_url", url: "http://tienda.test/larga" }, { tool: "scroll", direction: "bottom" }, "Leída."]);
  await says("Leída.");
  await idle();
  const [top, bottom] = asked.slice(-2).map((a) => a.messages.at(-1).content);
  check(top.includes("Fila número 0\n") && top.length < 26000 && bottom.includes("Fila número 2999") && bottom.includes("earlier lines"), "página larga", `${top.length} ${bottom.slice(0, 200)}`);
  check(JSON.stringify(asked.at(-1).messages).split("(older page omitted)").length > 5, "olvida páginas viejas");

  const attached = await evaluate(panel, "chrome.debugger.getTargets().then((t) => t.filter((x) => x.type === 'page' && x.url.includes('.test')).length)");
  check(attached >= 2, "conserva las pestañas");
  }

  if (part === "quiz") {
  const answer = { tool: "click", on: "radio button \"Send the form" };
  const cards = () => evaluate(panel, `document.querySelectorAll(".card").length`);
  // Pregunta 1: responde y avanza sin preguntar. Pregunta 2: botón corriente.
  await run("haz el quiz", [
    { tool: "open_url", url: "http://quiz.test/quiz" }, [answer, { tool: "click", on: "button \"Next" }],
    [answer, { tool: "click", on: "button \"Check answer" }], [answer, { tool: "click", on: "button \"Check answer" }],
    [answer, { tool: "click", on: "button \"Next" }], "Quiz sin entregar."]);
  await says("Allow Ballena to use quiz.test?");
  await press("In this conversation");
  await says("Click “Check answer”?");
  check(answers.join() === "1" && await cards() === 1, "responde y avanza sin preguntar", answers.join());
  await shot("6-boton");
  await press("Yes, and don't ask again for this button in this task");
  await says("Click “Next ❯”?");
  check(answers.join() === "1,2,3", "no repite la pregunta de un botón aprobado", answers.join());
  check((await panelText()).includes("last question"), "pregunta en la última");
  check(!await evaluate(panel, `document.querySelector(".card").innerText.includes("again")`), "la última no se aprueba para siempre");
  await press("No");
  await says("Quiz sin entregar.");
  await idle();
  check(answers.join() === "1,2,3", "no entrega sin permiso", answers.join());

  // La aprobación dura solo una tarea, y no vale si el modelo lo marca importante.
  await run("otra vez", [
    { tool: "open_url", url: "http://quiz.test/quiz/2" }, { tool: "click", on: "button \"Check answer" },
    { tool: "click", on: "button \"Check answer", important: true }, "Otra vez hecho."]);
  await says("submits a form");
  await until(`document.querySelectorAll(".card").length === 1`, "vuelve a preguntar en otra tarea");
  await press("Yes, and don't ask again for this button in this task");
  await until(`document.querySelector(".card")?.innerText.includes("Check answer")`, "pregunta lo importante");
  check(!await evaluate(panel, `document.querySelector(".card").innerText.includes("again")`), "lo importante se pregunta siempre");
  await press("No");
  await says("Otra vez hecho.");
  await idle();

  for (const [url, button] of [["entrega", "Submit answers"], ["tarjeta", "Next"]]) {
    await run(url, [{ tool: "open_url", url: "http://quiz.test/" + url }, { tool: "click", on: `button "${button}"` }, `Fin de ${url}.`]);
    await until(`document.querySelector(".card")?.innerText.includes("Click “${button}”?")`, "pregunta en " + url);
    await press("No");
    await says(`Fin de ${url}.`);
    await idle();
  }
  check(!orders.length, "pregunta al entregar y si hay una tarjeta");
  }

  if (part === "imagenes") {
  // Cuenta los píxeles de cada color de una captura.
  const colors = (url) => evaluate(panel, `(async () => {
    const bitmap = await createImageBitmap(await (await fetch(${JSON.stringify(url)})).blob());
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    const d = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data, n = { red: 0, green: 0, blue: 0, black: 0 };
    for (let i = 0; i < d.length; i += 4) {
      const [r, g, b] = [d[i] > 150, d[i + 1] > 150, d[i + 2] > 150];
      if (r && !g && !b) n.red++; else if (g && !r && !b) n.green++; else if (b && !r && !g) n.blue++; else if (d[i] + d[i + 1] + d[i + 2] < 60) n.black++;
    }
    return { ...n, width: bitmap.width, height: bitmap.height, all: d.length / 4 };
  })()`);
  await run("mira", [{ tool: "open_url", url: "http://tienda.test/fotos" }, { tool: "look" }, { tool: "look", on: "image \\(no description" }, "Es azul."]);
  await says("Allow Ballena to use tienda.test?");
  await press("In this conversation");
  await says("Es azul.");
  await idle();
  const page = textOf(asked[1].messages.at(-1));
  check((page.match(/image \(no description\)/g) || []).length === 2 && page.includes('image "Un cuadro"') && page.includes("(image, no description)"), "avisa de las imágenes sin descripción", page);
  const [whole, one] = asked.slice(-2).map((a) => imageOf(a.messages.at(-1)));
  const w = await colors(whole), o = await colors(one);
  if (shots) for (const [name, url] of [["7-pantalla", whole], ["8-imagen", one]]) writeFileSync(path.join(shots, name + ".jpg"), Buffer.from(url.split(",")[1], "base64"));
  check(!w.red && !w.green && w.black > 20000, "tapa tarjetas y otros sitios", JSON.stringify(w));
  check(o.width === 400 && o.height === 200 && o.blue === o.all, "recorta la imagen pedida", JSON.stringify(o));
  check(asked.at(-1).messages.filter(imageOf).length === 1, "cada imagen se manda una vez");

  // Con Pro, solo el paso con imagen usa Flash. También con la pestaña detrás.
  await evaluate(panel, `gear.click(); model.value = "deepseek-v4-pro"; model.dispatchEvent(new Event("change")); document.getElementById("close-settings").click()`);
  const from = asked.length;
  await run("mira con pro", [{ tool: "wait", seconds: 2 }, { tool: "look", on: "image \"Un cuadro" }, { tool: "read_page" }, "Azul con Pro."]);
  await says("Wait 2 s");
  await cdp("Target.createTarget", { url: "about:blank" });
  await says("Azul con Pro.");
  await idle();
  check(asked.slice(from).map((a) => a.model.split("-")[1]).join() === "v4,v4,flash,v4", "Flash solo para la imagen", asked.slice(from).map((a) => a.model).join());
  check((await panelText()).includes("with Flash"), "avisa de que usa Flash");

  // Una imagen rechazada no bloquea la conversación.
  await run("rechazada", [{ tool: "look" }]);
  const seen = asked.length;
  while (asked.length === seen) await sleep(5);
  failNext = [400];
  await says("DeepSeek error 400");
  await idle();
  await run("después", ["Sigue bien."]);
  await says("Sigue bien.");
  await idle();
  check(!asked.at(-1).messages.some(imageOf), "olvida la imagen rechazada");
  }

  if (part === "formulario") {
  const fill = (...fields) => ({ tool: "fill_form", fields: fields.map(([on, value]) => ({ on, value })) });
  await run("rellena", [{ tool: "open_url", url: "http://tienda.test/forma" },
    fill(["text field \"Nombre", "Ana"], ["text field \"Nota", "hola\nadiós"], ["date field \"Fecha", "2026-12-31"], ["dropdown \"País", "Perú"],
      ["radio button \"Azul", "on"], ["checkbox \"Boletín", "off"], ["checkbox \"Avisos", "on"], ["radio button \"Opción moderna", "on"]), "Relleno."]);
  await says("Allow Ballena to use tienda.test?");
  await press("In this conversation");
  await says("Relleno.");
  await idle();
  const full = lastPage();
  check(['"Nombre" = "Ana"', '"Nota" = "hola adiós"', '"Fecha" = "2026-12-31"', '"País" = "Perú"', '"Rojo" (off)', '"Azul" (on)', '"Boletín" (off)', '"Avisos" (on)', '"Opción moderna" (on)'].every((t) => full.includes(t)), "rellena todo de una vez", full);
  check((await panelText()).includes("“Nombre”: Ana"), "el panel muestra lo que puso");
  await shot("9-formulario");

  // Con un campo que no puede tocar rellena el resto, pero no avanza ni envía.
  await run("a medias", [[fill(["text field \"Tarjeta", "4111"], ["button \"Enviar", "on"], ["text field \"Nombre", "Eva"]), { tool: "click", on: "button \"Next" }], "A medias."]);
  await says("A medias.");
  await idle();
  const half = textOf(asked.at(-1).messages.at(-2)), next = lastPage();
  check(half.includes('"Nombre" = "Eva"') && half.includes('"Tarjeta" (empty, private)'), "un fallo no frena a los demás campos", half);
  check(half.includes("Never fill it") && half.includes("not a simple field"), "explica lo que faltó", half);
  check(half.includes("Title: Forma") && next.includes("Not done") && !orders.length, "no avanza ni envía si falta algo", half);
  }

  if (part === "control") {
  // Preguntar al usuario y detener a mitad.
  await run("pregunta", [{ tool: "ask_user", question: "¿Qué color?" }, "Será rojo."]);
  await says("¿Qué color?");
  await until("!task.disabled", "deja contestar");
  await write("rojo");
  await says("Será rojo.");
  await idle();
  check(lastPage().includes("The user answers: rojo"), "respuesta");
  await run("detener", [{ tool: "wait", seconds: 15 }]);
  await says("Wait 15 s");
  await press("Stop");
  await says("Stopped.");
  await idle();
  await run("detener 2", ["colgar"]);
  await says("Thinking…");
  await sleep(300);
  await press("Stop");
  await idle();
  await run("sigue", ["Sigo aquí."]);
  await says("Sigo aquí.");
  await idle();

  // Errores del servicio.
  failNext = [503];
  await run("reintento", ["Reintentado."]);
  await says("Reintentado.");
  await idle();
  failNext = [402];
  await run("sin saldo", []);
  await says("has no balance");
  await idle();
  await run("después", ["Tras el error."]);
  await says("Tras el error.");
  await idle();

  // Con la pestaña detrás de otra también funciona, y lo del usuario se respeta.
  await run("de fondo", [{ tool: "open_url", url: "http://tienda.test" }, { tool: "wait", seconds: 2 }, { tool: "click", on: "button \"Botón sombra" }, "Desde el fondo."]);
  await says("Allow Ballena to use tienda.test?");
  await press("In this conversation");
  await says("Wait 2 s");
  await cdp("Target.createTarget", { url: "about:blank" });
  await says("Desde el fondo.");
  await idle();
  check(lastPage().includes("Hecho: sombra-real"), "trabaja de fondo", lastPage().slice(0, 300));

  await press("Settings");
  await shot("5-ajustes");
  check((await panelText()).includes("Ends in 1234") && (await panelText()).includes("None yet."), "ajustes");
  check((await panelText()).includes("≈ $"), "muestra el costo");

  // Al cerrar el panel a media tarea, Chrome deja de estar controlado.
  await press("Done");
  await run("cerrar", [{ tool: "open_url", url: "http://tienda.test" }, { tool: "wait", seconds: 14 }]);
  await says("Wait 14 s");
  const held = () => evaluate(worker, `chrome.tabs.query({}).then(async (tabs) => {
    let n = 0;
    for (const t of tabs) await chrome.debugger.sendCommand({ tabId: t.id }, "Runtime.evaluate", { expression: "1" }).then(() => n++, () => {});
    return n;
  })`);
  check(await held() === 1, "solo controla la pestaña de la tarea", String(await held()));
  const open = (await targets()).find((t) => t.url.includes(id + "/panel.html"));
  await cdp("Target.closeTarget", { targetId: open.targetId });
  panel = null;
  await sleep(700);
  check(await held() === 0, "suelta la pestaña al cerrar el panel");
  }
} catch (err) {
  check(false, "error de la prueba", err.stack + (panel ? "\n" + await panelText().catch(() => "") : ""));
}
check(!strange.length, "sin sorpresas", [...new Set(strange)].join("\n"));
await Promise.race([cdp("Browser.close").catch(() => {}), sleep(3000)]);
await sleep(500);
chrome.kill();
site.close(); api.close(); api.closeAllConnections(); site.closeAllConnections();
rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures ? `\n${failures} fallos` : "\nTodo bien");
process.exit(failures ? 1 : 0);
