# Banco de dados (Supabase)

Scripts em ordem. Rode cada um no Supabase: **SQL Editor > New query > colar > Run**.

| Script | O que cria |
|---|---|
| `001_plataforma.sql` | Área do administrador: contas (seus clientes), usuários (login), lojas com mensalidade, cobranças, regras de acesso e o resumo `vw_contas_resumo` |
| `002_licencas.sql` | Licença por loja (PF-XXXX-XXXX-XXXX). O lojista ativa depois do login (`ativar_licenca`); `meu_acesso` diz ao portal se precisa de licença, se está bloqueado ou liberado; `loja_liberada` trava portal e cardápio da loja sem licença ativada; `nova_licenca` (só admin) invalida a antiga |
| `003_lojas_cobranca.sql` | Tira o limite de lojas (cada loja vem de uma licença). Situação por loja (bloquear uma loja para só ela). Cobrança por loja. Dias de tolerância por cliente (padrão 5) e, opcional, por loja: passou o vencimento + tolerância sem pagar, a loja para sozinha e volta quando a cobrança é marcada como paga. `vw_lojas_resumo` mostra situação, data de corte e motivo de cada loja parada; `minhas_lojas_paradas` dá o aviso para o lojista |
| `004_relatorio_pagamentos.sql` | Relatório de pagamentos do mês: `select * from relatorio_pagamentos('2026-12-01')`. Uma linha por loja com valor, vencimento, data de corte e situação: `pago`, `a_vencer`, `vencido_tolerancia`, `vencido_parado`, `sem_cobranca` (cobrança do mês ainda não lançada) ou `cancelada`. O administrador vê todos; o dono vê só as lojas dele |
| `005_admin.sql` | Seus dados de pagamento (Pix e texto da cobrança) no banco (`plataforma_config`). `lancar_cobrancas_mes('2026-12-01')` cria as cobranças do mês de todas as lojas que pagam (não duplica). `marcar_mensalidade_paga(loja, mês)` e `desfazer_mensalidade_paga(loja, mês)`, iguais à tela "Pagamentos" |
| `006_cadastros.sql` | Portal do lojista. Da conta (vale para todas as lojas): grupos, categorias, produtos (comum ou combo), ficha técnica, etapas e opções do combo, sugestões e seus itens, tabelas de preço (preço loja e delivery), formas de pagamento (as padrão Pix, Dinheiro, Crédito, Débito e Vale-refeição + as que o lojista criar) e clientes com endereços. De cada loja: link do cardápio (`slug`), tabela de preço, endereço e localização, horários da semana (vários por dia, passando da meia-noite), "fechar agora", Pix (chave, tipo, nome e cidade), formas aceitas marcando loja e/ou delivery, entrega por bairro (taxa por bairro) ou por distância (faixas "até X km"), pedido mínimo opcional. Fotos no Storage, pasta `imagens/<conta>/` |
| `007_pedidos.sql` | Cardápio e pedidos do PWA, sem login: `cardapio_publico(link, canal)` devolve o cardápio já filtrado (preço, ativo, onde vende, combos, sugestões, formas de pagamento do canal, Pix, entrega, aberta/fechada e horários da semana). `criar_pedido(json)` confere tudo e calcula os preços no banco, taxa de entrega, pedido mínimo e troco; salva ou atualiza o cliente pelo telefone com o endereço; grava o pedido numerado por loja e devolve o texto do WhatsApp com **MESA** ou **DELIVERY** no topo. Lojista acompanha os pedidos e muda só a situação. `vw_vendas_dia`: vendas por dia, loja e canal |
| `008_precos_combo.sql` | Preço de cada item do combo em cada tabela de preço (loja e delivery), feito na tela "Tabelas de preço" (`combo_precos`). O preço do item passa a ser: o da tabela > o promocional do combo > o do próprio produto |
| `009_kds.sql` | Como a loja recebe os pedidos (WhatsApp, painel da cozinha ou os dois) e o painel da cozinha (KDS): chave secreta por loja (`lojas.kds_chave`), funções `loja_recebe`, `kds_pedidos` e `kds_situacao` |
| `010_pagamento_mesa.sql` | Pagamento antes da cozinha e conta aberta da mesa: Pix no delivery espera a loja confirmar (`confirmar_pagamento`); dinheiro e cartão vão direto. Mesa: "conta aberta, paga no final" (`mesa_contas`, `fechar_conta_mesa`, `conta_mesa` para o cliente ver) ou "só depois de pago". Painel da cozinha passa a mandar também os entregues e cancelados do dia |
| `011_cep_localizacao.sql` | Entrega por distância pelo CEP: localização de cada CEP guardada (`cep_localizacoes`, funções `cep_local` e `guardar_cep_local`), taxa calculada antes de enviar (`taxa_entrega`). Lojas novas passam a entregar por distância |
| `012_atendimento.sql` | Painel de atendimento (link com chave: `atend_dados`, `atend_situacao`, `atend_confirmar_pagamento`, `atend_fechar_conta`), mesas com QR Code próprio (`mesa_chave`, `mesas_qr`, `trocar_qr_mesas`), comanda sequencial, taxa de serviço, regra de pagamento do delivery e virada do dia nos painéis |
| `013_entrega_bairros.sql` | Entrega por bairro completa: formas de cobrar (bairro, distância, grátis, o cliente manda buscar), bairro com tempo/mínimo/distância, nomes alternativos (`entrega_bairro_nomes`), bairros procurados e não atendidos, taxa a combinar (`atend_definir_taxa`, `atend_recusar_taxa`, `pedido_acompanhar`, `pedido_responder_taxa`) |
| `014_itens_conta.sql` | Item a item: a cozinha marca cada item pronto (`kds_item`), a conferência entrega só o que está pronto (`atend_entregar_itens`); "Pedir a conta" pelo celular (`conta_pedir`, mesa azul no mapa); comanda: o atendimento avisa o cliente que o pedido está pronto (`atend_chamar`, acompanhamento no celular); corrige a exclusão de bairro já usado em pedido (`protege_pedido`) |
| `015_trafego.sql` | Menos tráfego: versão por loja (`painel_versoes`, `painel_versao`) e listas só com o que está em andamento (`kds_lista`, `atend_lista`); cancelar item (`atend_cancelar_item`) e bloqueio de cancelar pedido já entregue em parte; fechar a conta encerra os pedidos da mesa; corrige pedidos presos em Prontos |
| `016_viagem.sql` | Venda para viagem no lugar da comanda: mesas e viagem independentes (`atende_mesas`, `atende_viagem`, `viagem_pagamento`), tipo de venda no pedido (`tipo_venda`) para os relatórios, autorização de promoções no cliente, pedido lançado pelo Painel de atendimento (caixa e garçom) |
| `017_clientes.sql` | Tela Clientes: resumo de consumo por cliente (`clientes_resumo`): pedidos, total, ticket, último pedido, onde compra, o que mais pede e se aceitou promoções. Só leitura |
| `018_bairro_distancia.sql` | Entrega por bairro com reserva por distância: bairro do CEP fora da lista usa as faixas "até X km" (`criar_pedido`, `taxa_entrega`, `entrega_publica.por_distancia`) e entra em "procurados" |
| `019_acompanhamentos.sql` | Acompanhamentos: produto que não aparece sozinho (`vende_sozinho`), grupos (`acomp_grupos`, `acomp_itens`) por mesa/viagem/delivery e no carrinho, ligação no produto com quantidade grátis e pagos (`produto_acomps`), `acomps_publico` e conferência no `criar_pedido` |
| `020_retira_pedidos.sql` | Retirada na loja como tipo de venda próprio (`tipo_venda = 'retirada'`, separada nos relatórios); a loja escolhe entrega, retirada ou as duas (`faz_entrega`, `faz_retirada`) e se o pedido mínimo vale na retirada (`retirada_pedido_minimo`); no mesmo link do delivery o cliente escolhe como receber (`criar_pedido` com `receber`); item do carrinho guardado no pedido (`pedido_itens.carrinho`) para repetir; `meus_pedidos(link, tokens)` para a aba Pedidos do cliente |

