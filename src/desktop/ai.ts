// The pilot's own AI, for the summary and POH import.
//
// The Worker's AI code (worker/summary.ts, worker/pohImport.ts) talks to Claude through
// the Anthropic SDK's messages.create. For Claude, the desktop gives it the real SDK with
// the pilot's key. For ChatGPT, Gemini and Ollama it gives it a look-alike that turns the
// same request into theirs and their answer back into Claude's shape, so the prompts,
// checks and JSON schemas are the same whichever AI is used.
import Anthropic from '@anthropic-ai/sdk';
import { externalFetch } from './http';
import { providerInfo, type AiProvider } from '../lib/desktopPrefs';

export interface AiSetup {
  provider: AiProvider;
  model: string;
  key: string;
  ollamaUrl: string;
}

type Body = {
  model: string;
  max_tokens: number;
  system?: string;
  messages: { role: 'user' | 'assistant'; content: string | Part[] }[];
  output_config?: { format?: { type: 'json_schema'; schema: Record<string, unknown> } };
};
type Part = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };
type Answer = { model: string; stop_reason: 'end_turn' | 'max_tokens' | 'refusal'; content: { type: 'text'; text: string }[] };

/** A client the Worker code can use as if it were Anthropic's. */
export function aiClient(ai: AiSetup): Anthropic {
  if (ai.provider === 'claude') {
    return new Anthropic({ apiKey: ai.key, dangerouslyAllowBrowser: true, fetch: externalFetch as typeof fetch, maxRetries: 1, timeout: 180_000 });
  }
  const create = async (body: Body): Promise<Answer> => {
    try {
      if (ai.provider === 'gemini') return await gemini(ai, body);
      return await openAiStyle(ai, body);
    } catch (e) {
      if (e instanceof Anthropic.APIError) throw e;
      throw new Anthropic.APIConnectionError({ message: e instanceof Error ? e.message : String(e) });
    }
  };
  return { messages: { create }, beta: { messages: { create } } } as unknown as Anthropic;
}

/** The AI's name, for messages ("ChatGPT couldn’t do this…"). */
export const aiName = (p: AiProvider) => ({ none: 'AI', claude: 'Claude', openai: 'ChatGPT', gemini: 'Gemini', ollama: 'Ollama' })[p];
export const modelFor = (ai: Pick<AiSetup, 'provider' | 'model'>) => ai.model.trim() || providerInfo(ai.provider).defaultModel;

function apiError(status: number, text: string): Error {
  return new Anthropic.APIError(status, undefined, `${status} ${text.slice(0, 200)}`, new Headers());
}

const textOf = (c: string | Part[]) => (typeof c === 'string' ? c : c.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n'));

// ---- ChatGPT (OpenAI) and Ollama (its OpenAI-style address) ----

async function openAiStyle(ai: AiSetup, body: Body): Promise<Answer> {
  const ollama = ai.provider === 'ollama';
  const url = ollama ? `${ai.ollamaUrl.replace(/\/+$/, '')}/v1/chat/completions` : 'https://api.openai.com/v1/chat/completions';
  const messages = [
    ...(body.system ? [{ role: ollama ? 'system' : 'developer', content: body.system }] : []),
    ...body.messages.map((m) => ({
      role: m.role,
      content: typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text'
        ? { type: 'text', text: p.text }
        : { type: 'image_url', image_url: { url: `data:${p.source.media_type};base64,${p.source.data}` } })),
    })),
  ];
  const schema = body.output_config?.format?.schema;
  const req: Record<string, unknown> = {
    model: body.model,
    messages,
    // Thinking models count their thinking in this too, so leave room.
    ...(ollama ? { max_tokens: body.max_tokens } : { max_completion_tokens: Math.max(body.max_tokens * 4, 16_000) }),
    ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema, strict: true } } } : {}),
  };
  const r = await externalFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(ollama ? {} : { Authorization: `Bearer ${ai.key}` }) },
    body: JSON.stringify(req),
  });
  if (!r.ok) throw apiError(r.status === 404 && ollama ? 400 : r.status, await r.text().catch(() => ''));
  const j = (await r.json()) as { model?: string; choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }[] };
  const c = j.choices?.[0];
  const stop = c?.message?.refusal || c?.finish_reason === 'content_filter' ? 'refusal' : c?.finish_reason === 'length' ? 'max_tokens' : 'end_turn';
  return { model: j.model ?? body.model, stop_reason: stop, content: [{ type: 'text', text: c?.message?.content ?? '' }] };
}

// ---- Gemini (Google) ----

async function gemini(ai: AiSetup, body: Body): Promise<Answer> {
  const schema = body.output_config?.format?.schema;
  const req = {
    ...(body.system ? { systemInstruction: { parts: [{ text: body.system }] } } : {}),
    contents: body.messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: typeof m.content === 'string' ? [{ text: m.content }] : m.content.map((p) => (p.type === 'text'
        ? { text: p.text }
        : { inlineData: { mimeType: p.source.media_type, data: p.source.data } })),
    })),
    generationConfig: {
      // Thinking counts toward this, so leave room.
      maxOutputTokens: Math.max(body.max_tokens * 4, 32_768),
      ...(schema ? { responseMimeType: 'application/json', responseJsonSchema: schema } : {}),
    },
  };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(body.model)}:generateContent`;
  const r = await externalFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': ai.key }, body: JSON.stringify(req) });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    // Google says 400 "API key not valid" for a wrong key.
    throw apiError(r.status === 400 && /API key/i.test(t) ? 401 : r.status, t);
  }
  const j = (await r.json()) as {
    modelVersion?: string;
    promptFeedback?: { blockReason?: string };
    candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  };
  const c = j.candidates?.[0];
  const text = (c?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
  const blocked = !!j.promptFeedback?.blockReason || ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'RECITATION'].includes(c?.finishReason ?? '');
  return { model: j.modelVersion ?? body.model, stop_reason: blocked ? 'refusal' : c?.finishReason === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn', content: [{ type: 'text', text }] };
}

/** For Settings → AI → Test: a tiny request that shows the key and model work. */
export async function testAi(ai: AiSetup): Promise<string> {
  const client = aiClient(ai);
  const msg = await client.messages.create({ model: modelFor(ai), max_tokens: 200, messages: [{ role: 'user', content: 'Reply with the single word: ready' }] });
  const said = msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('').trim();
  return `${aiName(ai.provider)} answered “${said.slice(0, 40) || '(nothing)'}” using ${msg.model}.`;
}
export { textOf };
