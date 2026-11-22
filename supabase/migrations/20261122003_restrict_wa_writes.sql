-- Authentication grants are additive. Remove the old table-wide write grants
-- before allowing producers to update only session settings.
REVOKE INSERT, UPDATE, DELETE ON public.wa_sessions FROM PUBLIC, anon, authenticated;
GRANT UPDATE (
  name, phone_number, color, is_default, allow_groups, queue_id,
  greeting_message, completion_message, out_of_hours_message
) ON public.wa_sessions TO authenticated;

REVOKE INSERT, UPDATE, DELETE ON public.wa_messages FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS "Service role can insert events" ON public.wa_chat_events;
DROP POLICY IF EXISTS "Service role can insert ratings" ON public.wa_ratings;
REVOKE INSERT ON public.wa_chat_events, public.wa_ratings FROM PUBLIC, anon, authenticated;
GRANT INSERT ON public.wa_chat_events, public.wa_ratings TO service_role;
