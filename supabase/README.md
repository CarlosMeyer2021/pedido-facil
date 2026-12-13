# Banco de dados (Supabase)

Scripts em ordem. Rode cada um no Supabase: **SQL Editor > New query > colar > Run**.

| Script | O que cria |
|---|---|
| `001_plataforma.sql` | Área do administrador: contas (seus clientes), usuários (login), lojas com mensalidade, cobranças, regras de acesso e o resumo `vw_contas_resumo` |

Depois do `001`, torne-se administrador (instruções no fim do arquivo).

## Regras de acesso (resumo)

- **Administrador** (você): vê e altera tudo, pode deixar um cliente acima do plano.
- **Dono da loja**: vê só a própria conta; cadastra, edita e exclui lojas da conta até o limite do plano; não altera mensalidade nem plano; vê as próprias cobranças.
- **Funcionário**: vê as lojas da conta; não cadastra, não vê cobranças.
- **Sem login**: não vê nada destas tabelas.

Quem barra é o banco (RLS), não a tela: mesmo chamando a API direto, ninguém lê dado de outra conta.
