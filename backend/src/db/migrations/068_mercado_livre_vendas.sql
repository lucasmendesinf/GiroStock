-- Mercado Livre (etapa 3): as vendas do Mercado Livre entram como pedidos da loja online (Pedidos do site), com a NF-e
-- (XML enviado ao Mercado Livre), a etiqueta do Mercado Envios e o valor liquido (tarifas do Mercado Livre).
ALTER TABLE orders DROP CONSTRAINT orders_origem_check;
ALTER TABLE orders ADD CONSTRAINT orders_origem_check CHECK (origem IN ('balcao', 'telefone', 'whatsapp', 'ifood', '99food', 'loja_virtual', 'mercado_livre'));
ALTER TABLE orders ADD COLUMN ml_pack_id TEXT;              -- carrinho do Mercado Livre (a nota vai para o pack)
ALTER TABLE orders ADD COLUMN ml_shipment_id TEXT;          -- envio (Mercado Envios)
ALTER TABLE orders ADD COLUMN ml_envio_status TEXT;         -- ready_to_ship | shipped | delivered | cancelled ...
ALTER TABLE orders ADD COLUMN ml_envio_substatus TEXT;
ALTER TABLE orders ADD COLUMN ml_logistica TEXT;            -- drop_off | cross_docking | fulfillment ...
ALTER TABLE orders ADD COLUMN ml_tarifa NUMERIC(12,2);      -- comissao do Mercado Livre (soma dos itens)
ALTER TABLE orders ADD COLUMN ml_frete_vendedor NUMERIC(12,2); -- parte do frete paga pela loja
ALTER TABLE orders ADD COLUMN ml_comprador TEXT;            -- apelido do comprador
ALTER TABLE orders ADD COLUMN ml_nota_enviada_em TIMESTAMPTZ;  -- XML da NF-e enviado ao Mercado Livre
ALTER TABLE orders ADD COLUMN ml_nota_erro TEXT;
CREATE UNIQUE INDEX uq_orders_ml ON orders(tenant_id, origem_externa_id) WHERE origem = 'mercado_livre';
-- pago no Mercado Livre (o comprador paga la; o dinheiro cai na conta do Mercado Pago da loja)
ALTER TABLE orders DROP CONSTRAINT orders_pagamento_online_check;
ALTER TABLE orders ADD CONSTRAINT orders_pagamento_online_check CHECK (pagamento_online IN ('pix', 'cartao', 'debito', 'mercado_livre'));
