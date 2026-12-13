# Pedido Fácil

Cardápio digital onde o cliente monta o lanche do jeito dele e o pedido vai pelo WhatsApp para a loja.

## O que já tem

**Portal do lojista** (`index.html`), com menu lateral à esquerda, nesta ordem: Dados da loja, Clientes, Grupos, Categorias, Produtos, Sugestões, Tabelas de preço, Planilha. Grupos, categorias e produtos têm chave de ativo/inativo: desativado some do cardápio do cliente.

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
- **Clientes**: ficha com telefone, nome e endereço; busca pelo telefone.
- **Dados da loja**: uma ou mais lojas. Cada loja tem código (escolhido pelo lojista, sem repetir), nome fantasia (o que o cliente vê), nome oficial (razão social), CNPJ opcional com validação, WhatsApp que recebe os pedidos, endereço, horário, logo e a tabela de preço que usa.

**Administração** (`admin.html`): área só do dono do sistema, fora do menu do lojista.

- Cadastro dos clientes (nome, CNPJ ou CPF, responsável, WhatsApp, e-mail de login, situação, cliente desde, dia de vencimento, limite de lojas do plano, observações)
- Lojas de cada cliente com a mensalidade de cada uma; o total do cliente é a soma
- Resumo: clientes, lojas, receita mensal e atrasados; filtro por situação e busca

Importante: até existir login, qualquer pessoa com o endereço `admin.html` consegue abrir essa página. Com o Supabase ela passa a exigir login de administrador.

Por enquanto os dados ficam no navegador (localStorage). O Supabase entra depois.

## Rodar

Não precisa de build: é HTML, CSS e JavaScript puro. Abra o `index.html` ou publique na Vercel como site estático.
