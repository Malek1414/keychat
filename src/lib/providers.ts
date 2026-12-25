import type Anthropic from '@anthropic-ai/sdk'
import type OpenAI from 'openai'
import type { ChatCompletionContentPart, ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import type { Attachment, Message, ModelOption, Settings } from './types'

// The two SDKs are half of all the code, and only the first call to a provider needs
// one: they load then (at start-up for the keys that are saved, when the models are listed).
let OpenAISdk: typeof OpenAI | undefined
let AnthropicSdk: typeof Anthropic | undefined
const loadOpenAI = async () => (OpenAISdk ??= (await import('openai')).default)
const loadAnthropic = async () => (AnthropicSdk ??= (await import('@anthropic-ai/sdk')).default)

// Keys never leave the device except in the request to the provider itself,
// which is why the browser-access flags are on: there is no server in between.
async function openai(s: Settings) {
  return new (await loadOpenAI())({
    // Local servers (Ollama, LM Studio) don't need a key, but the SDK insists on one.
    apiKey: s.openaiKey || 'no-key',
    baseURL: s.openaiBaseUrl.trim().replace(/\/+$/, '') || undefined,
    dangerouslyAllowBrowser: true,
  })
}

// Grok speaks the OpenAI chat format, so it rides on the OpenAI SDK.
async function xai(s: Settings) {
  return new (await loadOpenAI())({ apiKey: s.xaiKey, baseURL: 'https://api.x.ai/v1', dangerouslyAllowBrowser: true })
}

async function anthropic(s: Settings) {
  return new (await loadAnthropic())({
    apiKey: s.anthropicKey,
    // The SDK appends /v1/messages itself, so accept URLs pasted with or without /v1.
    baseURL: s.anthropicBaseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '') || undefined,
    dangerouslyAllowBrowser: true,
  })
}

