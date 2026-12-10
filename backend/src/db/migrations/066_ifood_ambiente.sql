-- iFood: cada loja escolhe o ambiente da conexao. "producao" usa o app aprovado (IFOOD_CLIENT_ID/SECRET);
-- "teste" usa o app de teste (IFOOD_TESTE_CLIENT_ID/SECRET), com a loja de teste do Portal do Desenvolvedor.
ALTER TABLE integracoes_delivery ADD COLUMN ambiente TEXT NOT NULL DEFAULT 'producao' CHECK (ambiente IN ('producao', 'teste'));
