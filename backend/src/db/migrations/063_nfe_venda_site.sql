-- NF-e de venda (modelo 55) dos pedidos da loja online enviados por transportadora.
-- A loja liga a emissao; o pedido guarda a nota; a nota guarda o pedido (e a venda, quando o pedido vira venda ao ser enviado).
ALTER TABLE lv_lojas ADD COLUMN nfe_envio BOOLEAN NOT NULL DEFAULT false;
-- Codigo IBGE da cidade do endereco do cliente (a NF-e exige; vem do CEP)
ALTER TABLE lv_enderecos ADD COLUMN cod_municipio VARCHAR(7) CHECK (cod_municipio IS NULL OR cod_municipio ~ '^[0-9]{7}$');
ALTER TABLE notas_fiscais ADD COLUMN order_id UUID REFERENCES orders(id);
CREATE INDEX idx_notas_fiscais_pedido ON notas_fiscais(order_id) WHERE order_id IS NOT NULL;
-- Motivo da ultima tentativa de NF-e que nem chegou a ter numero (ex.: cliente sem CPF, produto sem NCM)
ALTER TABLE orders ADD COLUMN nfe_falha TEXT;
