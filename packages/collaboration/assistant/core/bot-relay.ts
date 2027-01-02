import { check, field } from './cobot-ledger.ts'

// Only a trusted, local bridge authenticates platform events and delivers replies.
// 平台验签、解密与发送由本机桥接器完成，这里只接受绑定用户的私聊文本。
export function relayMessage(channel: string, sender: string, body: Record<string, unknown>) {
  function obj(value: unknown) {
    check(value && typeof value === 'object' && !Array.isArray(value), 'invalid_input')
    return value as Record<string, unknown>
  }
  if (channel === 'feishu') {
    const event = obj(body.event)
    const from = obj(event.sender)
    const message = obj(event.message)
    check(from.sender_type === 'user' && obj(from.sender_id).open_id === sender &&
      message.chat_type === 'p2p' && message.message_type === 'text', 'unavailable')
    return { id: field(message.message_id), text: field(obj(JSON.parse(field(message.content, 16000))).text, 8000) }
  }
  if (channel === 'wechat') {
    check(body.MsgType === 'text' && body.FromUserName === sender && !sender.endsWith('@chatroom'), 'unavailable')
    return { id: field(body.MsgId), text: field(body.Content, 8000) }
  }
  check(channel === 'qq' && body.post_type === 'message' && body.message_type === 'private' &&
    Number.isSafeInteger(body.user_id) && String(body.user_id) === sender && body.user_id !== body.self_id &&
    Number.isSafeInteger(body.message_id), 'unavailable')
  return { id: String(body.message_id), text: field(body.message, 8000) }
}
