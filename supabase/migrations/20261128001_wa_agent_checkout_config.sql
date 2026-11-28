ALTER TABLE public.wa_agent_configs
  ADD COLUMN IF NOT EXISTS checkout_plan_id uuid REFERENCES public.plans(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS evolution_auto_reply boolean NOT NULL DEFAULT false;
