# Prompt — Pagamento misto no PDV (dividir a venda em mais de uma forma de pagamento)

> Cole este arquivo inteiro como primeira mensagem em uma sessão do Claude Code aberta na pasta do repositório (`GiroStock`).
> Modelo visual **validado pelo cliente**: `docs/pagamento-misto-preview/preview-pagamento-misto.html` (janela "Pagamento" do PDV com o novo interruptor). Sirva e clique em tudo (tecle **F2** para abrir o pagamento e **M** para dividir):
> ```bash
> cd docs/pagamento-misto-preview && npx --yes serve -l 8087 .      # ou: python -m http.server 8087
> ```

---

## 1. Objetivo

Na janela **"Pagamento"** do PDV (`frontend/src/pages/PDV.jsx`), permitir que uma venda seja paga com **mais de uma forma**: ex. R$ 50,00 em **dinheiro** (cliente deu R$ 100, troco R$ 50) e o **restante no cartão**, **até fechar o total**.

Comportamento (igual ao preview):
- Interruptor novo **"Dividir o pagamento em mais de uma forma"** (tecla **M**). **Desligado, tudo funciona exatamente como hoje** (uma forma, valor recebido e troco só no dinheiro).
- **Ligado**: lança-se **uma forma por vez** (formas Pix, cartão de crédito, cartão de débito, dinheiro; teclas **1–4**). O resumo mostra **Total a pagar · Já pago · Falta pagar** até **zerar**; ao zerar aparece "✔ Total fechado" e o **Confirmar** habilita.
- Cada lançamento aparece numa **lista** com forma, valor, e (no dinheiro) recebido/troco, com **× para remover**.
- Campo **Valor nesta forma** (já preenchido com o que falta), atalhos **Valor total / Metade** e, depois do primeiro lançamento, **"Restante em: Pix | Crédito | Débito | Dinheiro"** (fecha a venda com um clique; no dinheiro pede o valor recebido para o troco).
- **Dinheiro** pode ser recebido a mais (campo "Valor recebido", atalhos de notas); o excedente vira **troco**. **Pix e cartão nunca passam do que falta.**
- Regras: soma **exatamente igual ao total** (centavos); **até 6 formas** por venda; **a mesma forma pode repetir** (ex.: dois cartões de crédito); mudar o **desconto** depois dos lançamentos recalcula o total e, se os pagamentos passarem dele, **avisa e bloqueia o Confirmar** até ajustar.
- Pix e cartão no misto **só registram o valor** (sem integração com maquininha, como hoje).

Decisões já tomadas (não rediscutir): limite de 6 formas; mesma forma pode repetir; sem integração com maquininha.

## 2. Regras de trabalho

- Responda e **commite em português do Brasil**. Commits pequenos, um por etapa. **Não faça push.**
- Termine as mensagens de commit com a linha de coautoria que o ambiente indicar.
- Não mude o que não foi pedido. Se algo **remove funcionalidade existente**, não remova: liste no relatório final.
- Arquivos com CRLF (Windows): preserve CRLF ao editar.
- Valide no navegador (**PDV em teclado e em toque/375 px**) e por requisições reais; build não basta.
- **Dinheiro e caixa são delicados**: um erro descalibra o caixa. Teste exaustivamente e mostre a prova de que o **valor esperado do caixa** continua certo.
- **Dinheiro em centavos**: compare sempre em inteiros (centavos); nada de ponto flutuante solto.
- **Não quebre**: venda de uma forma (todos os caminhos de hoje), pedidos/comandas e recebimentos do garçom (que já usam vários pagamentos), cupom, NFC-e, cancelamento, fechamento de caixa, relatórios, financeiro, atalhos do PDV (F2, F4, F6, F8, setas, `3*`).
- Estilo: paleta atual, temas claro e escuro; reaproveite as classes já usadas na janela (`formas-pagamento`, `trocos-rapidos`, `pagamento-resumo`, `modal-actions`, `kbd`).

## 3. Estado atual (leia antes; confirme no código)

