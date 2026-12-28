-- Mercado Livre: rastreio das vendas enviadas pela loja (me1 e envio personalizado), informado ao Mercado Livre.
-- O que ja foi informado fica no pedido, para nao repetir e para tentar de novo quando falhar.
ALTER TABLE orders ADD COLUMN ml_aviso_status TEXT CHECK (ml_aviso_status IN ('shipped', 'delivered'));  -- ultimo status informado
ALTER TABLE orders ADD COLUMN ml_aviso_codigo TEXT;          -- rastreio ja informado
ALTER TABLE orders ADD COLUMN ml_aviso_em TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN ml_aviso_erro TEXT;
ALTER TABLE orders ADD COLUMN ml_aviso_erro_em TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN ml_aviso_tentativas INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN ml_aviso_tentando_em TIMESTAMPTZ; -- trava curta: um envio por vez
CREATE INDEX orders_ml_aviso_idx ON orders (tenant_id) WHERE origem = 'mercado_livre' AND ml_envio_modo IN ('me1', 'custom') AND status IN ('saiu_entrega', 'finalizado');
