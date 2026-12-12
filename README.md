# Pedido Fácil

Cardápio digital onde o cliente monta o lanche do jeito dele e o pedido vai pelo WhatsApp para a loja.

## O que já tem

**Portal do lojista** (`index.html`), com menu lateral à esquerda:

- **Produtos**: lista dos cadastrados (filtro por produtos comuns ou combos, ordem com setas, destaque com estrela). O cadastro abre pelo botão "+ Novo produto" ou clicando no item.
  - Tipo **Produto comum**: nome (sempre em maiúsculas), descrição, código sequencial ("Gerar código"), categoria, foto, ficha técnica (o que o cliente pode ou não pode tirar), upgrade e destaque.
  - Tipo **Combo**: nome, código, foto e etapas (ex.: 1ª lanche, 2ª batata, 3ª bebida). Cada etapa tem as opções que o cliente escolhe; cada opção usa o preço da tabela ou um preço promocional.
  - Ao salvar, abre um pop-up com a visão do cliente e a simulação do cupom que chega na loja (itens retirados em negrito).
- **Tabelas de preço**: uma ou mais tabelas (por loja ou região); o preço é por código do produto.
- **Clientes**: ficha com telefone, nome e endereço; busca pelo telefone.
- **Dados da loja**: uma ou mais lojas. Cada loja tem código (escolhido pelo lojista, sem repetir), nome fantasia (o que o cliente vê), nome oficial (razão social), CNPJ opcional com validação, WhatsApp que recebe os pedidos, endereço, horário, logo e a tabela de preço que usa.

Por enquanto os dados ficam no navegador (localStorage). O Supabase entra depois.

## Rodar

Não precisa de build: é HTML, CSS e JavaScript puro. Abra o `index.html` ou publique na Vercel como site estático.
