-- Quando emitir a NF-e de venda em cada canal (loja propria, Mercado Livre e os marketplaces que vierem):
-- ao entrar (venda paga), ao chegar numa etapa do pedido, ou so pelo botao. Sem linha: o padrao do canal.
CREATE TABLE faturamento_canais (
  tenant_id UUID NOT NULL REFERENCES tenants(id),
  canal TEXT NOT NULL,
  quando TEXT NOT NULL CHECK (quando IN ('ao_entrar', 'em_separacao', 'embalado', 'enviado', 'entregue', 'manual')),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_por UUID REFERENCES users(id),
  PRIMARY KEY (tenant_id, canal)
);
