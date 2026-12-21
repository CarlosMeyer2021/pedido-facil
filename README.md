# Pedido Fácil

Cardápio digital onde o cliente monta o lanche do jeito dele e o pedido vai pelo WhatsApp para a loja.

## O que já tem

**Portal do lojista** (`index.html`), com login e menu lateral à esquerda, nesta ordem: Pedidos, Dados da loja, Formas de pagamento, Clientes, Grupos, Categorias, Produtos, Sugestões, Tabelas de preço, Planilha. Grupos, categorias e produtos têm chave de ativo/inativo: desativado some do cardápio do cliente.

- **Grupos**: o que o cliente vê primeiro no cardápio (nome, descrição, foto, ordem, ativo).
- **Categorias**: ficam dentro de um grupo (nome, grupo, ordem, ativa). Categoria ou grupo inativo esconde os produtos deles.
- **Sugestões**: pacotes oferecidos ao cliente, com nome, itens do cardápio (produto avulso ou combo) e preço próprio (ex.: "Batata + bebida" por R$ 12,90). Em cada produto ou combo o lojista marca quais sugestões ele oferece. Se algum item estiver indisponível, a sugestão some.
- **Combos**: uma opção desativada some só da etapa; o combo só some se alguma etapa ficar sem nenhuma opção ativa.

- **Produtos**: lista dos cadastrados (filtro por produtos comuns ou combos, ordem com setas, destaque com estrela). O cadastro abre pelo botão "+ Novo produto" ou clicando no item.
  - Tipo **Produto comum**: nome (sempre em maiúsculas), descrição, código sequencial ("Gerar código"), categoria, foto, ficha técnica (o que o cliente pode ou não pode tirar), sugestões que o produto oferece (escolhidas entre as cadastradas), ativo e destaque.
  - Tipo **Combo**: nome, código, foto e etapas (ex.: 1ª lanche, 2ª batata, 3ª bebida). Cada etapa tem as opções, o mínimo e o máximo de escolhas (mínimo 0 = etapa opcional, ex.: sobremesa); cada opção usa o preço da tabela ou um preço promocional, e o total soma as opções escolhidas.
  - Ao salvar, abre um pop-up com a visão do cliente e a simulação do cupom que chega na loja (itens retirados em negrito).
- **Onde vende**: cada produto marca "Vende na loja" e "Vende no delivery". Não aparece no canal desmarcado (combos e sugestões seguem a mesma regra).
- **Sem preço não aparece**: produto sem preço na tabela (para aquele canal) não aparece para o cliente, mesmo ativo. Opção de combo com preço promocional aparece; itens de sugestão usam o preço da sugestão.
- **Planilha** (item próprio no menu): baixar modelo, importar e exportar em Excel (.xlsx); a importação também aceita CSV. Colunas: codigo, nome, descricao, grupo, categoria, preco_loja, preco_delivery, ficha_tecnica (itens separados por `|`; `*` no fim = cliente não pode tirar), ativo, destaque, vende_loja, vende_delivery. Código em branco cria produto novo com código gerado; código existente atualiza. Antes de gravar, mostra o resumo e as linhas com erro. Só produtos comuns. O .xlsx é lido e gravado por `xlsx.js`, sem bibliotecas externas.
- **Tabelas de preço**: uma ou mais tabelas (por loja ou região); cada produto tem preço loja e preço delivery (delivery em branco usa o preço loja).
- **Clientes**: ficha com telefone, nome e endereço; busca pelo telefone. Quem faz pedido pelo cardápio entra (ou é atualizado) sozinho, pelo telefone.
- **Dados da loja**: as lojas liberadas por licença (loja nova vem do Pedido Fácil; o lojista digita a licença em "Ativar loja"). Cada loja tem código, nome fantasia, razão social, CNPJ, WhatsApp que recebe os pedidos, endereço, logo, tabela de preço, atendimento (mesa e/ou delivery, "fechar agora"), link do cardápio com os dois QR Codes (delivery e mesa) para copiar ou baixar, horários da semana (vários por dia, passando da meia-noite), Pix (chave, nome e cidade), formas de pagamento aceitas marcando loja e/ou delivery, e entrega por bairro (taxa por bairro) ou por distância (faixas "até X km", com a localização da loja), com pedido mínimo opcional.
- **Formas de pagamento**: as padrão (Pix, Dinheiro, Cartão de crédito, Cartão de débito, Vale-refeição) e as que o lojista cria; cada criada pode ser desativada ou excluída.
- **Pedidos**: pedidos do dia por loja e situação, com totais (delivery, mesa, ticket médio); abrir o pedido mostra o texto que foi para o WhatsApp e muda a situação (novo, confirmado, em preparo, pronto, saiu para entrega, concluído, cancelado). Atualiza sozinho a cada 30 segundos.

