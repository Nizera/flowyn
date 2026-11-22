CREATE FUNCTION public.record_wa_message(
  p_session_id text,
  p_message_id text,
  p_chat_jid text,
  p_body text,
  p_kind text,
  p_media_url text,
  p_sender_name text,
  p_from_me boolean,
  p_timestamp bigint
) RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.wa_messages (
    session_id, id, chat_jid, from_jid, to_jid, body, kind,
    media_url, sender_name, is_from_me, status, "timestamp"
  ) VALUES (
    p_session_id, p_message_id, p_chat_jid,
    CASE WHEN p_from_me THEN p_session_id ELSE p_chat_jid END,
    CASE WHEN p_from_me THEN p_chat_jid ELSE p_session_id END,
    p_body, p_kind, p_media_url, p_sender_name, p_from_me,
    CASE WHEN p_from_me THEN 'sent' ELSE 'pending' END, p_timestamp
  ) ON CONFLICT (session_id, id) DO NOTHING;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO public.wa_chats AS chat (
    session_id, chat_jid, name, last_message, last_message_at, unread_count
  ) VALUES (
    p_session_id, p_chat_jid, p_sender_name, left(p_body, 100),
    p_timestamp, CASE WHEN p_from_me THEN 0 ELSE 1 END
  )
  ON CONFLICT (session_id, chat_jid) DO UPDATE SET
    name = coalesce(EXCLUDED.name, chat.name),
    last_message = CASE WHEN chat.last_message_at > EXCLUDED.last_message_at
      THEN chat.last_message ELSE EXCLUDED.last_message END,
    last_message_at = greatest(chat.last_message_at, EXCLUDED.last_message_at),
    unread_count = chat.unread_count + EXCLUDED.unread_count,
    updated_at = now();
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.record_wa_message(
  text, text, text, text, text, text, text, boolean, bigint
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_wa_message(
  text, text, text, text, text, text, text, boolean, bigint
) TO service_role;
