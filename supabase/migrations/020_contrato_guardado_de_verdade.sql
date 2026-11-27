-- =====================================================================
-- O contrato assinado passa a ser GUARDADO, não apenas apontado.
-- Rode este arquivo uma vez no Supabase (SQL Editor).
--
-- POR QUE EXISTE: o botão "Baixar PDF" na ficha do cliente nunca
-- funcionou. O D4Sign não entrega o arquivo quando a gente pede o
-- download — ele entrega um ENDEREÇO temporário, que vale por poucos
-- minutos. O d4sign-sync guardava esse endereço em
-- clients.contract_pdf_url, e o botão abria ele. Quando o Eduardo
-- clicava, horas ou dias depois, o endereço já estava morto: "link
-- expirado". O PDF nunca entrou no sistema.
--
-- A migration 009 já avisava disso ("o link do D4Sign é temporário;
-- guardamos junto de quando foi gerado para saber quando renovar") e a
-- coluna contract_pdf_url_at existe para isso — mas a renovação nunca
-- foi construída. Em vez de renovar endereço, agora guardamos o arquivo:
-- o d4sign-sync baixa os bytes no instante em que o endereço ainda está
-- vivo e salva o PDF no Storage. Aí o botão gera um link novo a cada
-- clique, e não expira mais.
--
-- Depois de rodar, cole as funções:
--   - d4sign-sync   (atualizada: passa a salvar o arquivo)
--   - contract-pdf  (nova: entrega o link de download, Verify JWT LIGADO)
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1) O balde onde os contratos ficam guardados.
--
-- PRIVADO, e isso não é detalhe: o contrato tem nome, CPF e endereço
-- completo do cliente. Público seria vazar dado sensível para qualquer
-- um com o endereço do arquivo. Quem entrega o download é a função
-- contract-pdf, que usa a chave de serviço e gera um link assinado de
-- curta duração na hora do clique.
--
-- Por ser a função que serve o arquivo, NÃO é preciso criar policy de
-- leitura em storage.objects: a chave de serviço passa por cima do RLS,
-- e o navegador nunca fala direto com o balde.
--
-- Limite de 20MB por arquivo e só PDF: o que vem do D4Sign é sempre um
-- PDF de poucas centenas de KB. O limite é cinto de segurança, para um
-- retorno estranho da API não encher o plano grátis (1GB).
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('contratos', 'contratos', false, 20971520, array['application/pdf'])
on conflict (id) do update
  set public             = false,
      file_size_limit    = 20971520,
      allowed_mime_types = array['application/pdf'];


-- ---------------------------------------------------------------------
-- 2) Onde o arquivo foi guardado.
--
-- Guarda o CAMINHO dentro do balde ("<uuid do documento>.pdf"),
-- não um endereço de internet. Caminho não expira; endereço expira — foi
-- exatamente a confusão que quebrou o botão.
--
-- O nome do arquivo é o uuid do documento no D4Sign porque é estável e
-- único: o mesmo cliente pode assinar contrato novo depois (renovação)
-- sem sobrescrever o antigo, e dá para rastrear o arquivo de volta ao
-- documento de origem.
--
-- contract_pdf_url FICA NO LUGAR, de propósito: as fichas antigas ainda
-- têm o endereço vencido lá, e apagar isso agora só perderia a pista de
-- qual documento gerou o quê. Ele deixa de ser a verdade, mas não
-- atrapalha.
-- ---------------------------------------------------------------------
alter table public.clients
  add column if not exists contract_pdf_path    text;
alter table public.clients
  add column if not exists contract_pdf_path_at timestamptz;

-- O mesmo na tabela dos documentos, que é o histórico completo: um
-- cliente tem a ficha, mas o contrato (inclusive de quem não virou
-- cliente) vive aqui.
alter table public.d4sign_documents
  add column if not exists pdf_path    text;
alter table public.d4sign_documents
  add column if not exists pdf_path_at timestamptz;


-- ---------------------------------------------------------------------
-- 3) Conferir que rodou:
--
--   select id, name, public, file_size_limit
--     from storage.buckets where id = 'contratos';
--
--   select count(*) filter (where contract_signed)              as assinados,
--          count(*) filter (where contract_pdf_path is not null) as com_arquivo
--     from public.clients;
--
-- Logo depois de rodar, "com_arquivo" vem ZERO e está certo: nenhum
-- contrato foi guardado ainda. Eles entram um por um, na primeira vez
-- que você clicar em "Baixar PDF" de cada cliente (o sistema pede o
-- arquivo ao D4Sign naquele momento e guarda), e automaticamente para
-- todo contrato novo que for assinado daqui pra frente.
-- ---------------------------------------------------------------------
