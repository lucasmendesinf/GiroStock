-- Status da loja: pausar / fechar / abrir o recebimento de pedidos por canal (site, iFood, 99Food), por estabelecimento.
-- Cada registro vale de "inicio" ate "fim" (fim NULL = ate alguem abrir). Encerrado antes do fim: encerrado_em.
--   pausa       -> parar de receber pedidos por um tempo (cozinha cheia, sem entregador...)
--   fechada     -> fechar agora (ate o proximo turno do horario) ou um dia inteiro (feriado)
--   aberta      -> abrir o site fora do horario de funcionamento ate "fim"
CREATE TABLE loja_pausas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('pausa', 'fechada', 'aberta')),
  canais TEXT[] NOT NULL CHECK (cardinality(canais) > 0 AND canais <@ ARRAY['site', 'ifood', '99food']::text[]),
  motivo TEXT NOT NULL DEFAULT '',
  inicio TIMESTAMPTZ NOT NULL DEFAULT now(),
  fim TIMESTAMPTZ,
  criado_por UUID REFERENCES users(id),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  encerrado_em TIMESTAMPTZ,
  encerrado_por UUID REFERENCES users(id),
  -- iFood: id da interrupcao criada na API (para remover ao abrir antes da hora) e erro ao enviar
  ifood_interrupcao_id TEXT,
  ifood_erro TEXT,
  CHECK (fim IS NULL OR fim > inicio)
);
CREATE INDEX idx_loja_pausas_ativas ON loja_pausas(tenant_id, location_id) WHERE encerrado_em IS NULL;

-- Copia do que vale para o site (lido sem consulta extra na API publica): [{ id, tipo, inicio, fim, motivo }]
ALTER TABLE lv_lojas ADD COLUMN pausas JSONB NOT NULL DEFAULT '[]';
