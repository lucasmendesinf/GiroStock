-- Rastreio corrigido a mao pelo lojista: a varredura do Melhor Envio nao volta para o codigo da etiqueta.
-- Comprar uma etiqueta nova volta a usar o codigo do Melhor Envio.
ALTER TABLE orders ADD COLUMN rastreio_manual BOOLEAN NOT NULL DEFAULT false;
