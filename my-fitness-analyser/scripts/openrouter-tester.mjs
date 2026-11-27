import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

try {
  process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const port = Number(process.argv[2] ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Use a port from 1 to 65535.');
const origin = 'http://127.0.0.1:' + port;
const base = 'https://openrouter.ai/api/v1';
const endpoint = base + '/chat/completions';
const keys = new Map();
for (let slot = 1; slot <= 10; slot++) {
  const id = slot === 1 ? 'OPENROUTER_API_KEY' : 'OPENROUTER_API_KEY_' + slot;
  const secret = process.env[id]?.trim();
  if (secret && ![...keys.values()].some(key => key.secret === secret)) {
    keys.set(id, { secret, label: id + ' (••••' + (secret.length > 4 ? secret.slice(-4) : '') + ')' });
  }
}
const pool = [...keys.keys()];
let nextSlot = 0;

class RequestError extends Error {}

async function readRequest(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 2_000_000) throw new RequestError('Keep the request under 2 MB.');
    chunks.push(chunk);
  }
  return parseJson(Buffer.concat(chunks).toString('utf8'));
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new RequestError('Enter valid JSON.');
  }
}

async function complete(input) {
  const { keyId, body } = input ?? {};
  const payload = typeof body === 'string' ? parseJson(body) : null;
  if (!payload || typeof payload.model !== 'string' || !payload.model.trim() ||
      !Array.isArray(payload.messages) || !payload.messages.length) {
    throw new RequestError('Include a model ID and at least one message.');
  }
  if (payload.stream) throw new RequestError('Set stream to false for this tester.');
  const rotate = keyId === 'rotate';
  if (!pool.length || (!rotate && !keys.has(keyId))) throw new RequestError('Select a configured key.');
  const attempts = [];
  const used = new Set();
  while (used.size < (rotate ? pool.length : 1)) {
    const id = rotate ? pool[nextSlot++ % pool.length] : keyId;
    if (used.has(id)) continue;
    used.add(id);
    const { secret, label } = keys.get(id);
    const attempt = { key: label };
    const started = performance.now();
    attempts.push(attempt);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(45000)
      });
      attempt.status = response.status;
      attempt.raw = (await response.text()).split(secret).join('[key redacted]');
      let data;
      try { data = JSON.parse(attempt.raw); } catch { /* Keep non-JSON responses visible. */ }
      const error = data?.error;
      attempt.retryable = [401, 402].includes(response.status) ||
        (response.status === 429 && !error?.metadata?.provider_name && /daily|per.day/i.test(error?.message ?? ''));
    } catch (error) {
      attempt.error = error.name === 'TimeoutError' ? 'OpenRouter timed out.' : 'Could not read the OpenRouter response.';
    } finally {
      attempt.elapsedMs = Math.round(performance.now() - started);
    }
    if (!attempt.retryable) break;
  }
  return { body, endpoint, attempts };
}