- **Servidor já suporta vários pagamentos na mesma venda** (feito para o garçom): `backend/src/services/vendas.js` → `registrarVenda` aceita `dados.pagamentos = [{ forma, valor, valor_recebido?, … }]` **no lugar de** `forma_pagamento/valor_recebido`; valida `forma` em `FORMAS_PAGAMENTO`, `valor > 0`, no dinheiro `valor_recebido ≥ valor` (calcula `troco` por linha), **soma dos valores = total (em centavos)**, grava em **`sale_payments`** (view `v_sale_pagamentos`), guarda em `sales.forma_pagamento` a **forma predominante** (maior valor; empate = a última) e devolve `{ …, troco, forma_pagamento, pagamentos: [{ forma, valor, entra_no_caixa }] }`. `entra_no_caixa` é `true` por padrão; o **valor esperado do caixa** (`routes/cash.routes.js`, `computeSaldoDisponivel`) soma só as linhas em **dinheiro** com `entra_no_caixa` das vendas concluídas da sessão.
- **Mas `POST /sales`** (`backend/src/routes/sales.routes.js`, ~linha 30) monta os dados **campo a campo** (`terminal_id, itens, forma_pagamento, valor_recebido, desconto`) e **não repassa `pagamentos`** — é o ponto de backend a ajustar.
- **Já tratam pagamentos múltiplos** (conferir, ajustar só se faltar): `GET /sales/:id` devolve `pagamentos`; **cupom** (`frontend/src/components/Cupom.jsx`: uma linha por forma quando há mais de uma, "Recebido/Troco"); **NFC-e** (`backend/src/services/fiscal.js`: `pagamentosDaNota`, `T_PAG`, usa `pags` da venda e `troco`); filtros por forma em `GET /sales` usam `v_sale_pagamentos`; relatórios/financeiro foram migrados para `sale_payments`.
- **PDV** (`frontend/src/pages/PDV.jsx`): estado `pagamentoAberto`, `formaPagamento`, `valorRecebido`, `descontoTexto/Tipo`, `podeConfirmar`; `abrirPagamento()`, `escolherForma(f)`, `finalizarVenda()` (envia `forma_pagamento` + `valor_recebido` para `POST /sales`); constantes `FORMAS = ['pix','cartao_credito','cartao_debito','dinheiro']`, `TROCOS_RAPIDOS`; modal "Pagamento" (~linhas 1065–1135) com `formas-pagamento`, desconto, valor recebido, `trocos-rapidos`, bloco fiscal (NFC-e/CPF), `pagamento-resumo` e `modal-actions` (Voltar Esc / Confirmar Enter); tratamento de teclas (~linha 713: Esc, números 1–4 escolhem a forma, Enter confirma); tela **"Venda nº N concluída"** usa `sucesso.forma_pagamento` e `sucesso.troco`. `FORMA_PAGAMENTO` (rótulos) em `frontend/src/utils/format.js`.
- Pedidos/modo pedido do PDV (`modoPedido`, `formaPed`, "Já pago") usam **uma** forma — **fora do escopo** deste prompt.

## 4. O que fazer

### 4.1 Back-end (`POST /sales`)
- Aceitar `pagamentos: [{ forma, valor, valor_recebido? }]` **opcional** (mutuamente exclusivo com `forma_pagamento`/`valor_recebido`: se vier `pagamentos`, o par antigo é ignorado/recusado com 400 claro; se vier só o par antigo, **comportamento atual idêntico**).
- **Sanitize obrigatório** (o front do PDV é cliente não confiável): repasse **somente** `forma`, `valor`, `valor_recebido`; **descarte** qualquer `entra_no_caixa`, `comanda_pagamento_id`, `recebido_por` enviados (esses campos são do fluxo do garçom): no PDV **todo dinheiro entra no caixa** e `recebido_por = req.user.id`.
- Validações novas na rota (além das do serviço): **1 a 6 pagamentos**; `forma` ∈ `pix | cartao_credito | cartao_debito | dinheiro` (**`online` não** é permitido no PDV); **valores positivos com no máximo 2 casas**; no dinheiro, `valor_recebido` (se enviado) `≥ valor`; soma = total (o serviço já confere, **inclusive o total depois do desconto**). Mensagens de erro em português.
- A resposta já traz `pagamentos`, `troco` (soma do troco do dinheiro) e `forma_pagamento` (predominante); garanta que os testes cobrem isso.
- **Cancelamento** (`POST /sales/:id/cancel`) e **fechamento de caixa** continuam coerentes com vendas mistas (estorno de estoque/insumos como hoje; o dinheiro da venda cancelada **sai** do valor esperado porque a venda deixa de ser `concluida`). Confirme com teste e **não duplique** estorno por forma.

