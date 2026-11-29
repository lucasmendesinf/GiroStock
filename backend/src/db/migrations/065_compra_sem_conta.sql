-- Loja online: comprar sem criar conta (sem senha). O cliente informa nome, e-mail e celular no checkout; o sistema cria uma
-- conta "convidado" (sem senha) so para o pedido seguir (pagamento, acompanhamento, e-mails). Depois ele pode criar a senha.
ALTER TABLE lv_lojas ADD COLUMN compra_sem_conta BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE lv_contas ADD COLUMN convidado BOOLEAN NOT NULL DEFAULT false;
