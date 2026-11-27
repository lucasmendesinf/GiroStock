-- Formas de pagamento cadastraveis por empresa, com taxa (% e/ou R$ fixo por venda), prazo e ativa/inativa.
-- As formas que ja existem (Dinheiro, Pix, Credito, Debito) entram como "do sistema": continuam funcionando como hoje
-- (mesmo codigo nas vendas, Pix com ou sem integracao), so ganham nome, taxa e ativa/inativa editaveis; nao podem ser apagadas.
-- Formas novas tem tipo 'voucher' (VR, Alelo, Ticket...) ou 'outro'.
-- A taxa e gravada em cada pagamento da venda no momento da venda (mudar a taxa depois nao altera vendas antigas).
ALTER TYPE payment_method ADD VALUE IF NOT EXISTS 'voucher';
ALTER TYPE payment_method ADD VALUE IF NOT EXISTS 'outro';

CREATE TABLE formas_pagamento (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('dinheiro', 'pix', 'cartao_credito', 'cartao_debito', 'voucher', 'outro')),
  nome TEXT NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 40),
  taxa_pct NUMERIC(6,3) NOT NULL DEFAULT 0 CHECK (taxa_pct >= 0 AND taxa_pct < 100),
  taxa_fixa NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (taxa_fixa >= 0),
  prazo_dias INT NOT NULL DEFAULT 0 CHECK (prazo_dias BETWEEN 0 AND 365),
  ativo BOOLEAN NOT NULL DEFAULT true,
  ordem INT NOT NULL DEFAULT 0,
  sistema BOOLEAN NOT NULL DEFAULT false,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_formas_pagamento_nome ON formas_pagamento (tenant_id, lower(btrim(nome)));
CREATE UNIQUE INDEX uq_formas_pagamento_sistema ON formas_pagamento (tenant_id, tipo) WHERE sistema;
CREATE INDEX idx_formas_pagamento_tenant ON formas_pagamento (tenant_id, ordem);

-- Pagamento da venda: qual forma cadastrada foi usada e a taxa daquele momento.
ALTER TABLE sale_payments ADD COLUMN forma_id UUID REFERENCES formas_pagamento(id);
ALTER TABLE sale_payments ADD COLUMN taxa_pct NUMERIC(6,3) NOT NULL DEFAULT 0;
ALTER TABLE sale_payments ADD COLUMN taxa_fixa NUMERIC(10,2) NOT NULL DEFAULT 0;
ALTER TABLE sale_payments ADD COLUMN taxa_valor NUMERIC(12,2) NOT NULL DEFAULT 0;

-- A visao de pagamentos passa a trazer a forma cadastrada e a taxa (vendas antigas: sem forma cadastrada e taxa 0).
DROP VIEW v_sale_pagamentos;
CREATE VIEW v_sale_pagamentos AS
  SELECT sp.tenant_id, sp.sale_id, sp.forma, sp.valor, sp.entra_no_caixa, sp.forma_id, sp.taxa_valor FROM sale_payments sp
  UNION ALL
  SELECT s.tenant_id, s.id, s.forma_pagamento, s.total, true, NULL::uuid, 0::numeric(12,2) FROM sales s
   WHERE NOT EXISTS (SELECT 1 FROM sale_payments sp WHERE sp.sale_id = s.id);