const nonce = randomBytes(18).toString('base64');
const tokens = readFileSync(new URL('../design/tokens.css', import.meta.url), 'utf8');
const page = `<!doctype html>
<html lang="en" data-theme="field-notes">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OpenRouter tester</title>
<link rel="stylesheet" href="/tokens.css">
<style nonce="${nonce}">
  * { box-sizing: border-box }
  body { margin: 0; background: var(--color-canvas); color: var(--color-text); font: 16px/1.5 var(--font-body) }
  header, main { width: min(1540px, 100%); margin: auto; padding-inline: clamp(16px, 4vw, 60px) }
  header { padding-block: 36px 22px }
  h1, h2, h3, p { margin: 0 }
  h1 { font: 700 clamp(30px, 4vw, 48px)/1.1 var(--font-display); letter-spacing: -.035em }
  h2 { font-size: 21px }
  h3 { font-size: 15px }
  .muted, small { color: var(--color-muted) }
  header p { margin-top: 8px }
  main { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; padding-bottom: 32px }
  section { background: var(--color-surface); border: 1px solid var(--color-divider); border-radius: var(--radius-panel); padding: clamp(16px, 2vw, 26px); min-width: 0 }
  form, .fields { display: grid; gap: 12px }
  .fields { grid-template-columns: minmax(0, 1fr) 145px }
  label { display: grid; gap: 4px; font-size: 14px }
  input, select, textarea, button { min-width: 0; min-height: var(--target-min); border: 1px solid var(--color-border); border-radius: var(--radius-control); padding: 8px 12px; font: inherit; color: inherit; background: var(--color-canvas) }
  textarea, pre, code { font: 13px/1.55 Consolas, monospace }
  textarea { width: 100%; min-height: 295px; resize: vertical; tab-size: 2 }
  :focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px }
  button { justify-self: start; color: var(--color-onAccent); background: var(--color-accent); border-color: transparent; font-weight: 700; cursor: pointer }
  button:disabled { opacity: .6; cursor: default }
  #status { margin-block: 4px 16px }
  #usage { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 16px }
  #usage div { padding: 8px 10px; background: var(--color-raised); border-radius: 8px }
  strong { display: block; font-size: 24px }
  pre { margin: 6px 0 14px; padding: 12px; background: var(--color-canvas); border-radius: 8px; max-height: 440px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere }
  summary { cursor: pointer; overflow-wrap: anywhere; padding-block: 6px }
  .error { color: var(--color-danger) }
  @media (max-width: 790px) { main { grid-template-columns: 1fr } }
  @media (max-width: 450px) { .fields { grid-template-columns: 1fr } }
</style>
<header>
  <h1>OpenRouter tester</h1>
  <p class="muted">Send a chat request with one key or test local key rotation.</p>
</header>
<main>
  <section aria-labelledby="request-title">
    <form id="request">
      <h2 id="request-title">Request</h2>
      <code>POST ${endpoint}</code>
      <label>API key<select id="key" required></select></label>
      <small id="key-note">Keys are identified by environment variable and masked suffix.</small>
      <div class="fields">
        <label>Model ID<input id="model" list="models" spellcheck="false"><datalist id="models"></datalist></label>
        <label>Max output tokens<input id="limit" type="number" min="1" step="1"></label>
      </div>
      <label>Request JSON<textarea id="body" spellcheck="false" wrap="off" required></textarea></label>
      <small id="estimate"></small>
      <button id="send" type="submit" disabled>Send request</button>
      <small>Requests use your OpenRouter quota and may incur charges.</small>
    </form>
  </section>
  <section aria-labelledby="response-title">
    <h2 id="response-title">Response</h2>
    <p id="status" class="muted" role="status">Send a request to see its result.</p>
    <div id="result"></div>
  </section>
</main>
<script nonce="${nonce}">
const byId = id => document.getElementById(id);
const form = byId('request');
const key = byId('key');
const body = byId('body');
const model = byId('model');
const limit = byId('limit');
const send = byId('send');
const status = byId('status');
const result = byId('result');

function describePayload() {
  try {
    const payload = JSON.parse(body.value);
    model.value = payload.model ?? '';
    limit.value = payload.max_tokens ?? '';
    const messages = payload.messages;
    const textOnly = Array.isArray(messages) && messages.every(message => typeof message?.content === 'string');
    byId('estimate').textContent = textOnly
      ? 'Text-only input estimate: ~' + Math.ceil(messages.map(message => message.content).join('').length / 4) + ' tokens. Actual usage appears after sending.'
      : 'Actual input token usage appears after sending.';
  } catch {
    byId('estimate').textContent = 'Enter valid request JSON.';
  }
}

body.value = JSON.stringify({
  model: 'openrouter/free',
  messages: [{ role: 'user', content: 'Explain API key rotation in two short sentences.' }],
  max_tokens: 256
}, null, 2);
describePayload();
body.addEventListener('input', describePayload);
for (const [field, name] of [[model, 'model'], [limit, 'max_tokens']]) {
  field.addEventListener('change', () => {
    try {
      const payload = JSON.parse(body.value);
      if (field === limit && field.value === '') delete payload[name];
      else payload[name] = field === limit ? field.valueAsNumber : field.value.trim();
      body.value = JSON.stringify(payload, null, 2);
      describePayload();
    } catch {
      byId('estimate').textContent = 'Fix the request JSON before using the model and token controls.';
    }
  });
}

function add(parent, tag, text, id) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (id) element.id = id;
  parent.append(element);
  return element;
}

async function getJson(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

getJson('/keys').then(keys => {
  for (const { id, label } of keys) key.add(new Option(label, id));
  if (keys.length) key.add(new Option('Rotate keys', 'rotate'));
  else key.add(new Option('No keys configured', ''));
  send.disabled = !keys.length;
  if (!keys.length) byId('key-note').textContent = 'Set OPENROUTER_API_KEY in .env and restart the tester.';
}).catch(error => { byId('key-note').textContent = error.message; });

getJson('/models').then(models => {
  byId('models').replaceChildren(...models.map(id => new Option(id)));
}).catch(() => { model.placeholder = 'Enter an OpenRouter model ID'; });

form.addEventListener('submit', async event => {
  event.preventDefault();
  send.disabled = true;
  status.className = 'muted';
  status.textContent = 'Waiting for OpenRouter…';
  result.replaceChildren();
  try {
    const report = await getJson('/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OpenRouter-Tester': '1' },
      body: JSON.stringify({ keyId: key.value, body: body.value })
    });
    const last = report.attempts.at(-1);
    let data;
    try { data = JSON.parse(last.raw); } catch { /* The raw body remains available. */ }
    const failed = !last.status || last.status >= 400 || data?.error || data?.choices?.[0]?.error;
    status.className = failed ? 'error' : 'muted';
    status.textContent = last.error ?? ('HTTP ' + last.status + ' · ' + last.elapsedMs + ' ms · ' + (data?.model ?? 'No served model reported') + (data?.provider ? ' · ' + data.provider : ''));
    const usage = add(result, 'div', '', 'usage');
    for (const [label, field] of [['Input tokens', 'prompt_tokens'], ['Output tokens', 'completion_tokens'], ['Total tokens', 'total_tokens']]) {
      const metric = add(usage, 'div', label);
      add(metric, 'strong', data?.usage?.[field] ?? '—');
    }
    const output = data?.choices?.[0]?.message?.content ?? data?.error?.message ?? data?.choices?.[0]?.error?.message;
    if (typeof output === 'string' && output) {
      add(result, 'h3', 'Model output');
      add(result, 'pre', output);
    }
    add(result, 'h3', 'Request attempts');
    for (const attempt of report.attempts) {
      const details = add(result, 'details', '');
      details.open = attempt === last;
      add(details, 'summary', attempt.key + ' · ' + (attempt.status ? 'HTTP ' + attempt.status : 'Connection error') + ' · ' + attempt.elapsedMs + ' ms');
      add(details, 'pre', attempt.raw ?? attempt.error ?? 'Empty response body');
    }
    const sent = add(result, 'details', '');
    add(sent, 'summary', 'Exact JSON sent');
    add(sent, 'pre', report.body);
  } catch (error) {
    status.className = 'error';
    status.textContent = error.message;
  } finally {
    send.disabled = false;
  }
});
</script>
</html>`;

