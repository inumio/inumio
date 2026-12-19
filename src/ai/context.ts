import type { Message, PublicUser } from '../shared/types.js';
import type { ChatMessage } from './engine.js';
import { assistantReplyNames, stripSpeakerPrefix } from './prompt.js';
import type { VisionImage } from './vision.js';

/**
 * The room history that fits the context budget. Newest messages win; the latest
 * message is always kept even if it alone exceeds the estimate. Four characters
 * per token is the conservative estimate the app uses for planning, not a
 * tokenizer.
 */
export function roomMessages(
  messages: Message[],
  bot: PublicUser,
  maxTokens: number,
  reserve = 1500,
  images?: Map<string, VisionImage[]>,
  botAliases = '',
  visionTokenAllowance = 1200,
): ChatMessage[] {
  const budget = Math.max(400, maxTokens - reserve);
  const imageTokens =
    Number.isFinite(visionTokenAllowance) && visionTokenAllowance > 0
      ? Math.trunc(visionTokenAllowance)
      : 1200;
  const out: ChatMessage[] = [];
  const replyNames = assistantReplyNames(bot, botAliases);
  let used = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    const own = message.author.id === bot.id;
    // Human turns carry a speaker label because one `user` role covers the whole
    // room; the assistant role already identifies the bot, so repeating its name
    // only teaches the model to prefix its replies. Historical bot turns that
    // acquired the label are cleaned here too.
    const text = own
      ? stripSpeakerPrefix(message.body, replyNames)
      : `${message.author.displayName}: ${message.body}`;
    const messageImages = images?.get(message.id) ?? [];
    // The API accepts image parts on human turns only. The assistant's own picture
    // replies stay in the transcript as text; forwarding their attachments would put
    // `image_url` parts on an `assistant` message, which DeepSeek rejects with
    // "Image in assistant message is not supported" — and that 400 used to repeat on
    // every later turn because the old pictures never left the history.
    const forwardedImages = own ? [] : messageImages;
    const cost = Math.ceil(text.length / 4) + 4 + forwardedImages.length * imageTokens;
    if (out.length > 0 && used + cost > budget) break;
    out.unshift({
      role: own ? 'assistant' : 'user',
      content: forwardedImages.length > 0
        ? [
            { type: 'text' as const, text },
            ...forwardedImages.flatMap((image, position) => [
              {
                type: 'text' as const,
                text: `Image ${position + 1} — ${image.source}`,
              },
              {
                type: 'image_url' as const,
                image_url: { url: image.dataUrl },
              },
            ]),
          ]
        : text,
    });
    used += cost;
  }
  return out;
}
