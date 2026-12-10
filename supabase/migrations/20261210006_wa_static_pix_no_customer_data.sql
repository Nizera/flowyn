-- Funil "material antes do pagamento" (Pix sem dados do cliente):
-- pedido criado só com telefone/produto, sem nome/e-mail do comprador.
-- orders.customer_name/customer_email deixam de ser obrigatórios; o fluxo
-- normal de checkout continua sempre preenchendo os dois. Nenhum dado é
-- apagado ou alterado: só a restrição NOT NULL sai.
ALTER TABLE public.orders ALTER COLUMN customer_name DROP NOT NULL;
ALTER TABLE public.orders ALTER COLUMN customer_email DROP NOT NULL;