**Cardápio do cliente (PWA)** (`cardapio.html`), aberto pelo link ou QR Code da loja: `/c/<link-da-loja>?canal=delivery` ou `?canal=loja` (mesa).

- Grupos e categorias no topo, destaques e combos, foto e descrição.
- Produto: tirar ingredientes, sugestões, quantidade e observação. Combo: escolhe as opções de cada etapa (mínimo e máximo) e pode tirar ingredientes de cada opção.
- Carrinho com subtotal, taxa de entrega (bairro escolhido ou distância, calculada ao enviar) e pedido mínimo.
- Mesa: nome e número da mesa. Delivery: nome, WhatsApp e endereço. O navegador lembra os dados do cliente para o próximo pedido.
- Pagamento com as formas que a loja aceita naquele canal. Dinheiro: o cliente diz com quanto paga e vê o troco. Pix: depois de fazer o pedido, aparecem o QR Code e o copia e cola com o valor.
- Loja fechada: mostra os horários da semana e não deixa enviar. Loja sem licença ou com mensalidade vencida: "Cardápio indisponível".
- O pedido é gravado no banco (que confere tudo e calcula os preços) e o botão "Enviar pedido pelo WhatsApp" abre a conversa com a loja, com MESA ou DELIVERY no topo.
- Delivery (script 020): menu de baixo com **Cardápio, Pedidos e Perfil**.
  - **Delivery | Retira**: se a loja faz entrega e retirada, o cliente escolhe no topo do cardápio ou no carrinho. Retira não pede endereço e não tem taxa.
  - **Pedidos**: os pedidos feitos neste celular (o celular guarda o código de cada um), com o andamento atualizado a cada 5 segundos (Recebido, Em preparo, Saiu para entrega / Pronto para retirar, Entregue / Retirado).
  - **Repetir pedido**: coloca os itens no carrinho sem enviar; o cliente edita, adiciona e troca o endereço antes de mandar. O que saiu do cardápio fica de fora, com aviso. Só pedidos feitos depois do 020.
  - **Editar** item no carrinho.
  - **Perfil**: nome, WhatsApp, promoções e até 5 endereços guardados no celular (escolher o principal ou apagar), e "Sobre a loja".

**Administração**: fica no repositório separado `pedido-facil-admin`.

## Banco (Supabase)

Scripts em `supabase/` (ver `supabase/README.md`). Arquivos do site que conversam com o banco:

- `config.js`: endereço do projeto e chave **pública** (publishable). Nunca coloque a chave secreta aqui.
- `sb.js`: conexão com o Supabase (login, tabelas, funções, fotos), sem biblioteca externa. O mesmo arquivo está na administração.
- `dados.js`: carrega os cadastros da conta e grava só o que mudou a cada alteração. Fotos e logos vão para o Storage (pasta `imagens/<conta>/`).
- `qr.js`: gerador de QR Code (link do cardápio e Pix), sem biblioteca externa.

Acesso do lojista: ele cria a conta com e-mail e senha ("Criar minha conta"), confirma o e-mail, entra e digita a licença. Sem licença ativada não entra; conta bloqueada vê o aviso; loja parada por pagamento aparece num aviso vermelho no topo.

Configuração no Supabase (Authentication > URL Configuration): **Site URL** = endereço do portal na Vercel, e em **Redirect URLs** o endereço do portal e o da administração. Sem isso, os links de confirmação de e-mail e de "Esqueci minha senha" voltam para o endereço errado.

## Rodar

Não precisa de build: é HTML, CSS e JavaScript puro, publicado na Vercel como site estático (framework "Other"). O `vercel.json` faz o endereço `/c/<link-da-loja>` abrir o cardápio.

## Base de bairros (IBGE, Censo 2022)

A busca "Localizar bairros próximos" do portal usa primeiro a base de endereços do IBGE (CNEFE, Censo 2022),
publicada junto com o site em `bairros/t/` (só nome do bairro e pontos do mapa, sem endereços). Onde a cidade
ainda não tem base, o portal usa o mapa OpenStreetMap, como antes.

Para incluir cidades: acrescente o código IBGE da cidade (7 dígitos) em `bairros/pedido.txt` e envie para o `main`.
A tarefa automática do GitHub (`.github/workflows/bairros.yml`) baixa do IBGE, processa e grava a base sozinha.
Nada vai para o Supabase.
