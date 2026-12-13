-- Mercado Livre (modulo "mercado_livre"): a empresa conecta a conta dela no Mercado Livre e publica os produtos do
-- GiroStock; estoque e preco ficam sincronizados. Uma conta por empresa; o estoque sai de um estabelecimento.
CREATE TABLE ml_contas (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id),
  ml_user_id TEXT NOT NULL,
  apelido TEXT,
  email TEXT,
  location_id UUID REFERENCES locations(id),           -- estoque que vai para o Mercado Livre
  access_token_cript TEXT NOT NULL,
  refresh_token_cript TEXT NOT NULL,
  expira_em TIMESTAMPTZ NOT NULL,
  conectado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  conectado_por UUID REFERENCES users(id),
  ultimo_erro TEXT,
  ultimo_erro_em TIMESTAMPTZ
);
-- Uma conta do Mercado Livre so pode estar ligada a uma empresa.
CREATE UNIQUE INDEX uq_ml_contas_usuario ON ml_contas(ml_user_id);

-- Anuncio de um produto no Mercado Livre (um por produto).
CREATE TABLE ml_anuncios (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id),
  product_id UUID NOT NULL REFERENCES products(id),
  item_id TEXT,                                         -- MLB123... (null = ainda nao publicado)
  situacao TEXT NOT NULL DEFAULT 'rascunho'
    CHECK (situacao IN ('rascunho', 'ativo', 'pausado', 'em_revisao', 'encerrado', 'erro')),
  sub_situacao TEXT,                                    -- motivo do Mercado Livre (ex.: out_of_stock, moderation)
  pausado_pela_loja BOOLEAN NOT NULL DEFAULT false,     -- pausado aqui: a sincronizacao nao reativa
  titulo TEXT NOT NULL CHECK (char_length(titulo) BETWEEN 1 AND 60),
  categoria_id TEXT NOT NULL,
  categoria_nome TEXT,
  tipo_anuncio TEXT NOT NULL DEFAULT 'gold_special' CHECK (tipo_anuncio IN ('gold_special', 'gold_pro')), -- Classico | Premium
  preco_modo TEXT NOT NULL DEFAULT 'acrescimo' CHECK (preco_modo IN ('acrescimo', 'fixo')),
  preco_acrescimo_pct NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (preco_acrescimo_pct BETWEEN -50 AND 300),
  preco_fixo NUMERIC(12,2) CHECK (preco_fixo IS NULL OR preco_fixo > 0),
  estoque_margem INTEGER NOT NULL DEFAULT 0 CHECK (estoque_margem BETWEEN 0 AND 9999),
  atributos JSONB NOT NULL DEFAULT '[]',                -- [{ id, value_id?, value_name? }] pedidos pela categoria
  preco_enviado NUMERIC(12,2),
  estoque_enviado INTEGER,
  permalink TEXT,
  ultimo_erro TEXT,
  sincronizado_em TIMESTAMPTZ,
  publicado_em TIMESTAMPTZ,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, product_id)
);
CREATE UNIQUE INDEX uq_ml_anuncios_item ON ml_anuncios(item_id) WHERE item_id IS NOT NULL;

-- Categoria do GiroStock que nao pode ir para marketplace (ex.: tabaco, bebida alcoolica).
ALTER TABLE categories ADD COLUMN marketplace_bloqueado BOOLEAN NOT NULL DEFAULT false;