function reply(response, status, data, type = 'application/json') {
  response.writeHead(status, {
    'Content-Type': type + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'`
  });
  response.end(type === 'application/json' ? JSON.stringify(data) : data);
}

createServer(async (request, response) => {
  if (request.headers.host !== '127.0.0.1:' + port) return reply(response, 403, { error: 'Use ' + origin });
  try {
    if (request.method === 'GET') {
      if (request.url === '/') return reply(response, 200, page, 'text/html');
      if (request.url === '/tokens.css') return reply(response, 200, tokens, 'text/css');
      if (request.url === '/keys') {
        return reply(response, 200, pool.map(id => ({ id, label: keys.get(id).label })));
      }
      if (request.url === '/models') {
        const catalog = await fetch(base + '/models', { signal: AbortSignal.timeout(8000), redirect: 'error' });
        if (!catalog.ok) throw new Error('Model catalog unavailable');
        return reply(response, 200, (await catalog.json()).data.map(model => model.id).sort());
      }
    }
    if (request.method === 'POST' && request.url === '/send') {
      if (request.headers.origin !== origin || request.headers['x-openrouter-tester'] !== '1') {
        return reply(response, 403, { error: 'Send requests from the local tester page.' });
      }
      return reply(response, 200, await complete(await readRequest(request)));
    }
    return reply(response, 404, { error: 'Page not found.' });
  } catch (error) {
    if (error instanceof RequestError) return reply(response, 400, { error: error.message });
    return reply(response, 502, { error: 'Could not complete the tester request.' });
  }
}).listen(port, '127.0.0.1', () => console.log('OpenRouter tester: ' + origin));
