// Conexión con DeepSeek. La clave solo se envía a api.deepseek.com.

const BASE = "https://api.deepseek.com";
export const KEYS_PAGE = "https://platform.deepseek.com/api_keys";
export const TOP_UP_PAGE = "https://platform.deepseek.com/top_up";

// Precios por millón de tokens, consultados en diciembre de 2026.
export const MODELS = {
  "deepseek-flash": { label: "Flash: fast and cheap", images: true, hit: 0.003, miss: 0.15, output: 0.6 },
  "deepseek-v4-pro": { label: "V4 Pro: more capable, slower", hit: 0.022, miss: 0.66, output: 1.98 },
};

export const PICTURE_MODEL = "deepseek-flash"; // V4 Pro no admite imágenes

// DeepSeek cobra el doble en estas horas (UTC) de lunes a viernes.
export function peakHour(date) {
  const hour = date.getUTCHours(), day = date.getUTCDay();
  return day > 0 && day < 6 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
}

export function costOf(model, usage, date = new Date()) {
  const price = MODELS[model], hit = usage?.prompt_cache_hit_tokens || 0, miss = Math.max(0, (usage?.prompt_tokens || 0) - hit);
  return (hit * price.hit + miss * price.miss + (usage?.completion_tokens || 0) * price.output) / 1e6 * (peakHour(date) ? 2 : 1);
}

async function failure(response) {
  const detail = await response.json().then((b) => b.error?.message || "", () => "");
  const text = {
    401: "DeepSeek rejected the API key. Check it in the settings.",
    402: `Your DeepSeek account has no balance. Add credit at ${TOP_UP_PAGE}`,
    429: "DeepSeek is receiving too many requests. Try again in a moment.",
  }[response.status] || (response.status >= 500 ? "DeepSeek is having problems. Try again in a moment." : `DeepSeek error ${response.status}`);
  return Object.assign(new Error(detail && ![401, 402].includes(response.status) ? `${text} (${detail.slice(0, 300)})` : text), { status: response.status });
}

// checkKey comprueba la clave sin gastar tokens y dice si hay saldo.
export async function checkKey(key) {
  const response = await fetch(BASE + "/user/balance", { headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(20000) })
    .catch(() => { throw new Error("Could not connect to DeepSeek. Check your internet connection."); });
  if (!response.ok) throw await failure(response);
  return (await response.json()).is_available !== false;
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});

// chat pide el siguiente paso. Reintenta solo los fallos pasajeros.
export async function chat({ key, model, messages, tools, signal }) {
  const body = JSON.stringify({ model, messages, tools, tool_choice: "auto", max_tokens: 8000, thinking: { type: "enabled" }, reasoning_effort: "low" });
  for (let tries = 0; ; tries++) {
    let error;
    try {
      const response = await fetch(BASE + "/chat/completions", {
        method: "POST", body, headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
      });
      if (response.ok) {
        const data = await response.json();
        const choice = data.choices?.[0];
        if (!choice?.message) throw new Error("DeepSeek sent an empty answer.");
        return { message: choice.message, finish: choice.finish_reason, usage: data.usage };
      }
      error = await failure(response);
    } catch (err) {
      if (signal.aborted) throw err;
      error = err instanceof TypeError ? new Error("Could not connect to DeepSeek. Check your internet connection.") : err.name === "TimeoutError" ? new Error("DeepSeek took too long to answer.") : err;
    }
    if (tries >= 2 || (error.status && error.status !== 429 && error.status < 500)) throw error;
    await sleep(1500 * 2 ** tries, signal);
  }
}
