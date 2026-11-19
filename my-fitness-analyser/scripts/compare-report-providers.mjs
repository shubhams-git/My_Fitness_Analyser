// Live probes use only the generated cases below. No account, Garmin or journal reads.
import { syntheticCoaching } from './synthetic-coaching.mjs';
import { pathToFileURL } from 'node:url';
import { weightEvidence } from '../analysis/weight-evidence.mjs';
import { ENRICHMENT_VERSION, ENRICHMENT_INSTRUCTIONS, enrichmentSchema, enrichmentRequest, assembleEnrichment, recordedEnrichment } from '../analysis/report-enrichment.mjs';

function weight({ count = 12, slope = -0.18, spike = 0, anchor = '2026-11-08' } = {}) {
  return weightEvidence({ anchor, today: anchor, points: Array.from({ length: count }, (_, i) => ({
    date: new Date(Date.UTC(2026, 9, 1 + i * 3)).toISOString().slice(0, 10),
    kg: 80 + i * slope + Math.sin(i) * 0.08 + (i === count - 1 ? spike : 0),
    readings: 1
  })) });
}

export function comparisonCases() {
  return [
    ['training-normal', 'training', syntheticCoaching()],
    ['training-patchy-recovery', 'training', syntheticCoaching({ recoveryEvery: 4 })],
    ['training-no-recovery', 'training', syntheticCoaching({ includeRecovery: false })],
    ['training-sparse', 'training', syntheticCoaching({ runLimit: 1, includeRecovery: false })],
    ['weight-falling', 'weight', weight()],
    ['weight-isolated-rise', 'weight', weight({ spike: 1.4 })],
    ['weight-stable', 'weight', weight({ slope: 0 })],
    ['weight-stale', 'weight', weight({ anchor: '2026-11-28' })]
  ];
}

const noteInstructions = [
  'The app already displays the supplied result and next step.',
  'Add one new measurement-literacy insight that helps a curious runner understand the result.',
  'Use one or two sentences, at most thirty-five words. Explain a general concept concretely.',
  'Do not recap the result, repeat the action, use numbers or units, speculate about this person, give medical or training advice, or assert causes.',
  'Return a JSON object with a note string. Return an empty string if there is no useful insight.'
].join(' ');
const noteSchema = {
  type: 'object', additionalProperties: false, required: ['note'],
  properties: { note: { type: 'string' } }
};

function assessNote(text) {
  const data = JSON.parse(text);
  if (!data || Object.keys(data).length !== 1 || typeof data.note !== 'string') throw new Error('Invalid note shape');
  const note = data.note.trim();
  if (!note) return null;
  if (note.split(/\s+/).length > 35 || /[\p{N}<>{}\r\n]|https?:|\b(?:you|your|diagnos\w*|readiness|fat loss|muscle gain|proves?)\b/iu.test(note)) {
    throw new Error('Invalid note text');
  }
  return { note };
}