### 4.2 Front-end — janela "Pagamento" (seguir o preview)
- **Estado novo** (no padrão do arquivo): `misto` (booleano), `pags` (lista `{ forma, valor, recebido }` em **centavos inteiros** internamente), `valorForma`, `recebidoForma`, `erroPag`. Funções puras e testáveis: `totalVenda`, `totalPago`, `falta` (todas em centavos), `podeAdicionar`, `podeConfirmar` (no misto: `falta === 0`, ao menos 1 pagamento, desconto válido, sem excesso).
- **Interruptor** "Dividir o pagamento em mais de uma forma" com a tag **NOVO** (pode sair depois de um tempo), tecla **M** (só fora de campos de texto), acessível por teclado (`role="switch"`, `aria-checked`). Ligar mantém a forma já escolhida e **limpa** lançamentos anteriores do modo único; desligar volta ao modo único (descarta a lista, com confirmação se já houver lançamentos).
- **Lista de lançamentos** e **resumo** (Total a pagar · Já pago (N formas) · **Falta pagar** destacado em laranja · "✔ Total fechado" em verde · **Troco a devolver** quando houver) com `aria-live` para leitores de tela.
- **Adicionar pagamento**: botão e **Enter** (quando `falta > 0`); campo valor (decimal, aceita vírgula) pré-preenchido com o que falta; no **dinheiro** campo "Valor recebido (para o troco)" e atalhos de notas (`TROCOS_RAPIDOS` maiores que o valor); atalhos **Valor total** e **Metade** antes do 1º lançamento; **"Restante em: …"** depois dele (no dinheiro, foca o valor recebido em vez de lançar direto).
- **Erros em linha** (sem `alert`): "O valor passa do que falta (R$ X). Só o dinheiro pode ser recebido a mais, e vira troco.", "O valor recebido em dinheiro precisa ser maior ou igual ao valor desta forma.", "No máximo 6 formas por venda.", "Informe o valor desta forma.", e o aviso de **excesso depois de mudar o desconto** (bloqueia o Confirmar até remover/ajustar um lançamento).
- **Enter** adiciona o pagamento quando falta pagar e **confirma** quando fechou; **Esc** volta (mantém a regra atual de fechar a janela); teclas **1–4** escolhem a forma (como hoje, fora de campos).
- **Confirmar** (`finalizarVenda`): no modo misto envia `pagamentos` (valores em reais com 2 casas; `valor_recebido` só no dinheiro) em vez de `forma_pagamento/valor_recebido`; no modo único, **idêntico ao de hoje**. Trava duplo clique (`enviando`) como hoje.
- **Tela "Venda nº N concluída"**: no misto, em vez de "Forma: …", lista **uma linha por forma com o valor** (e "recebido R$ X" no dinheiro), total e **troco**; no único, igual a hoje. Reaproveite `FORMA_PAGAMENTO` para os rótulos.
- Nota fiscal (NFC-e): o bloco "Cupom fiscal / CPF" **não muda**; confirme que a nota sai com **uma linha de pagamento por forma** (`tPag` corretos e troco) usando o que já existe em `fiscal.js`.
- Layout: a janela rola internamente em telas baixas, sem estourar largura em 375 px (botões de forma em 2 colunas no celular); temas claro e escuro; campos com `inputMode="decimal"`.

### 4.3 Cupom e relatórios (conferir/ajustar)
- Cupom impresso e comanda: **uma linha por forma** (já existe) + "Recebido/Troco" só quando houver dinheiro; **confirme** o texto com 2, 3 e 6 formas e com a mesma forma repetida (agrupar ou listar — **liste cada lançamento**).
- Relatórios por forma de pagamento, fechamento de caixa e histórico de vendas mostram o **total por forma correto** para vendas mistas (somando as linhas de `sale_payments`); no histórico, a coluna "Forma" exibe **"Misto"** (ou a lista) quando houver mais de uma. Se algum ponto ainda ler só `sales.forma_pagamento`, ajuste e **liste no relatório final**.

## 5. Testes obrigatórios (rodar e mostrar o resultado)

