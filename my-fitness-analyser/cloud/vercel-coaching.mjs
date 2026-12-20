import { setTimeout as delayUntil } from 'node:timers/promises';

const gateway = 'https://ai-gateway.vercel.sh/v1';
export const ergoModel = 'amazon/ergo-1.0';
const provider = 'bedrock';
const modelPage = 'https://vercel.com/ai-gateway/models/' + ergoModel;
const marginUsd = 0.01;
const decimal = value => typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
const tokenCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function hasFreeCredit(html) {
  // Use the visible provider row, excluding other models and embedded page data.
  const heading = /<h2\b[^>]*\bid="providers"[^>]*>[\s\S]*?<\/h2>/.exec(html);
  const section = heading ? html.slice(heading.index + heading[0].length).split(/<h[12]\b/, 1)[0] : '';
  const table = section?.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/)?.[1];
  const rows = [...(table?.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g) ?? [])]
    .filter(([, row]) => row.includes(`href="/ai-gateway/models/providers/${provider}"`));
  const labels = [...(rows[0]?.[1].matchAll(/\baria-label="Free Credit: ([^"]+)"/g) ?? [])];
  return rows.length === 1 && labels.length === 1 && labels[0][1] === 'Yes';
}

function price(pricing, required, optional) {
  const prices = required.map(field => decimal(pricing?.[field]));
  for (const field of [...required, ...optional]) {
    if (optional.includes(field) && Object.hasOwn(pricing ?? {}, field)) prices.push(decimal(pricing[field]));
    const tiers = pricing?.[field + '_tiers'];
    if (tiers !== undefined) {
      if (!Array.isArray(tiers) || !tiers.length) return NaN;
      prices.push(...tiers.map(tier => decimal(tier?.cost)));
    }
  }
  return Math.max(...prices);
}

function reasoningPrice(pricing) {
  if (pricing?.internal_reasoning === undefined && pricing?.internal_reasoning_tiers === undefined) return 0;
  return price(pricing, ['internal_reasoning'], []);
}