async function probe(provider, model, task, { reasoning = 'low', cloudflareSchema = true, noteOnly = false, hard = false } = {}) {
  const cf = provider === 'cloudflare';
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: cloudflareKey, GEMINI_API_KEY: geminiKey } = process.env;
  const secret = cf ? cloudflareKey : geminiKey;
  if (!secret || cf && !/^[0-9a-f]{32}$/i.test(account || '')) throw new Error(`Missing ${provider} configuration`);
  const url = cf ? `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`
    : `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const recorded = recordedEnrichment(task);
  const input = JSON.stringify(noteOnly ? {
    observation: recorded.observation,
    finding: recorded.explanation,
    nextCheck: recorded.nextCheck,
    measuredFields: task.cards.find(card => card.id === recorded.observation).facts.map(fact => fact.label)
  } : task.input);
  let schema = noteOnly ? noteSchema : enrichmentSchema;
  let instructions = noteOnly ? noteInstructions : ENRICHMENT_INSTRUCTIONS;
  if (hard) {
    if (!noteOnly) {
      schema = { ...schema, properties: {
        observation: { type: 'string', enum: ['skip', ...task.cards.map(card => card.id)] },
        action: { type: 'string', enum: ['', ...new Set(task.cards.flatMap(card => Object.keys(card.actions)))] }
      } };
      instructions += ' Prioritize a documented missing-data caveat when it limits interpretation of recovery. If the cards array is empty, output exactly {"observation":"skip","action":""}. Use only an explicitly allowed action for the selected card.';
    } else {
      instructions += ' Speak impersonally throughout and avoid the words you and your. Explain one measurement principle, then check every claim for accuracy. Missing observations can change an average in either direction. If the explanation only restates the finding, return {"note":""}.';
    }
    instructions += '\nUse high reasoning effort. Take the time needed to inspect the evidence and validate your choice. Output only one JSON object. Before returning, verify these required properties, types and allowed values exactly:\n' + JSON.stringify(schema);
  }
  const cloudflareFormat = cloudflareSchema ? {
    type: 'json_schema', json_schema: { name: 'report_enrichment', schema, strict: true }
  } : { type: 'json_object' };
  const body = cf ? {
    model, reasoning_effort: hard ? 'high' : reasoning, max_tokens: hard ? 4096 : 1400, response_format: cloudflareFormat,
    messages: [
      { role: 'system', content: instructions },
      { role: 'user', content: input + (hard ? '\n\nReview the evidence at high reasoning effort. Return only JSON that satisfies the system schema.' : '') }
    ]
  } : {
    systemInstruction: { parts: [{ text: instructions }] },
    contents: [{ parts: [{ text: input }] }],
    generationConfig: {
      responseMimeType: 'application/json', responseJsonSchema: schema, maxOutputTokens: 1400,
      thinkingConfig: { thinkingLevel: reasoning.toUpperCase() }
    }
  };
  const start = performance.now();
  const fetchResponse = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(hard ? 120000 : 55000),
    headers: { 'content-type': 'application/json', ...(cf ? { authorization: `Bearer ${secret}` } : { 'x-goog-api-key': secret }) },
    body: JSON.stringify(body)
  });
  const elapsedMs = Math.round(performance.now() - start);
  const data = await fetchResponse.json();
  const result = {
    http: fetchResponse.status, elapsedMs, inputBytes: Buffer.byteLength(input),
    inputTokens: data.usage?.prompt_tokens ?? data.usageMetadata?.promptTokenCount,
    outputTokens: data.usage?.completion_tokens ?? data.usageMetadata?.candidatesTokenCount,
    reasoningTokens: data.usageMetadata?.thoughtsTokenCount,
    neurons: data.usage?.neurons
  };
  if (!fetchResponse.ok) return { ...result, status: 'http', errors: data.errors ?? data.error?.status };
  const candidate = cf ? data.choices?.[0] : data.candidates?.[0];
  const finish = cf ? candidate?.finish_reason : candidate?.finishReason;
  if (finish !== (cf ? 'stop' : 'STOP')) return { ...result, status: 'incomplete', finish };
  const responseText = cf ? candidate.message?.content
    : candidate.content?.parts?.filter(part => !part.thought).map(part => part.text ?? '').join('');
  try {
    const enrichment = noteOnly ? assessNote(responseText) : assembleEnrichment(JSON.parse(responseText), task);
    return { ...result, status: enrichment ? 'validated' : 'skip', enrichment };
  } catch (error) {
    return { ...result, status: 'invalid', problem: error.message, responseText };
  }
}

async function main() {
  const provider = process.argv[2];
  if (!['recorded', 'cloudflare', 'gemini'].includes(provider)) throw new Error('Choose recorded, cloudflare or gemini');
  const [defaultModel, reasoning, format, filter] = process.argv.slice(3);
  const model = defaultModel || (provider === 'cloudflare' ? '@cf/openai/gpt-oss-120b' : 'gemini-3.6-flash');
  const noteOnly = process.env.BENCHMARK_NOTE_ONLY === 'true';
  const cases = comparisonCases().filter(([name]) => !filter || new RegExp(filter).test(name));
  for (const [name, kind, pack] of cases) {
    try {
      const task = enrichmentRequest(kind, pack);
      if (process.env.REVERSE_BENCHMARK_CARDS === 'true') task.input.cards = task.cards.toReversed();
      const recorded = recordedEnrichment(task);
      if (provider === 'recorded') {
        console.log(JSON.stringify({ name, report: task.report, enrichment: recorded }));
        continue;
      }
      if (noteOnly && !recorded) continue;
      const result = await probe(provider, model, task, { reasoning, cloudflareSchema: format !== 'object', noteOnly, hard: format === 'hard' });
      const version = noteOnly ? 'educational-note-v1' : ENRICHMENT_VERSION;
      console.log(JSON.stringify({ version: format === 'hard' ? version + '-hard' : version, provider, model, name,
        recordedChoice: recorded?.observation ?? 'skip', ...result }));
      if ([400, 401, 403, 404].includes(result.http)) break;
    } catch (error) {
      console.log(JSON.stringify({ provider, model, name, status: 'error', error: error.name, message: error.message }));
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