export const FALLBACK_MODELS: ModelOption[] = [
  { id: 'anthropic:claude-opus-5', provider: 'anthropic', model: 'claude-opus-5', label: 'Claude Opus 5', maxTokens: 64000 },
  { id: 'anthropic:claude-sonnet-5', provider: 'anthropic', model: 'claude-sonnet-5', label: 'Claude Sonnet 5', maxTokens: 64000 },
  { id: 'anthropic:claude-haiku-4-5', provider: 'anthropic', model: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', maxTokens: 64000 },
  { id: 'xai:grok-4', provider: 'xai', model: 'grok-4', label: 'Grok 4' },
  { id: 'openai:gpt-4o', provider: 'openai', model: 'gpt-4o', label: 'GPT-4o' },
  { id: 'openai:gpt-4o-mini', provider: 'openai', model: 'gpt-4o-mini', label: 'GPT-4o mini' },
]

const OPENAI_CHAT = /^(gpt-|o\d|chatgpt-)/
const OPENAI_SKIP =
  /(audio|realtime|tts|transcribe|image|search|embedding|instruct|moderation|codex|dall-e|whisper|computer-use|deep-research|-\d{4}-\d{2}-\d{2}$|-\d{4}$)/

function prettyOpenAI(id: string) {
  return id
    .replace(/^gpt-/, 'GPT-')
    .replace(/^chatgpt-/, 'ChatGPT-')
    .replace(/-mini$/, ' mini')
    .replace(/-nano$/, ' nano')
    .replace(/-pro$/, ' pro')
}

/** Lists the chat models each configured key can actually use. */
export async function listModels(s: Settings): Promise<ModelOption[]> {
  const out: ModelOption[] = []
  const jobs: Promise<void>[] = []

  if (s.anthropicKey) {
    jobs.push(
      (async () => {
        const found: ModelOption[] = []
        for await (const m of (await anthropic(s)).models.list({ limit: 100 })) {
          found.push({
            id: `anthropic:${m.id}`,
            provider: 'anthropic',
            model: m.id,
            label: m.display_name || m.id,
            maxTokens: m.max_tokens ?? undefined,
          })
        }
        out.push(...found)
      })().catch(() => {
        out.push(...FALLBACK_MODELS.filter((m) => m.provider === 'anthropic'))
      }),
    )
  }

  if (s.openaiKey || s.openaiBaseUrl.trim()) {
    const custom = Boolean(s.openaiBaseUrl.trim()) && !/api\.openai\.com/.test(s.openaiBaseUrl)
    jobs.push(
      (async () => {
        const found: (ModelOption & { created: number })[] = []
        for await (const m of (await openai(s)).models.list()) {
          if (!custom && (!OPENAI_CHAT.test(m.id) || OPENAI_SKIP.test(m.id))) continue
          found.push({
            id: `openai:${m.id}`,
            provider: 'openai',
            model: m.id,
            label: custom ? m.id : prettyOpenAI(m.id),
            created: m.created ?? 0,
          })
        }
        found.sort((a, b) => b.created - a.created)
        out.push(...found.map(({ created: _c, ...rest }) => rest))
      })().catch(() => {
        if (!custom) out.push(...FALLBACK_MODELS.filter((m) => m.provider === 'openai'))
      }),
    )
  }

  if (s.xaiKey) {
    jobs.push(
      (async () => {
        const found: (ModelOption & { created: number })[] = []
        for await (const m of (await xai(s)).models.list()) {
          if (!/^grok/.test(m.id) || /(image|imagine|vision-beta|-\d{4}$)/.test(m.id)) continue
          found.push({
            id: `xai:${m.id}`,
            provider: 'xai',
            model: m.id,
            label: m.id.replace(/^grok-/, 'Grok ').replace(/-/g, ' '),
            created: m.created ?? 0,
          })
        }
        found.sort((a, b) => b.created - a.created)
        out.push(...found.map(({ created: _c, ...rest }) => rest))
      })().catch(() => {
        out.push(...FALLBACK_MODELS.filter((m) => m.provider === 'xai'))
      }),
    )
  }

  await Promise.all(jobs)
  const order = { anthropic: 0, openai: 1, xai: 2 }
  return out.sort((a, b) => order[a.provider] - order[b.provider])
}

function textFileBlock(a: Attachment) {
  return `<file name="${a.name}">\n${a.text ?? ''}\n</file>`
}

function toOpenAI(messages: Message[], system: string): ChatCompletionMessageParam[] {
  const out: ChatCompletionMessageParam[] = []
  if (system.trim()) out.push({ role: 'system', content: system })
  for (const m of messages) {
    if (m.role === 'assistant') {
      if (m.content) out.push({ role: 'assistant', content: m.content })
      continue
    }
    const parts: ChatCompletionContentPart[] = []
    for (const a of m.attachments ?? []) {
      if (a.kind === 'image' && a.dataUrl) parts.push({ type: 'image_url', image_url: { url: a.dataUrl } })
      else if (a.kind === 'pdf' && a.dataUrl) parts.push({ type: 'file', file: { filename: a.name, file_data: a.dataUrl } })
      else if (a.kind === 'text') parts.push({ type: 'text', text: textFileBlock(a) })
    }
    if (m.content) parts.push({ type: 'text', text: m.content })
    out.push({ role: 'user', content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts })
  }
  return out
}

function base64Of(dataUrl: string) {
  return dataUrl.slice(dataUrl.indexOf(',') + 1)
}

function toAnthropic(messages: Message[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = []
  for (const m of messages) {
    if (m.role === 'assistant') {
      if (m.content) out.push({ role: 'assistant', content: m.content })
      continue
    }
    const blocks: Anthropic.ContentBlockParam[] = []
    for (const a of m.attachments ?? []) {
      if (a.kind === 'image' && a.dataUrl) {
        blocks.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: a.mime as Anthropic.Base64ImageSource['media_type'],
            data: base64Of(a.dataUrl),
          },
        })
      } else if (a.kind === 'pdf' && a.dataUrl) {
        blocks.push({
          type: 'document',
          title: a.name,
          source: { type: 'base64', media_type: 'application/pdf', data: base64Of(a.dataUrl) },
        })
      } else if (a.kind === 'text') {
        blocks.push({
          type: 'document',
          title: a.name,
          source: { type: 'text', media_type: 'text/plain', data: a.text ?? '' },
        })
      }
    }
    if (m.content) blocks.push({ type: 'text', text: m.content })
    out.push({ role: 'user', content: blocks })
  }
  return out
}

export interface StreamArgs {
  settings: Settings
  model: ModelOption
  messages: Message[]
  signal: AbortSignal
  onText: (delta: string) => void
  onThinking: () => void
}

export interface StreamResult {
  thoughtFor?: number
  notice?: string
}

