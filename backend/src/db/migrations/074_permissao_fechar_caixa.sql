-- "Fechar o caixa" volta a ser concedido por usuario: descarta os ajustes gravados antes de virar so do Administrador,
-- para ninguem ganhar a permissao sem o administrador marcar de novo.
UPDATE users SET permissoes = NULLIF(permissoes - 'FecharCaixa', '{}'::jsonb) WHERE permissoes ? 'FecharCaixa';
