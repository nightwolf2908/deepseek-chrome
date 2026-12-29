// Se ejecuta dentro de la página, en un mundo aislado: la página no puede ver
// ni cambiar nada de esto. Convierte la página en texto con elementos numerados
// y encuentra esos elementos cuando el agente quiere usarlos.
(() => {
  if (globalThis.ballena) return;

  const refs = new Map();
  const ids = new WeakMap();
  let next = 1;

  const clean = (text, max = 120) => {
    text = (text || "").replace(/\s+/g, " ").trim();
    return text.length > max ? text.slice(0, max) + "…" : text;
  };
  const quote = (text) => `"${text.replace(/"/g, "'")}"`;
  // El texto de la página no puede hacerse pasar por un elemento numerado.
  const plain = (text) => text.replace(/\[(\d+)\]/g, "($1)");

  function number(el) {
    let id = ids.get(el);
    if (!id) {
      id = next++;
      ids.set(el, id);
      refs.set(id, new WeakRef(el));
    }
    return id;
  }

  function find(id) {
    const el = refs.get(id)?.deref();
    return el?.isConnected ? el : null;
  }

  // ---- Qué es cada elemento ----

  const ROLES = {
    button: "button", link: "link", checkbox: "checkbox", radio: "radio button", switch: "switch", tab: "tab",
    menuitem: "menu item", menuitemcheckbox: "menu item", menuitemradio: "menu item", option: "option",
    combobox: "combo box", textbox: "text field", searchbox: "search field", slider: "slider", spinbutton: "number field", treeitem: "tree item",
  };
  const INPUTS = {
    button: "button", submit: "button", reset: "button", image: "button", checkbox: "checkbox", radio: "radio button",
    file: "file field", range: "slider", color: "color field", search: "search field", password: "password field",
    date: "date field", time: "time field", month: "month field", week: "week field", "datetime-local": "date and time field",
  };
  const SELECTOR = "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=menuitem]";

  function kindOf(el, style, parentStyle) {
    const tag = el.localName;
    if (tag === "input") return el.type === "hidden" ? "" : INPUTS[el.type] || "text field";
    if (tag === "select") return "dropdown";
    if (tag === "textarea") return "text field";
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return "text field";
    if (el.isContentEditable) return tag === "a" ? "link" : "";
    const role = ROLES[(el.getAttribute("role") || "").toLowerCase()];
    if (role) return role;
    if (tag === "a" && el.hasAttribute("href")) return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (el.hasAttribute("onclick") || (el.tabIndex >= 0 && el.hasAttribute("tabindex"))) return "clickable";
    if (style?.cursor === "pointer" && parentStyle?.cursor !== "pointer" && tag !== "label" && tag !== "html" && tag !== "body") return "clickable";
    return "";
  }

  const isField = (el) => /^(input|textarea|select)$/.test(el.localName) || el.isContentEditable;

  // Contraseñas, códigos y tarjetas: ni se leen ni se escriben.
  const CARD = /card.?(num|no\b)|cardnumber|\bcvv|\bcvc|\bcsc\b|número de (la )?tarjeta|numero.?tarjeta/i;
  const isCard = (el) => /\bcc-/.test(el.autocomplete || "") || CARD.test([el.name, el.id, el.placeholder, el.getAttribute("aria-label")].join(" "));

  function secret(el) {
    if (el.localName !== "input") return false;
    const hint = [el.name, el.id, el.placeholder, el.getAttribute("aria-label")].join(" ");
    return el.type === "password" || /\b(cc-|one-time-code|current-password|new-password)/.test(el.autocomplete || "") ||
      /card.?(num|no\b)|cardnumber|\bcvv|\bcvc|\bcsc\b|security.?code|número de (la )?tarjeta|numero.?tarjeta|contraseñ|passw|\bpin\b|\botp\b/i.test(hint);
  }

  // El texto de una etiqueta sin el del campo que lleva dentro.
  function labelText(node) {
    if (node.nodeType === 3) return node.data;
    return node.nodeType !== 1 || isField(node) || SKIP.has(node.localName) ? "" : [...node.childNodes].map(labelText).join(" ");
  }

  // Pistas de un botón sin nombre, como un icono: su identificador, sus clases…
  function hintsOf(el) {
    const parts = [el, ...[...el.querySelectorAll("*")].slice(0, 10)];
    return clean(parts.flatMap((n) => [n.getAttribute("name"), n.id, n.dataset?.testid, n.dataset?.icon, n.getAttribute("class"), n.getAttribute("href")]).filter(Boolean).join(" "), 300);
  }

  function nameOf(el) {
    const root = el.getRootNode();
    const labelled = (el.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => id && root.getElementById?.(id)?.textContent).filter(Boolean).join(" ");
    const labels = el.labels ? [...el.labels].map(labelText).join(" ") : "";
    const pictures = isField(el) ? "" : [...el.querySelectorAll("img[alt],svg title,[aria-label]")].map((n) => n.getAttribute("alt") || n.getAttribute("aria-label") || n.textContent).join(" ");
    const own = isField(el) ? (/^(button|submit|reset|image)$/.test(el.type) ? el.value || el.alt || el.type : "") : el.innerText;
    for (const text of [labelled, el.getAttribute("aria-label"), labels, own, el.localName === "img" ? el.alt : "", pictures, el.placeholder, el.getAttribute("aria-placeholder"), el.title]) {
      if (clean(text)) return clean(text, isField(el) ? 100 : 200);
    }
    // Sin nombre: cualquier pista es mejor que nada.
    const hint = hintsOf(el);
    return hint ? `unnamed, hint: ${clean(hint, 60)}` : "";
  }

  // Imágenes con tamaño para ser contenido; los iconos pequeños no cuentan.
  function isPicture(el, style, rect) {
    if (rect.width < 40 || rect.height < 40) return false;
    if (/^(img|canvas|svg)$/.test(el.localName)) return true;
    return /url\(/.test(style.backgroundImage) && !isField(el) && !el.childElementCount && !el.textContent.trim();
  }

  function describePicture(el, clickable) {
    const name = clean(el.alt || el.getAttribute("aria-label") || el.querySelector("title")?.textContent || el.title);
    return `[${number(el)}] ${clickable ? "clickable " : ""}image ${name ? quote(plain(name)) : "(no description)"}`;
  }

  function describe(el, kind) {
    let text = `[${number(el)}] ${kind}`;
    const name = nameOf(el);
    if (name) text += ` ${quote(plain(name))}`;
    // Un botón o enlace que solo es una imagen.
    if (/^(unnamed, hint|$)/.test(name) && [...el.querySelectorAll("img,canvas,svg")].some((n) => isPicture(n, getComputedStyle(n), n.getBoundingClientRect()))) text += " (image, no description)";
    if (secret(el)) text += el.value ? " (filled, private)" : " (empty, private)";
    else if (el.localName === "select") {
      const options = [...el.options].map((o) => clean(o.text, 40));
      text += ` = ${quote(plain(clean(el.selectedOptions[0]?.text, 60)))}`;
      text += ` (options: ${plain(options.slice(0, 25).join(" / "))}${options.length > 25 ? ` / … ${options.length} in total` : ""})`;
    } else if (kind === "checkbox" || kind === "radio button" || kind === "switch") {
      text += el.checked || el.getAttribute("aria-checked") === "true" ? " (on)" : " (off)";
    } else if (isField(el) && !/button|file/.test(kind)) {
      text += ` = ${quote(plain(clean(el.value ?? el.innerText, 200)))}`;
    }
    if (el.disabled || el.getAttribute("aria-disabled") === "true") text += " (disabled)";
    if (el.getAttribute("aria-expanded") === "true") text += " (open)";
    if (el.getAttribute("aria-selected") === "true" || el.getAttribute("aria-current") === "page") text += " (current)";
    return text;
  }

  // ---- Leer la página ----

  const SKIP = new Set(["script", "style", "noscript", "template", "head", "meta", "link", "svg", "object", "embed"]);

  function snapshot(limit) {
    const lines = [];
    let line = "", seen = false, pinnedLine = false, count = 0;

    const flush = () => {
      const text = line.replace(/\s+/g, " ").trim();
      if (text) lines.push({ text, seen: seen && !pinnedLine });
      line = "";
      seen = pinnedLine = false;
    };
    const add = (text, inView, pinned) => {
      line += text;
      seen ||= inView;
      pinnedLine ||= pinned;
    };

    function walk(node, parentStyle, pinned, inView) {
      if (node.nodeType === 3) {
        if (parentStyle?.visibility !== "hidden" && node.data.trim()) add(plain(node.data.slice(0, 3000)), inView, pinned);
        else if (node.data) line += " ";
        return;
      }
      if (node.nodeType !== 1 || (SKIP.has(node.localName) && node.localName !== "svg") || ++count > 20000) return;
      const el = node;
      const style = el.ownerDocument.defaultView?.getComputedStyle(el);
      if (!style || style.display === "none" || (style.opacity === "0" && !el.matches("input") && !el.querySelector("input"))) return;
      const rect = el.getBoundingClientRect();
      const view = el.ownerDocument.defaultView;
      const visible = style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      if (style.display !== "contents") inView = visible && rect.bottom > 0 && rect.top < view.innerHeight;
      pinned ||= style.position === "fixed" || style.position === "sticky";
      const block = !/^(inline|contents)/.test(style.display) && style.display !== "table-cell";

      if (el.localName === "br") return flush();
      if (block) flush();
      if (style.display === "table-cell" && line.trim()) line += " | ";

      const kind = visible ? kindOf(el, style, parentStyle) : "";
      if (visible && (!kind || kind === "clickable") && isPicture(el, style, rect)) {
        add(` ${describePicture(el, !!kind)} `, inView, pinned);
        if (block) flush();
        return;
      }
      if (el.localName === "svg") return;
      if (kind) {
        // "clickable" suele ser una caja grande: se marca y se sigue leyendo dentro.
        const container = kind === "clickable" ? el.childElementCount > 0 : !isField(el) && el.querySelector(SELECTOR);
        if (container) add(` [${number(el)}] ${kind}: `, inView, pinned);
        else {
          add(` ${describe(el, kind)} `, inView, pinned);
          if (block) flush();
          return;
        }
      }
      if (/^h[1-6]$/.test(el.localName)) add("# ", inView, pinned);
      if (el.localName === "li") add("- ", inView, pinned);
      if (el.localName === "img") {
        if (visible && clean(el.alt)) add(` (image: ${plain(clean(el.alt))}) `, inView, pinned);
      } else if (el.localName === "iframe") {
        let inner = null;
        try { inner = el.contentDocument?.body; } catch {}
        let host = "";
        try { host = new URL(el.src).host; } catch {}
        flush();
        if (inner) walk(inner, null, pinned, inView);
        else if (visible && rect.width > 60 && rect.height > 40) add(` (embedded content${host ? " from " + host : ""} that cannot be read) `, inView, pinned);
      } else {
        const children = el.shadowRoot ? el.shadowRoot.childNodes : el.localName === "slot" && el.assignedNodes().length ? el.assignedNodes() : el.childNodes;
        for (const child of children) walk(child, style, pinned, inView);
      }
      if (block) flush();
    }

    if (document.body) walk(document.body, null, false, true);
    flush();

    // En una página larga se manda la parte que rodea a lo que se ve.
    const size = lines.reduce((sum, l) => sum + l.text.length + 1, 0);
    let start = 0, end = lines.length;
    if (size > limit) {
      start = Math.max(0, lines.findIndex((l) => l.seen) - 5);
      let used = 0;
      for (end = start; end < lines.length && used + lines[end].text.length < limit; end++) used += lines[end].text.length + 1;
      if (end === start) end++;
      while (end === lines.length && start > 0 && used + lines[start - 1].text.length < limit) used += lines[--start].text.length + 1;
    }
    const text = lines.slice(start, end).map((l) => l.text).join("\n").slice(0, limit + 3000);
    return {
      url: location.href, host: location.host, title: clean(document.title), text, next,
      above: start, below: lines.length - end,
      moreBelow: scrollY + innerHeight < (document.scrollingElement?.scrollHeight || 0) - 5,
    };
  }

  // ---- Acciones delicadas ----

  const words = (list) => new RegExp(`(?<!\\p{L})(?:${list})(?!\\p{L})`, "iu");
  const RISKY = words([
    "buy", "purchase", "pay", "check ?out", "place (?:your |my )?order", "order now", "subscribe", "unsubscribe", "donate", "place bid", "book(?: now)?", "reserve",
    "send", "submit", "post", "publish", "reply", "comment", "tweet", "share", "follow", "like", "invite", "apply(?: now)?",
    "delete", "remove", "erase", "discard", "trash", "cancel (?:my |your |the )?(?:order|subscription|plan|account|booking|reservation|membership)", "close account", "deactivate",
    "transfer", "withdraw", "confirm", "sign up", "create account", "register", "authorize", "approve", "merge", "sign",
    "comprar(?: ahora)?", "compra ahora", "pagar", "realizar (?:el )?(?:pedido|pago|compra)", "hacer pedido", "finalizar", "tramitar", "suscribir(?:se|me)?", "suscríbete", "donar", "pujar", "reservar",
    "enviar", "mandar", "publicar", "postear", "responder", "comentar", "compartir", "seguir", "me gusta", "invitar", "postular(?:se|me)?",
    "eliminar", "borrar", "quitar", "descartar", "vaciar", "cancelar (?:el |la |mi |tu )?(?:pedido|suscripción|plan|cuenta|reserva|membresía)", "cerrar cuenta", "desactivar",
    "transferir", "retirar", "confirmar", "registrar(?:se|me)?", "regístrate", "crear cuenta", "autorizar", "aprobar", "firmar",
  ].join("|"));
  const RISKY_HINT = /delete|remove|trash|erase|bin\b|send|submit|publish|purchase|\bbuy|\bpay|checkout|borrar|eliminar|basura|enviar|publicar|comprar|pagar/i;
  const CART = /add to (?:cart|bag|basket)|(?:añadir|agregar) al? (?:carrito|carro|cesta|bolsa)/i;
  const SEARCH = words("search|buscar|busca|búsqueda|busqueda|query|q|find|filter|filtrar");

  const isSearch = (el) => el.type === "search" || /^(searchbox|combobox)$/.test(el.getAttribute("role") || "") || !!el.closest("[role=search],search") ||
    SEARCH.test([el.name, el.id, el.placeholder, el.getAttribute("aria-label")].join(" ").replace(/[_-]/g, " "));

  // Pasar de pregunta no es entregar. Solo vale si es todo el nombre del botón.
  const FORWARD = /^(?:(?:go to )?(?:the )?next(?: (?:question|page|step|section))?|(?:ir a )?(?:la )?(?:siguiente|próxima)(?: (?:pregunta|página|sección))?|(?:pregunta|página|sección|paso) siguiente|siguiente paso)$/i;
  const BACKWARD = /^(?:previous|back|prev|anterior|atrás|volver)(?: (?:question|page|step|section|pregunta|página|paso|sección))?$|^(?:pregunta|página|sección|paso) anterior$/i;
  const COUNTER = /(?:question|page|step|section|pregunta|página|paso|sección)\s*:?\s*(\d+)\s*(?:of|de|\/)\s*(\d+)/gi;
  const isLast = (doc) => [...(doc.body?.innerText || "").matchAll(COUNTER)].some(([, n, total]) => +n >= +total);
  const asksCard = (doc) => [...doc.querySelectorAll("input")].some(isCard) ||
    [...doc.querySelectorAll("iframe")].some((f) => f.offsetWidth > 60 && /stripe|paypal|braintree|adyen|checkout|payment/i.test(f.src));

  // risk dice el motivo por el que hay que preguntar antes de un clic, y si el
  // usuario puede aprobar ese botón para toda la tarea.
  function risk(el) {
    const ask = (reason, repeat = false) => ({ risk: reason, repeat });
    el = el.closest("a[href],button,input,summary,[role]") || el;
    // Marcar una respuesta no envía nada, diga lo que diga su texto.
    if (el.matches("input[type=radio],input[type=checkbox],[role=radio],[role=checkbox]")) return ask("");
    const name = nameOf(el);
    if (CART.test(name)) return ask("");
    if (/^(unnamed, hint|$)/.test(name) && RISKY_HINT.test(hintsOf(el))) return ask("it has no name, but it looks like it sends or deletes something");
    const isLink = el.localName === "a" && !/^(#|javascript:)/i.test(el.getAttribute("href") || "#") && el.getAttribute("role") !== "button";
    const match = name.length <= 60 && name.match(RISKY);
    // Un enlace normal solo abre otra página: "How to buy a house" no compra nada.
    if (match && (!isLink || (match.index === 0 && name.length <= 30))) return ask("it looks like it buys, sends, publishes or deletes something");
    const submits = (el.localName === "button" && el.type === "submit") || (el.localName === "input" && /^(submit|image)$/.test(el.type));
    const posts = submits && el.form?.method === "post";
    const label = name.replace(/[^\p{L}\s]+/gu, " ").replace(/\s+/g, " ").trim();
    const forward = FORWARD.test(label), doc = el.ownerDocument;
    if (posts && asksCard(doc)) return ask("it submits a form, and the page asks for a card");
    if (BACKWARD.test(label)) return ask("");
    if ((posts || forward) && isLast(doc)) return ask("it looks like the last question or page, so this may hand it in");
    return posts && !forward ? ask("it submits a form", true) : ask("");
  }

  function focused() {
    let el = document.activeElement;
    for (;;) {
      let inner = el?.shadowRoot?.activeElement;
      if (el?.localName === "iframe") try { inner = el.contentDocument?.activeElement; } catch {}
      if (!inner) return el;
      el = inner;
    }
  }

  // focusInfo explica qué pasaría al pulsar Intro o espacio.
  function focusInfo(key) {
    const el = focused();
    if (!el || el === document.body) return { name: "the page", risk: "" };
    const name = nameOf(el) || "the current field";
    const typing = el.isContentEditable || el.localName === "textarea" || (el.localName === "input" && !/^(button|submit|reset|image|checkbox|radio)$/.test(el.type));
    // Intro en una casilla envía su formulario; espacio solo la marca.
    if (key === "Enter" && /^(checkbox|radio)$/.test(el.type) && el.form?.method === "post") return { name, risk: "pressing Enter here may send it" };
    if (!typing) return { name, ...risk(el) };
    if (key !== "Enter" || isSearch(el)) return { name, risk: "" };
    return { name, risk: "pressing Enter here may send it" };
  }

  // ---- Usar elementos ----

  const GONE = { error: "That element is no longer on the page. Use the numbers of the latest page." };

  function info(id) {
    const el = find(id);
    if (!el) return GONE;
    if (el.disabled) return { error: "That element is disabled." };
    const kind = kindOf(el, getComputedStyle(el), null) || "element";
    if (kind === "file field") return { error: "Files cannot be chosen from here. Ask the user to choose the file." };
    return { name: nameOf(el) || kind, kind, ...risk(el), secret: secret(el), field: isField(el), on: !!el.checked || el.getAttribute("aria-checked") === "true" };
  }

  const parentOf = (n) => n.assignedSlot || n.parentNode || n.host;
  function inside(node, el) {
    for (let n = node; n; n = parentOf(n)) if (n === el) return true;
    return false;
  }
  function hitTest(doc, x, y) {
    let hit = doc.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  }

  // locate deja el elemento a la vista y devuelve un punto donde pulsar.
  function locate(id) {
    const el = find(id);
    if (!el) return GONE;
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const view = el.ownerDocument.defaultView;
    const targets = [el, ...(el.labels || [])];
    let cover = null;
    for (const target of targets) {
      for (const r of target.getClientRects()) {
        const left = Math.max(r.left, 0), right = Math.min(r.right, view.innerWidth), top = Math.max(r.top, 0), bottom = Math.min(r.bottom, view.innerHeight);
        if (right - left < 1 || bottom - top < 1) continue;
        for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5], [0.5, 0.2], [0.5, 0.8]]) {
          let x = left + (right - left) * fx, y = top + (bottom - top) * fy;
          const hit = hitTest(el.ownerDocument, x, y);
          if (!hit) continue;
          if (!targets.some((t) => inside(hit, t)) && !inside(el, hit)) { cover = hit; continue; }
          for (let w = view; w !== window && w.frameElement; w = w.parent) {
            const f = w.frameElement.getBoundingClientRect();
            x += f.left + w.frameElement.clientLeft;
            y += f.top + w.frameElement.clientTop;
          }
          return { x, y };
        }
      }
    }
    if (cover) return { error: `Something covers that element: ${quote(plain(nameOf(cover).slice(0, 80) || cover.localName))}. Close it first, or scroll.` };
    return { error: "That element is not visible right now." };
  }

  // ---- Capturas ----

  // rectOf da la posición en la ventana, también dentro de marcos.
  function rectOf(el) {
    let { left, top, width, height } = el.getBoundingClientRect();
    for (let w = el.ownerDocument.defaultView; w !== window && w.frameElement; w = w.parent) {
      const f = w.frameElement.getBoundingClientRect();
      left += f.left + w.frameElement.clientLeft;
      top += f.top + w.frameElement.clientTop;
    }
    return { x: left, y: top, width, height };
  }

  // Lo que se tapa: campos privados y contenido de otros sitios, que no tiene permiso.
  function hidden(root, found = []) {
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) hidden(el.shadowRoot, found);
      let cover = secret(el) || /^(object|embed)$/.test(el.localName);
      if (/^i?frame$/.test(el.localName)) {
        let inner = null;
        try { inner = el.contentDocument; } catch {}
        if (inner) hidden(inner, found);
        else cover = true;
      }
      const rect = cover && rectOf(el);
      if (rect && rect.width && rect.height) found.push(rect);
    }
    return found;
  }

  // view deja un elemento a la vista y dice qué parte de la ventana recortar y tapar.
  async function view(id) {
    let rect = { x: 0, y: 0, width: innerWidth, height: innerHeight }, cut = false;
    if (id) {
      const el = find(id);
      if (!el) return GONE;
      const tall = el.getBoundingClientRect().height > innerHeight;
      el.scrollIntoView({ block: tall ? "start" : "center", inline: "center", behavior: "instant" });
      if (el.localName === "img" && !el.complete) await new Promise((resolve) => { el.addEventListener("load", resolve); el.addEventListener("error", resolve); setTimeout(resolve, 5000); });
      const r = rectOf(el), x = Math.max(0, r.x), y = Math.max(0, r.y);
      rect = { x, y, width: Math.min(innerWidth, r.x + r.width) - x, height: Math.min(innerHeight, r.y + r.height) - y };
      if (rect.width < 2 || rect.height < 2) return { error: "That element is not visible right now." };
      cut = rect.width < r.width - 2 || rect.height < r.height - 2;
    }
    return { host: location.host, windowWidth: innerWidth, rect, cut, covers: hidden(document) };
  }

  // focusField prepara un campo para escribir en él.
  function focusField(id, text) {
    const el = find(id);
    if (!el) return GONE;
    if (secret(el)) return { error: "PRIVATE" };
    if (!isField(el) || el.localName === "select") {
      // Algunos buscadores abren su propio campo al pulsarlos.
      const now = focused();
      if (!now || !isField(now) || now.localName === "select") return { error: "That element is not a text field." };
      return secret(now) ? { error: "PRIVATE" } : focusField(number(now), text);
    }
    if (el.readOnly) return { error: "That field is read-only. Try clicking it." };
    if (/^(date|time|month|week|datetime-local|color|range)$/.test(el.type)) {
      el.value = text;
      if (el.value !== text && el.type !== "range") return { error: `That ${el.type} field needs another format, such as 2026-01-31 or 14:30.` };
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { done: true };
    }
    if (/^(button|submit|reset|image|checkbox|radio|file)$/.test(el.type)) return { error: "That element is not a text field." };
    el.focus();
    if (!inside(focused(), el)) return { error: "That field could not be focused." };
    if (el.select) el.select();
    else el.ownerDocument.defaultView.getSelection().selectAllChildren(el);
    return { empty: !(el.value ?? el.innerText).trim() };
  }

  function choose(id, option) {
    const el = find(id);
    if (!el) return GONE;
    if (el.localName !== "select") return { error: "That is not a dropdown. Click it to open it." };
    const wanted = option.trim().toLowerCase();
    const options = [...el.options];
    const match = options.find((o) => clean(o.text).toLowerCase() === wanted || o.value.toLowerCase() === wanted) || options.find((o) => o.text.toLowerCase().includes(wanted));
    if (!match || match.disabled) return { error: `There is no option ${quote(option)}.` };
    el.focus();
    if (el.multiple) match.selected = true;
    else el.value = match.value, el.selectedIndex = match.index;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { name: clean(match.text) };
  }

  function scroll(direction, id) {
    const canScroll = (el) => el.scrollHeight > el.clientHeight + 5 && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY);
    let box = document.scrollingElement;
    if (id) {
      const el = find(id);
      if (!el) return GONE;
      for (let n = el; n; n = parentOf(n)) if (n.nodeType === 1 && canScroll(n)) { box = n; break; }
    } else if (box.scrollHeight <= box.clientHeight + 5) {
      // La página no se mueve: se busca su zona desplazable más grande.
      const area = (el) => el.clientWidth * el.clientHeight;
      box = [...document.querySelectorAll("body *")].filter(canScroll).sort((a, b) => area(b) - area(a))[0] || box;
    }
    const before = box.scrollTop, page = box.clientHeight * 0.85;
    const top = { down: before + page, up: before - page, top: 0, bottom: box.scrollHeight }[direction];
    box.scrollTo({ top, behavior: "instant" });
    return { moved: Math.abs(box.scrollTop - before) > 1 };
  }

  // settle espera a que la página deje de cambiar.
  const settle = () => new Promise((resolve) => {
    let quiet = setTimeout(end, 350);
    const limit = setTimeout(end, 2500);
    const watcher = new MutationObserver(() => { clearTimeout(quiet); quiet = setTimeout(end, 350); });
    watcher.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    function end() { watcher.disconnect(); clearTimeout(quiet); clearTimeout(limit); resolve(true); }
  });

  // Los números no se repiten entre páginas: uno viejo nunca señala otra cosa.
  const start = (n) => { next = Math.max(next, n); };

  globalThis.ballena = { start, snapshot, info, focusInfo, locate, focusField, choose, scroll, settle, view };
})();
