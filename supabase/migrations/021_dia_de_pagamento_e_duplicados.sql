-- =====================================================================
-- 1) Dia de pagamento combinado com o cliente
-- 2) "São clientes diferentes" na tela de Duplicados
-- Rode este arquivo uma vez no Supabase (SQL Editor).
--
-- Não precisa colar função nenhuma depois desta. É só banco + tela.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1) O dia que o Eduardo combinou de receber.
--
-- POR QUE SÓ O DIA, SEM MÊS: o mês ele já sabe de cabeça — é o mês da
-- cobrança daquele cliente, que a planilha mostra em laranja. O que se
-- perde hoje é o acerto feito na conversa ("meu cartão vira dia 15"),
-- que não tinha onde ser anotado e acabava num papel ou na memória.
--
-- É ANOTAÇÃO, e isso foi decidido: o Faturamento continua calculando a
-- data provável dele (dia do 5º encontro). Os dois números podem
-- divergir de propósito — um é o que o sistema projeta, o outro é o que
-- foi combinado.
--
-- O CHECK aceita 1 a 31 e nada mais. Não existe validação de "31 de
-- fevereiro" aqui de propósito: é lembrete para gente ler, não data
-- para máquina calcular.
-- ---------------------------------------------------------------------
alter table public.clients
  add column if not exists payment_day smallint;

alter table public.clients drop constraint if exists clients_payment_day_check;
alter table public.clients add constraint clients_payment_day_check
  check (payment_day is null or (payment_day >= 1 and payment_day <= 31));


-- ---------------------------------------------------------------------
-- 2) Grupos de duplicados que o Eduardo já conferiu e NÃO são duplicados.
--
-- POR QUE EXISTE: a tela de Duplicados só sabia apagar. Só que vários
-- grupos de lá são legítimos — a Bruna fez dois contratos seguidos, a
-- Ana Carolina são três pessoas diferentes com o mesmo primeiro nome.
-- Sem um jeito de dizer "conferi, está certo", a lista nunca esvazia e
-- o único botão disponível era o que apaga cliente de verdade. O medo
-- de clicar era justificado.
--
-- ⚠️ A CHAVE É O CONJUNTO DE REGISTROS, não o telefone nem o nome, e
-- isso é de propósito. Se fosse pelo telefone, no dia em que um TERCEIRO
-- registro aparecesse com aquele mesmo telefone — aí sim uma duplicata
-- de verdade — o sistema ficaria calado, porque o telefone já estaria
-- marcado como resolvido. Pelo conjunto, qualquer registro novo forma um
-- conjunto diferente e o aviso volta a aparecer.
--
-- A chave é montada na tela: ids do grupo ordenados e unidos por "|".
-- Ordenados porque a ordem em que os clientes aparecem na tela pode
-- mudar, e o mesmo grupo precisa gerar sempre a mesma chave.
-- ---------------------------------------------------------------------
create table if not exists public.duplicate_dismissals (
  chave       text primary key,
  client_ids  text[] not null,
  -- Guardado só para leitura humana depois ("quem foi que marcou isso?").
  marcado_por text,
  created_at  timestamptz not null default now()
);

alter table public.duplicate_dismissals enable row level security;

drop policy if exists duplicate_dismissals_rw on public.duplicate_dismissals;
create policy duplicate_dismissals_rw
  on public.duplicate_dismissals
  for all
  using (true)
  with check (true);


-- ---------------------------------------------------------------------
-- Conferir:
--   select name, payment_day from public.clients where payment_day is not null;
--   select chave, client_ids, marcado_por, created_at from public.duplicate_dismissals;
--
-- Desfazer uma marcação feita por engano (o grupo volta a aparecer):
--   delete from public.duplicate_dismissals where chave = '<a chave>';
-- ---------------------------------------------------------------------
