export interface GradeCommandTarget {
  clanId?: string;
  channelId: string;
  messageId: string;
  source: 'link' | 'id' | 'reply';
}

export type ParsedGradeCommand =
  | { matched: false }
  | { matched: true; target: GradeCommandTarget | null; error?: string };

export interface CommandMessageContext {
  text: string;
  channelId?: string;
  references?: Array<{ message_ref_id?: string }>;
}

const COMMAND_PREFIX_RE = /^!(grade|cham)(?:\s+([\s\S]*))?$/i;
const URL_RE = /https?:\/\/[^\s)>\]"']+/i;
const SNOWFLAKE_RE = /^\d{10,25}$/;

/**
 * Parse a Mezon message link such as:
 *   https://mezon.ai/chat/clans/<clanId>/channels/<channelId>?messageId=<messageId>
 * Also supports thread paths:
 *   https://mezon.ai/chat/clans/<clanId>/channels/<channelId>/threads/<threadId>?messageId=<messageId>
 */
export function parseMezonMessageLink(rawUrl: string): Omit<GradeCommandTarget, 'source'> | null {
  try {
    const cleaned = rawUrl.replace(/[.,;!?]+$/, '');
    const url = new URL(cleaned);

    const messageId =
      url.searchParams.get('messageId') ||
      url.searchParams.get('message_id') ||
      url.searchParams.get('msgId') ||
      '';
    if (!SNOWFLAKE_RE.test(messageId)) return null;

    const clanMatch = url.pathname.match(/\/clans\/(\d+)/i);
    const threadMatch = url.pathname.match(/\/threads\/(\d+)/i);
    const channelMatch = url.pathname.match(/\/channels\/(\d+)/i);

    const channelId = threadMatch?.[1] || channelMatch?.[1] || '';
    if (!SNOWFLAKE_RE.test(channelId)) return null;

    return {
      clanId: clanMatch?.[1],
      channelId,
      messageId,
    };
  } catch {
    return null;
  }
}

/**
 * Parse `!grade` / `!cham` command from an incoming Mezon message.
 * Supported forms:
 *   1. `!grade <mezon_message_link>`
 *   2. `!grade <message_id>` (in the same channel)
 *   3. Reply to a video message with `!grade`
 */
export function parseGradeCommand(ctx: CommandMessageContext): ParsedGradeCommand {
  const trimmed = ctx.text.trim();
  const cmdMatch = trimmed.match(COMMAND_PREFIX_RE);
  if (!cmdMatch) return { matched: false };

  const arg = (cmdMatch[2] || '').trim();

  if (arg) {
    const urlMatch = arg.match(URL_RE);
    if (urlMatch) {
      const parsed = parseMezonMessageLink(urlMatch[0]);
      if (!parsed) {
        return {
          matched: true,
          target: null,
          error:
            'Link tin nhắn không hợp lệ (thiếu `channelId` hoặc `messageId`). Hãy bấm chuột phải vào tin nhắn video → Copy Message Link rồi dán sau lệnh `!grade`.',
        };
      }
      return {
        matched: true,
        target: { ...parsed, source: 'link' },
      };
    }

    if (SNOWFLAKE_RE.test(arg)) {
      if (!ctx.channelId) {
        return {
          matched: true,
          target: null,
          error: 'Không xác định được channel hiện tại. Hãy dán đầy đủ link tin nhắn Mezon sau lệnh `!grade`.',
        };
      }
      return {
        matched: true,
        target: {
          channelId: ctx.channelId,
          messageId: arg,
          source: 'id',
        },
      };
    }

    return {
      matched: true,
      target: null,
      error: 'Tham số không hợp lệ. Hãy dán link tin nhắn Mezon hoặc reply trực tiếp vào tin nhắn video rồi gõ `!grade`.',
    };
  }

  // No argument: check if the user replied to a message
  const refId = ctx.references?.find((r) => r?.message_ref_id)?.message_ref_id;
  if (refId && ctx.channelId) {
    return {
      matched: true,
      target: {
        channelId: ctx.channelId,
        messageId: refId,
        source: 'reply',
      },
    };
  }

  return { matched: true, target: null };
}

export const GRADE_COMMAND_USAGE = [
  '📌 Cách dùng lệnh chấm lại video:',
  '• `!grade <link_tin_nhắn_mezon>` (Copy Message Link của tin nhắn chứa video)',
  '• Hoặc **Reply** trực tiếp vào tin nhắn chứa video rồi gõ `!grade`',
].join('\n');
