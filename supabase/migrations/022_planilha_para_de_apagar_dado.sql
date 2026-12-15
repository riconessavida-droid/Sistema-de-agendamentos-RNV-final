-- =====================================================================
-- A planilha para de apagar o que o servidor escreveu.
-- Rode este arquivo uma vez no Supabase (SQL Editor).
--
-- O BUG, que custou a data da Fabiana e provavelmente várias outras:
--
--   1. Você abre o sistema de manhã. O navegador carrega as fichas e
--      guarda uma cópia. Essa cópia NUNCA mais era atualizada.
--   2. Às 14h a cliente agenda pelo link. A função booking escreve a data
--      de dezembro direto no banco. Tudo certo.
--   3. Às 15h você clica em qualquer coisa na linha dela — marca
--      "realizada", digita um dia, clica em "Avisar".
--   4. O navegador mandava de volta a FICHA INTEIRA, do jeito que estava
--      às 9h. A data escrita às 14h era apagada por cima.
--
-- A reunião continuava na agenda e na Conciliação (outras tabelas), só a
-- planilha perdia a data. E não era só a data: o mesmo clique reescrevia
-- contract_signed, telefone, nome e os valores do contrato — então
-- contrato que o D4Sign marcou como assinado às 10h podia voltar a
-- "pendente" no clique das 15h.
--
-- A correção tem duas partes. Esta aqui é a do banco: em vez de o
-- navegador mandar o objeto inteiro que ele acha que é verdade, ele passa
-- a mandar só "no mês X, mude Y", e QUEM FUNDE É O BANCO, em cima do
-- valor que está lá naquele instante. A outra parte está no frontend, que
-- passa a chamar esta função e a gravar só as colunas que mudaram.
-- =====================================================================


-- ---------------------------------------------------------------------
-- merge_meeting_data — funde uma mudança de mês na ficha, sem corrida.
--
-- Recebe o id do cliente, a chave do mês ("2026-12") e um patch
-- ({"customDate": 14} ou {"status": "DONE"}).
--
-- POR QUE É SEGURO: o SELECT ... FOR UPDATE trava a linha daquele
-- cliente até o fim da função. Dois cliques simultâneos — ou um clique e
-- um agendamento chegando pelo link no mesmo segundo — entram em fila em
-- vez de um apagar o outro. E os meses que não estão no patch nem são
-- tocados.
--
-- NULO APAGA A CHAVE. {"customDate": null} remove a data daquele mês, que
-- é o que acontece quando você limpa o campo na tela. Sem isso, apagar
-- seria impossível: JSON não carrega "undefined", então a chave
-- simplesmente não viajaria e o valor antigo ficaria.
--
-- Devolve o status_by_month inteiro já atualizado. A tela usa esse
-- retorno para corrigir a cópia dela — ou seja, cada clique agora
-- RESSINCRONIZA aquele cliente em vez de desatualizá-lo.
--
-- Fica SECURITY INVOKER (o padrão) de propósito: a função roda com as
-- permissões de quem chamou, então o RLS da tabela clients continua
-- valendo igual. Ela não é uma porta dos fundos.
-- ---------------------------------------------------------------------
create or replace function public.merge_meeting_data(
  p_client_id text,
  p_month_key text,
  p_patch     jsonb
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  atual     jsonb;
  do_mes    jsonb;
  nulos     text[];
  resultado jsonb;
begin
  if p_month_key is null or p_month_key = '' then
    raise exception 'merge_meeting_data: mês vazio';
  end if;

  select coalesce(status_by_month, '{}'::jsonb)
    into atual
    from public.clients
   where id::text = p_client_id
   for update;

  -- Cliente não existe (ou o RLS não deixa ver): devolve nulo e a tela
  -- avisa, em vez de fingir que gravou.
  if atual is null then
    return null;
  end if;

  do_mes := coalesce(atual -> p_month_key, '{}'::jsonb) || coalesce(p_patch, '{}'::jsonb);

  select coalesce(array_agg(key), '{}'::text[])
    into nulos
    from jsonb_each(coalesce(p_patch, '{}'::jsonb))
   where value = 'null'::jsonb;

  do_mes := do_mes - nulos;

  resultado := jsonb_set(atual, array[p_month_key], do_mes, true);

  update public.clients
     set status_by_month = resultado
   where id::text = p_client_id;

  return resultado;
end;
$$;

grant execute on function public.merge_meeting_data(text, text, jsonb) to authenticated;


-- ---------------------------------------------------------------------
-- Conferir que está no lugar:
--
--   select proname from pg_proc where proname = 'merge_meeting_data';
--
-- Teste sem risco (põe e tira uma data num mês que não existe na ficha):
--
--   select public.merge_meeting_data(
--     (select id::text from public.clients order by created_at desc limit 1),
--     '1999-01', '{"customDate": 9}'::jsonb);
--
--   select public.merge_meeting_data(
--     (select id::text from public.clients order by created_at desc limit 1),
--     '1999-01', '{"customDate": null}'::jsonb);
--
-- O primeiro devolve o status_by_month com um "1999-01" dentro; o segundo
-- devolve com "1999-01": {} — mês de mentira, nenhum dado real tocado.
-- Para limpar de vez:
--
--   update public.clients
--      set status_by_month = status_by_month - '1999-01'
--    where status_by_month ? '1999-01';
-- ---------------------------------------------------------------------