// Called with the existing coaching messages/schema, or with a tiny synthetic request.
export async function requestErgo({ key, billingVerified, fetcher = fetch, allowed, reserve, messages,
  responseFormat, maxTokens = 16384, reasoning = 'medium', signal: deadline, requestTimeout = 48000 }) {
  const started = performance.now();
  const attempt = { gateway: 'Vercel AI Gateway', model: ergoModel, provider, inputTokens: null, outputTokens: null, creditCostUsd: null };
  const finish = (error, content) => ({ attempt: { ...attempt, ...(error ? { error } : {}), elapsedMs: Math.round(performance.now() - started) }, content });
  if (!key || !billingVerified) return finish('Vercel free-credit billing configuration is unverified.');

  const options = { redirect: 'error', cache: 'no-store' };
  const auth = { authorization: 'Bearer ' + key };
  const phaseSignal = ms => deadline ? AbortSignal.any([deadline, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
  const preflight = phaseSignal(8000);
  const get = async (path, signal = preflight) => {
    const response = await fetcher(gateway + path, { ...options, headers: auth, signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
  let requestSent = false;
  try {
    const [catalog, credits, routes, eligibilityPage] = await Promise.all([
      get('/models?include_availability'), get('/credits'), get('/models/' + ergoModel + '/endpoints'),
      fetcher(modelPage, { ...options, signal: preflight }).then(response => response.ok ? response.text() : '')
    ]);
    if (!hasFreeCredit(eligibilityPage)) return finish('Vercel did not confirm free-credit eligibility for Ergo on Bedrock.');
    const model = catalog?.data?.find?.(entry => entry.id === ergoModel);
    const http = catalog?.request_context_availability?.http;
    const context = catalog?.evaluation_context;
    if (model?.model_eligibility?.status !== 'eligible' || model.model_eligibility.evaluated_runtime !== 'http' ||
      http?.status !== 'available' || context?.credential_mode !== 'runtime_default' ||
      context?.request_constraints !== 'default_only') return finish('Vercel did not confirm Ergo access for this team.');
    const balance = decimal(credits?.balance);
    if (!Number.isFinite(balance) || balance > 5 || credits.token_pass !== null)
      return finish('Vercel credit balance is incompatible with the verified free-credit configuration.');

    const endpoints = routes?.data?.id === ergoModel ? routes.data.endpoints : null;
    const endpoint = endpoints?.find?.(entry => entry.provider_name === provider && entry.status === 0);
    if (!endpoint || !['max_tokens', 'reasoning', ...(responseFormat ? ['structured_outputs'] : [])]
      .every(parameter => endpoint.supported_parameters?.includes(parameter))) return finish('The eligible Bedrock route is unavailable.');
    const pricing = endpoint.pricing;
    const regions = endpoint.inference_regions ?? [];
    const allPrices = [pricing, ...regions.map(region => region.pricing)];
    const inputPrice = Math.max(...allPrices.map(rates => price(rates, ['prompt'], ['input_cache_read', 'input_cache_write'])));
    const outputPrice = Math.max(...allPrices.map(rates => price(rates, ['completion'], []) + reasoningPrice(rates)));
    const body = JSON.stringify({ model: ergoModel, messages, max_tokens: maxTokens, reasoning: { effort: reasoning },
      ...(responseFormat ? { response_format: responseFormat } : {}), providerOptions: { gateway: { only: [provider] } } });
    // Count each request byte as a token and allow extra provider framing. Bedrock's
    // output cap includes reasoning, so all output tokens get the highest output rate.
    const inputBound = Buffer.byteLength(body) + 4096;
    if (!(inputPrice > 0 && outputPrice > 0) || !Number.isSafeInteger(endpoint.context_length) ||
      !Number.isSafeInteger(endpoint.max_completion_tokens) || !Number.isSafeInteger(maxTokens) || maxTokens <= 0 ||
      maxTokens > endpoint.max_completion_tokens ||
      inputBound + maxTokens > endpoint.context_length) return finish('Vercel pricing or token limits could not be bounded.');
    const maximum = Math.ceil((inputBound * inputPrice + maxTokens * outputPrice) * 1.1 * 1e9) / 1e9;
    if (!Number.isFinite(maximum) || maximum + marginUsd > balance)
      return finish('Vercel free credits cannot cover this request at current prices.');
    attempt.estimatedMaxCreditCostUsd = maximum;
    if (preflight.aborted || !await allowed()) return finish('Training sharing changed or the Vercel safety check expired.');
    if (preflight.aborted || !await reserve(balance - marginUsd, maximum))
      return finish('Vercel free credits could not be reserved for this request.');
    if (preflight.aborted || !await allowed() || preflight.aborted)
      return finish('Training sharing changed or the Vercel safety check expired.');

    const signal = phaseSignal(requestTimeout);
    requestSent = true;
    const response = await fetcher(gateway + '/chat/completions', { ...options, method: 'POST', signal,
      headers: { ...auth, 'content-type': 'application/json' }, body });
    attempt.httpStatus = response.status;
    const retryAfter = response.headers.get('retry-after');
    if (retryAfter) attempt.retryAfter = /^\d+$/.test(retryAfter) ? Number(retryAfter) : Math.ceil((Date.parse(retryAfter)-Date.now())/1000);
    if (!response.ok) return finish(`Vercel Ergo returned HTTP ${response.status}.`);
    const result = await response.json();
    const choice = result.choices?.[0];
    const complete=!result.error&&result.model===ergoModel&&choice?.finish_reason==='stop'&&typeof choice.message?.content==='string';
    if(['stop','length','content_filter','tool_calls'].includes(choice?.finish_reason))attempt.finishReason=choice.finish_reason;
    attempt.inputTokens = tokenCount(result.usage?.prompt_tokens);
    attempt.outputTokens = tokenCount(result.usage?.completion_tokens);
    attempt.reasoningTokens = tokenCount(result.usage?.completion_tokens_details?.reasoning_tokens);

    if(!complete&&!deadline)return finish('Vercel Ergo did not return a complete response.');
    if (/^gen_[a-z0-9]+$/i.test(result.id ?? '')) {
      attempt.generationId = result.id;
      const receiptSignal = phaseSignal(18000);
      let receipt;
      for (const delay of [0, 2000, 4000, 5000, 4000]) {
        if (delay) await delayUntil(delay, undefined, { signal: receiptSignal }).catch(() => {});
        if (receiptSignal.aborted) break;
        receipt = await get('/generation?id=' + result.id,
          AbortSignal.any([receiptSignal, AbortSignal.timeout(4000)])).catch(() => null);
        if (receipt?.data) break;
      }
      const usage = receipt?.data;
      if (usage?.id === result.id && usage.model === ergoModel && usage.provider_name === provider && usage.is_byok === false) {
        attempt.inputTokens ??= tokenCount(usage.native_tokens_prompt) ?? tokenCount(usage.tokens_prompt);
        attempt.reasoningTokens = tokenCount(usage.native_tokens_reasoning) ?? attempt.reasoningTokens;
        const completion = tokenCount(usage.tokens_completion);
        if (attempt.outputTokens === null && completion !== null && attempt.reasoningTokens !== null)
          attempt.outputTokens = completion + attempt.reasoningTokens;
        if (Number.isFinite(usage.total_cost) && usage.total_cost >= 0) attempt.creditCostUsd = usage.total_cost;
      }
    }
    if(!complete)return finish('Vercel Ergo did not return a complete response.');
    if (attempt.creditCostUsd === null || attempt.creditCostUsd > maximum)
      return finish('Vercel did not confirm the expected system route and bounded credit cost.');
    return finish(null, choice.message.content);
  } catch (error) {
    return finish(requestSent ? 'Vercel Ergo timed out or returned an unreadable response.' :
      /^HTTP \d{3}$/.test(error?.message) ? `Vercel safety API returned ${error.message}.` : 'Vercel safety checks could not complete.');
  }
}
