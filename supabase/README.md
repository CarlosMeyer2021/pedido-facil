# Banco de dados (Supabase)

Scripts em ordem. Rode cada um no Supabase: **SQL Editor > New query > colar > Run**.

| Script | O que cria |
|---|---|
| `001_plataforma.sql` | Área do administrador: contas (seus clientes), usuários (login), lojas com mensalidade, cobranças, regras de acesso e o resumo `vw_contas_resumo` |
| `002_licencas.sql` | Licença por loja (PF-XXXX-XXXX-XXXX). O lojista ativa depois do login (`ativar_licenca`); `meu_acesso` diz ao portal se precisa de licença, se está bloqueado ou liberado; `loja_liberada` trava portal e cardápio da loja sem licença ativada; `nova_licenca` (só admin) invalida a antiga |
| `003_lojas_cobranca.sql` | Tira o limite de lojas (cada loja vem de uma licença). Situação por loja (bloquear uma loja para só ela). Cobrança por loja. Dias de tolerância por cliente (padrão 5) e, opcional, por loja: passou o vencimento + tolerância sem pagar, a loja para sozinha e volta quando a cobrança é marcada como paga. `vw_lojas_resumo` mostra situação, data de corte e motivo de cada loja parada; `minhas_lojas_paradas` dá o aviso para o lojista |
| `004_relatorio_pagamentos.sql` | Relatório de pagamentos do mês: `select * from relatorio_pagamentos('2026-12-01')`. Uma linha por loja com valor, vencimento, data de corte e situação: `pago`, `a_vencer`, `vencido_tolerancia`, `vencido_parado`, `sem_cobranca` (cobrança do mês ainda não lançada) ou `cancelada`. O administrador vê todos; o dono vê só as lojas dele |

Depois do `001`, torne-se administrador (instruções no fim do arquivo).

## Regras de acesso (resumo)

- **Administrador** (você): vê e altera tudo, pode deixar um cliente acima do plano.
- **Dono da loja**: entra ativando a licença; vê só a própria conta e as lojas com licença ativada; edita os dados delas; não cria loja (loja nova vem do administrador, com licença), não altera licença, mensalidade nem plano; vê as próprias cobranças.
- **Conta bloqueada ou cancelada**: perde o acesso a tudo e as lojas param de funcionar.
- **Funcionário**: vê as lojas da conta; não cadastra, não vê cobranças.
- **Sem login**: não vê nada destas tabelas.

Quem barra é o banco (RLS), não a tela: mesmo chamando a API direto, ninguém lê dado de outra conta.