Depois do `001`, torne-se administrador (instruções no fim do arquivo).

## Links e QR Codes do cardápio

Cada loja tem um link próprio (`slug`, gerado a partir do nome; o dono pode trocar, mas o QR impresso deixa de valer):

- QR do **delivery**: `https://<app>.vercel.app/<link>?canal=delivery` (preço delivery)
- QR da **loja** (único, fica na mesa): `https://<app>.vercel.app/<link>?canal=loja` (preço loja; o cliente digita o número da mesa)

Entrega por distância: a conta é em linha reta, entre a localização da loja e a do cliente. O PWA precisa mandar a latitude e longitude do cliente (localização do celular ou um serviço de mapas).

## Painel de atendimento

- Endereço: `/a/<link-da-loja>?chave=<chave>`. O dono copia o link em Dados da loja.
- Abas: Mesas (mapa: verde livre, amarelo ocupada, vermelho sem pedir há X minutos), Delivery, Conferência (itens conferidos antes de entregar/despachar) e Cozinha (só acompanhar).
- Confirma pagamentos, fecha a conta da mesa/comanda (com ou sem taxa de serviço) e dá baixa em todos os pedidos.

## Painel da cozinha (KDS)

- Endereço: `/k/<link-da-loja>?chave=<chave>`. O dono copia o link em Dados da loja, depois de marcar "Painel da cozinha".
- Quem tem o link vê os pedidos das últimas 24 horas e muda a situação (Novo → Em preparo → Pronto → Entregue / Saiu para entrega). Não vê mais nada da loja.
- "Gerar novo link" troca a chave; ao salvar a loja, o link antigo para de funcionar.
- O painel busca pedidos a cada 5 segundos e toca um som quando chega pedido novo.

## Regras de acesso (resumo)

- **Administrador** (você): vê e altera tudo, pode deixar um cliente acima do plano.
- **Dono da loja**: entra ativando a licença; vê só a própria conta e as lojas com licença ativada; edita os dados delas; não cria loja (loja nova vem do administrador, com licença), não altera licença, mensalidade nem plano; vê as próprias cobranças.
- **Conta bloqueada ou cancelada**: perde o acesso a tudo e as lojas param de funcionar.
- **Funcionário**: vê as lojas da conta; não cadastra, não vê cobranças.
- **Cardápio, preços, formas de pagamento, clientes e pedidos**: dono e funcionário da conta. Dados da loja, horários, Pix, formas aceitas por loja e entrega: só o dono.
- **Pedido**: depois de feito, só a situação muda (novo, confirmado, em preparo, pronto, saiu para entrega, concluído, cancelado).
- **Sem login** (cliente final): não lê nenhuma tabela; usa só `cardapio_publico` e `criar_pedido`. Loja sem licença, bloqueada ou com mensalidade além da tolerância mostra "Cardápio indisponível".

Quem barra é o banco (RLS), não a tela: mesmo chamando a API direto, ninguém lê dado de outra conta.
