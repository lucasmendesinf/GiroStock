-- PDV sem internet: a venda fica guardada no computador e e enviada quando a internet volta.
-- offline_id: identificador gerado no PDV (a mesma venda nunca entra duas vezes, mesmo se o envio cair no meio).
-- A venda entra com a hora real em que foi feita (criado_em) e a hora em que chegou ao servidor (offline_sincronizada_em).
-- offline_faltas: o que foi vendido sem estoque no sistema (duas maquinas sem internet vendendo o mesmo item): a venda entra,
-- o estoque baixa so ate zero e fica o aviso para conferir.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS offline_id UUID;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS offline_sincronizada_em TIMESTAMPTZ;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS offline_faltas JSONB;
CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_offline_id ON sales (tenant_id, offline_id) WHERE offline_id IS NOT NULL;
