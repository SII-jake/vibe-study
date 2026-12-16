/**
 * 选区翻译（用户 2026-12-16）：把选中的一段连同它所在段落的上下文交给模型，
 * 只取译文，不写进会话——它是一次性工具，不是新一轮对话。
 *
 * 带上上下文是因为选中的词单独看常有歧义（interest、bank、table），词义只能从
 * 它出现的句子里定。
 */
import { streamMessage } from '../api/client.js'
import type { CreateMessageRequest } from '../api/types.js'
import type { Locale } from '../settings.js'
import { targetLanguageOf, useTranslateStore } from '../../components/messages/translateState.js'

const TRANSLATE_SYSTEM = '你是专业翻译。依据上下文确定词义与语气，只输出译文，不解释、不加引号。'

/** 上下文上限：够定词义即可，再长只是多烧 token */
export const MAX_CONTEXT = 1500

export type TranslateInput = {
  /** 待翻译的选区原文 */
  text: string
  /** 选区所在段落的文字，只供模型判断词义 */
  context: string
  /** 译文语言（中文 / English） */
  target: string
}

export const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max)}…`

export const translatePromptOf = ({ text, context, target }: TranslateInput): string =>
  [
    `请把【待翻译】部分翻译成${target}，只输出译文，不要解释。`,
    context === ''
      ? null
      : `【上下文】（只用来判断词义与语气，不要翻译）\n${clip(context, MAX_CONTEXT)}`,
    `【待翻译】\n${text}`,
  ]
    .filter((part): part is string => part !== null)
    .join('\n\n')

export const buildTranslateRequest = (input: TranslateInput): CreateMessageRequest => ({
  model: 'deepseek-flash',
  system: TRANSLATE_SYSTEM,
  messages: [{ role: 'user', content: [{ type: 'text', text: translatePromptOf(input) }] }],
  // 翻译不需要思考与联网搜索
  thinking: { type: 'disabled' },
  tools: [],
  safety_check: { level: 'high' },
})

/** 流式取译文：逐段吐出文本增量 */
export async function* streamTranslation(
  input: TranslateInput,
  signal: AbortSignal,
  taskId: string,
): AsyncGenerator<string> {
  const events = streamMessage('', buildTranslateRequest(input), signal, taskId)
  for await (const event of events) {
    if (event.type === 'content_block_start' && event.content_block.type === 'text') {
      if (event.content_block.text !== '') yield event.content_block.text
      continue
    }
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      yield event.delta.text
    }
  }
}

const newTranslateId = () =>
  `tr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

/**
 * 发起一次翻译并打开浮层。
 *
 * 同一段原文已经翻过：直接重开浮层，不再问模型一次（失败过的才重试）。
 * 关掉浮层不会中断请求——译文仍会落库，点原文上的记号能再打开。
 */
export function startTranslate(input: {
  messageId: string
  anchorText: string
  context: string
  rect: DOMRect
  locale: Locale
}): string {
  const store = useTranslateStore.getState()
  const existing = store.anchors.find(
    (anchor) => anchor.messageId === input.messageId && anchor.anchorText === input.anchorText,
  )
  if (existing && store.results[existing.id]?.status !== 'error') {
    store.open(existing.id, input.rect)
    return existing.id
  }

  const id = existing?.id ?? newTranslateId()
  const target = targetLanguageOf(input.anchorText, input.locale)
  if (!existing) {
    store.add({
      id,
      messageId: input.messageId,
      anchorText: input.anchorText,
      target: target.label,
    })
  }
  store.begin(id)
  store.open(id, input.rect)

  const controller = new AbortController()
  void (async () => {
    try {
      for await (const chunk of streamTranslation(
        { text: input.anchorText, context: input.context, target: target.label },
        controller.signal,
        id,
      )) {
        useTranslateStore.getState().append(id, chunk)
      }
      useTranslateStore.getState().finish(id)
    } catch (cause) {
      useTranslateStore.getState().fail(id, cause instanceof Error ? cause.message : String(cause))
    }
  })()
  return id
}
