CREATE TABLE public.wa_checkout_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL REFERENCES public.wa_sessions(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES public.plans(id) ON DELETE CASCADE,
  chat_jid text NOT NULL CHECK (chat_jid ~ '^[0-9]{7,15}@s[.]whatsapp[.]net$'),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours'
);
CREATE INDEX wa_checkout_links_expiry_idx ON public.wa_checkout_links (expires_at);

CREATE TABLE public.wa_order_notices (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  session_id text NOT NULL REFERENCES public.wa_sessions(id) ON DELETE CASCADE,
  chat_jid text NOT NULL CHECK (chat_jid ~ '^[0-9]{7,15}@s[.]whatsapp[.]net$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'uncertain', 'sent')),
  provider_message_id text,
  next_attempt_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wa_order_notices_pending_idx ON public.wa_order_notices (next_attempt_at) WHERE status = 'pending';

ALTER TABLE public.wa_checkout_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wa_order_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wa_checkout_links, public.wa_order_notices FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.wa_checkout_links, public.wa_order_notices TO service_role;
