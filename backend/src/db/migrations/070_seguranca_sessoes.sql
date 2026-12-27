-- "Sair" encerra a sessao no servidor: o token (so o hash SHA-256, nunca o token) deixa de valer ate expirar.
CREATE TABLE IF NOT EXISTS sessoes_encerradas (
  token_hash CHAR(64) PRIMARY KEY,
  expira_em TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS sessoes_encerradas_expira_idx ON sessoes_encerradas (expira_em);

-- Acoes sensiveis do Master (backup, exportacao, senha/e-mail/2FA de usuario, credenciais): codigo do app autenticador
-- confirmado ha pouco. Guarda so QUANDO foi confirmado.
ALTER TABLE users ADD COLUMN IF NOT EXISTS codigo_confirmado_em TIMESTAMPTZ;
