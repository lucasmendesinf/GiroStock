-- Cancelamento de venda por quem NAO tem a permissao "Cancelar vendas": um administrador/gerente da empresa (ou o Master)
-- autoriza na hora com a propria senha. A venda guarda quem pediu (cancelado_por) e quem autorizou.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS cancelamento_autorizado_por UUID REFERENCES users(id);
