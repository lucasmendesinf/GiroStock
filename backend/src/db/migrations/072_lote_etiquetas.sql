-- Lote "Faturar e gerar etiquetas": NF-e + etiqueta de varios pedidos num PDF so.
-- apos_lote: etapa em que o pedido fica depois de gerar as etiquetas (cada empresa escolhe por canal).
ALTER TABLE faturamento_canais ALTER COLUMN quando DROP NOT NULL;
ALTER TABLE faturamento_canais ADD COLUMN apos_lote TEXT CHECK (apos_lote IN ('manter', 'em_separacao', 'embalado', 'enviado'));
-- Mercado Livre: modo do envio (me2 = Mercado Envios, etiqueta do Mercado Livre; me1/custom = envio por conta do vendedor)
ALTER TABLE orders ADD COLUMN ml_envio_modo TEXT;

CREATE TABLE lotes_etiquetas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id),
  criado_por UUID REFERENCES users(id),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  situacao TEXT NOT NULL DEFAULT 'processando' CHECK (situacao IN ('processando', 'pronto', 'interrompido')),
  pedidos UUID[] NOT NULL,
  resultado JSONB NOT NULL DEFAULT '[]',
  pdf BYTEA,
  paginas INT NOT NULL DEFAULT 0,
  concluido_em TIMESTAMPTZ
);
CREATE INDEX lotes_etiquetas_tenant ON lotes_etiquetas (tenant_id, criado_em DESC);
