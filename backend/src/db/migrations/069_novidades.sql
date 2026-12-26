-- Ultima "novidade" que o usuario ja leu (janela mostrada uma vez aos administradores depois de uma atualizacao).
ALTER TABLE users ADD COLUMN IF NOT EXISTS novidade_vista VARCHAR(40);
