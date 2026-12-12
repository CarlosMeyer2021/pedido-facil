# Pedido Fácil

Cardápio digital onde o cliente monta o lanche do jeito dele e o pedido vai pelo WhatsApp para a loja.

## O que já tem

**Portal do lojista** (`index.html`)

- Cadastro de produto: nome (sempre em maiúsculas), descrição, categoria, foto e código sequencial gerado pelo botão "Gerar código"
- Tabela de preço: o preço fica separado do produto, ligado pelo código
- Combos: monta o combo com os produtos cadastrados; cada item usa o preço da tabela ou um preço promocional
- Clientes: ficha com telefone, nome e endereço; busca pelo telefone
- Dados da empresa: nome, WhatsApp que recebe os pedidos, CNPJ (opcional, com validação), endereço, horário e logo
- Cada item do menu abre a lista; o cadastro abre pelo botão Novo ou clicando no item
- Ficha técnica: ingredientes do produto, marcando o que o cliente pode tirar
- Opção de upgrade (carne dupla, virar combo) e produto em destaque
- Ordem dos produtos com setas e destaque com estrela
- Ao salvar, abre um pop-up mostrando o produto como o cliente vê; dá para simular o pedido e gerar o cupom que chega na loja, com as observações (ex.: "SEM MAIONESE")

Por enquanto os dados ficam no navegador (localStorage). O Supabase entra depois.

## Rodar

Não precisa de build: é HTML, CSS e JavaScript puro. Abra o `index.html` ou publique na Vercel como site estático.