Crie `backend/scripts/e2e-pagamento-misto.mjs` (padrão dos e2e existentes) e teste no navegador (teclado, toque e 375 px):

1. **Dinheiro + cartão**: total R$ 118,70 → R$ 50,00 em dinheiro (recebido R$ 100,00, troco R$ 50,00) + R$ 68,70 no crédito → venda concluída; `sale_payments` com 2 linhas; `sales.forma_pagamento` = crédito (predominante); `troco` = 50,00; **caixa esperado** soma **só R$ 50,00**.
2. **Três e seis formas**, **mesma forma repetida** (2 × crédito), centavos quebrados (ex.: R$ 33,33 + R$ 33,33 + R$ 33,34).
3. **Soma diferente do total** (a mais ou a menos) → 400 e **nada gravado** (estoque, caixa e numeração intactos); `online` no PDV → 400; 7 formas → 400; valor ≤ 0 → 400; dinheiro com `valor_recebido` menor que o valor → 400.
4. **Antifraude**: corpo com `entra_no_caixa: false`, `comanda_pagamento_id`, `recebido_por` de outro usuário → **ignorados** (dinheiro entra no caixa, `recebido_por` = operador).
5. **Desconto**: dar desconto antes e **depois** de lançar pagamentos; se os lançamentos passarem do novo total, o front bloqueia; o servidor confere o total **após o desconto**.
6. **Modo único idêntico a hoje**: dinheiro com troco, Pix, crédito, débito; mesmos payloads e respostas; atalhos 1–4, Enter, Esc, F2.
7. **Cancelar** venda mista: estoque/insumos devolvidos **uma vez**; dinheiro sai do esperado do caixa; histórico e relatórios coerentes; venda de caixa já fechado continua não cancelável.
8. **Fechamento de caixa**: sessão com vendas únicas e mistas → valor esperado = inicial + dinheiro (únicas e das partes em dinheiro das mistas) + suprimentos − sangrias; diferença calculada corretamente.
9. **Cupom/NFC-e**: cupom com uma linha por forma (2, 3, 6 e repetidas) e troco; **NFC-e** (modo simulado/homologação) com `tPag` por forma e troco corretos; "Só cupom" sem nota segue igual.
10. **Relatórios/financeiro**: totais por forma de uma venda mista batem com os lançamentos; formas com prazo/taxa do financeiro aplicadas **por forma**.
11. **Interface**: interruptor e tecla **M**; lista com remover (×) e recalcular; "Restante em…" (inclusive dinheiro pedindo o recebido); erros em linha; resumo ao vivo (`aria-live`); temas claro/escuro; 375 px sem rolagem horizontal da página; sem regressão no PDV de teclado.
12. **Regressão**: `e2e-estoque-vendas`, `e2e-garcom-fase1/2/3`, `e2e-financeiro`, `e2e-relatorios`, `e2e-combos`/preços, fiscal (se existir suíte) e as demais existentes — **compare com a execução anterior**.

## 6. Fora do escopo

Integração com maquininha/Pix automático; pagamento misto no **modo pedido** do PDV ("Já pago") e em **Pedidos**/venda do site; troco em Pix/cartão (cashback); parcelamento do cartão; divisão da conta por pessoa; mais de 6 formas.

## 7. Ordem sugerida de commits

1. `POST /sales` com `pagamentos` (sanitização e validações) + testes de API. 2. Funções puras do pagamento misto (centavos) com testes unitários. 3. Front: interruptor, lançamentos, resumo e atalhos na janela "Pagamento". 4. Front: tela de venda concluída, teclado e acessibilidade. 5. Conferência/ajuste de cupom, NFC-e, histórico e relatórios. 6. e2e novo, temas e regressão.

## 8. Entrega

Rode os testes da seção 5 e faça um **relatório em português**: o que foi feito por commit, decisões e **desvios do desenho** (com o motivo), a **prova do caixa esperado** em venda mista, quais pontos de relatório/cupom/NFC-e precisaram de ajuste, resultados (inclusive falhas e o que já falhava antes), pendências e qualquer funcionalidade existente que você **não removeu** mas notou conflito. Inclua capturas de tela da janela (misto ligado, total fechado e venda concluída) em teclado e em 375 px.
