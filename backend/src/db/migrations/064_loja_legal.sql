-- Lei do e-commerce (Decreto 7.962/2013): o site mostra o nome empresarial, o CNPJ e o endereco, e as regras de troca
-- (direito de arrependimento). Vazio = vem da nota fiscal do estabelecimento / do cadastro da empresa; politicas vazias =
-- texto padrao do GiroStock.
ALTER TABLE lv_lojas ADD COLUMN razao_social TEXT;
ALTER TABLE lv_lojas ADD COLUMN cnpj VARCHAR(14) CHECK (cnpj IS NULL OR cnpj ~ '^([0-9]{11}|[0-9]{14})$');
ALTER TABLE lv_lojas ADD COLUMN politica_trocas TEXT;
ALTER TABLE lv_lojas ADD COLUMN politica_privacidade TEXT;