export async function streamChat(a: StreamArgs): Promise<StreamResult> {
  const started = performance.now()
  let thinkingAt = 0
  let firstTextAt = 0
  const text = (d: string) => {
    if (!d) return
    if (!firstTextAt) firstTextAt = performance.now()
    a.onText(d)
  }
  const thoughtFor = () =>
    thinkingAt && firstTextAt ? Math.max(1, Math.round((firstTextAt - started) / 1000)) : undefined

  if (a.model.provider === 'xai') {
    if (!a.settings.xaiKey) throw new Error('Add an xAI API key in Settings to use Grok.')
    if (a.messages.some((m) => m.attachments?.some((x) => x.kind === 'pdf'))) {
      throw new Error('Grok can’t read PDFs here yet. Photos and text files work, or switch to a GPT or Claude model for PDFs.')
    }
    const stream = await (await xai(a.settings)).chat.completions.create(
      { model: a.model.model, messages: toOpenAI(a.messages, a.settings.systemPrompt), stream: true },
      { signal: a.signal },
    )
    for await (const chunk of stream) text(chunk.choices[0]?.delta?.content ?? '')
    return {}
  }

  if (a.model.provider === 'openai') {
    if (!a.settings.openaiKey && !a.settings.openaiBaseUrl.trim()) throw new Error('Add an OpenAI API key in Settings to use this model.')
    const stream = await (await openai(a.settings)).chat.completions.create(
      { model: a.model.model, messages: toOpenAI(a.messages, a.settings.systemPrompt), stream: true },
      { signal: a.signal },
    )
    for await (const chunk of stream) text(chunk.choices[0]?.delta?.content ?? '')
    return {}
  }

  if (!a.settings.anthropicKey) throw new Error('Add an Anthropic API key in Settings to use this model.')
  const stream = (await anthropic(a.settings)).messages.stream(
    {
      model: a.model.model,
      max_tokens: Math.min(a.model.maxTokens ?? 8192, 64000),
      ...(a.settings.systemPrompt.trim() ? { system: a.settings.systemPrompt } : {}),
      messages: toAnthropic(a.messages),
    },
    { signal: a.signal },
  )
  for await (const event of stream) {
    if (event.type === 'content_block_start' && event.content_block.type === 'thinking' && !thinkingAt) {
      thinkingAt = performance.now()
      a.onThinking()
    } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      text(event.delta.text)
    }
  }
  const final = await stream.finalMessage()
  if (final.stop_reason === 'refusal') return { thoughtFor: thoughtFor(), notice: 'The model declined to answer this request.' }
  if (final.stop_reason === 'max_tokens') return { thoughtFor: thoughtFor(), notice: 'The reply hit the maximum length and was cut off.' }
  return { thoughtFor: thoughtFor() }
}

/** Speech to text. Uses OpenAI's transcription models (what ChatGPT's dictation runs on). */
export async function transcribe(s: Settings, audio: Blob): Promise<string> {
  const ext = audio.type.includes('mp4') ? 'mp4' : audio.type.includes('ogg') ? 'ogg' : 'webm'
  const file = new File([audio], `voice.${ext}`, { type: audio.type || 'audio/webm' })
  const client = await openai(s)
  try {
    const r = await client.audio.transcriptions.create({ file, model: 'gpt-4o-transcribe' })
    return r.text.trim()
  } catch {
    const r = await client.audio.transcriptions.create({ file, model: 'whisper-1' })
    return r.text.trim()
  }
}

/** Text to speech for "Read aloud" and voice mode. Returns an object URL for an <audio> element. */
export async function speak(s: Settings, input: string, signal?: AbortSignal): Promise<string> {
  const r = await (await openai(s)).audio.speech.create(
    {
      model: 'gpt-4o-mini-tts',
      voice: s.voice || 'marin',
      input: input.slice(0, 4000),
      response_format: 'mp3',
    },
    { signal },
  )
  return URL.createObjectURL(await r.blob())
}

export function friendlyError(e: unknown): string {
  if ((AnthropicSdk && e instanceof AnthropicSdk.APIError) || (OpenAISdk && e instanceof OpenAISdk.APIError)) {
    if (e.status === 401) return 'That API key was rejected. Check it in Settings.'
    if (e.status === 429) return 'Rate limited or out of credits on this key. Try again shortly, or check your billing.'
    if (e.status === 404) return 'This model isn’t available on your key. Pick another model.'
    if (e.status && e.status >= 500) return 'The provider is having trouble right now. Try again in a moment.'
    const inner = (e.error as { error?: { message?: string } } | undefined)?.error?.message
    return inner || e.message
  }
  if (e instanceof Error) return e.message
  return 'Something went wrong.'
}
