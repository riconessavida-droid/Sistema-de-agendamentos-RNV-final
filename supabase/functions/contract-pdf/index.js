// =====================================================================
// Edge Function: contract-pdf
//
// Entrega o PDF do contrato assinado quando o Eduardo clica em
// "Baixar PDF" na ficha do cliente.
//
// POR QUE EXISTE: o botão antigo apontava direto para um endereço que o
// D4Sign devolve no momento do download — e esse endereço VENCE em
// poucos minutos. O sistema guardava o endereço, não o arquivo, então
// todo clique feito depois caía em "link expirado". Nunca funcionou uma
// única vez desde que foi criado.
//
// COMO FUNCIONA AGORA, em duas situações:
//
//   1) O PDF já está guardado no balde "contratos" (todo contrato
//      assinado a partir de agora, porque o d4sign-sync guarda na hora).
//      Então aqui não se fala com o D4Sign: só gera um link assinado
//      novo, válido por 5 minutos, e devolve. Instantâneo e sem gastar
//      requisição.
//
//   2) O PDF ainda NÃO está guardado (todos os contratos antigos, o do
//      Jefferson entre eles). Então pede ao D4Sign um endereço novo
//      AGORA — que está vivo neste instante —, baixa os bytes, guarda o
//      arquivo no balde, anota o caminho na ficha e devolve o link.
//      Da segunda vez em diante esse cliente cai no caso 1.
//
// É isso que dispensa varrer os 648 documentos de uma vez: o acervo se
// forma conforme você usa, um contrato por clique.
//
// ⚠️ TETO DA API: o plano do D4Sign permite 10 requisições por HORA, e
// esse teto é dividido com o d4sign-sync (que roda de hora em hora aos
// :10). Esta função gasta NO MÁXIMO 1 requisição por clique, e só no
// caso 2 — o mesmo contrato nunca custa duas vezes. Se o teto estourar,
// devolve recado explicando, em vez de falhar calada.
//
// Deploy:  Verify JWT LIGADO (quem chama é a tela, com a sessão do
//          Eduardo logado — contrato tem CPF e endereço, não pode ficar
//          aberto para quem souber o endereço da função).
// Segredos: D4SIGN_TOKEN_API, D4SIGN_CRYPT_KEY (os mesmos que já existem)
//
// Body: {"clientId": "<uuid da ficha>"}  ou  {"docUuid": "<uuid do doc>"}
// =====================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const API_BASE = "https://secure.d4sign.com.br/api/v1";
const BUCKET = "contratos";

// Quanto tempo o link devolvido vale. Curto de propósito: é o bastante
// para o navegador baixar e não deixa um endereço com CPF circulando.
const LINK_TTL_SECONDS = 300;

// ⚠️ supabase.functions.invoke manda apikey e x-client-info junto; sem
// liberar esses dois o navegador barra a chamada no CORS antes de ela
// sair. Já custou uma depuração inteira em 31/07/2026.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS"
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "content-type": "application/json" }
  });

// O arquivo dentro do balde se chama pelo uuid do documento no D4Sign:
// estável, único, e dá para rastrear o arquivo de volta à origem. Assim
// um contrato novo do mesmo cliente (renovação) não sobrescreve o antigo.
const caminhoDoPdf = (docUuid) => docUuid + ".pdf";

// Nome amigável na hora de salvar no computador. Sem isso o arquivo
// baixaria com o uuid como nome, que não diz nada para quem procura
// depois na pasta de downloads.
function nomeDoArquivo(nome, docUuid) {
  const limpo = (nome ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9 ]/g, "").trim();
  return limpo ? "Contrato - " + limpo + ".pdf" : "Contrato " + docUuid + ".pdf";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "use POST" }, 405);

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL"),
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
  );

  let body = {};
  try {
    body = await req.json();
  } catch {
    // Corpo vazio é erro de chamada, não do banco — responde direto.
    return json({ ok: false, error: "mande {clientId} ou {docUuid}" }, 400);
  }

  const clientId = body?.clientId ?? null;
  let docUuid = body?.docUuid ?? null;

  if (!clientId && !docUuid) {
    return json({ ok: false, error: "mande {clientId} ou {docUuid}" }, 400);
  }

  // ----------------------------------------------------------- a ficha
  let client = null;
  if (clientId) {
    const { data, error } = await supabase
      .from("clients")
      .select("id, name, contract_doc_uuid, contract_pdf_path")
      .eq("id", clientId)
      .maybeSingle();

    // Leitura que falha ABORTA. Lição de 14/09/2026: erro de leitura
    // descartado fez o d4sign-sync redescobrir 659 documentos e apagar
    // contrato já processado. Melhor parar e dizer do que seguir cego.
    if (error) return json({ ok: false, error: "não consegui ler a ficha: " + error.message }, 500);
    if (!data) return json({ ok: false, error: "cliente não encontrado" }, 404);

    client = data;
    if (!docUuid) docUuid = data.contract_doc_uuid ?? null;

    // Caso 1: o arquivo já está guardado. Nem toca no D4Sign.
    if (data.contract_pdf_path) {
      const assinado = await linkAssinado(supabase, data.contract_pdf_path, nomeDoArquivo(data.name, docUuid ?? ""));
      if (assinado.ok) return json({ ok: true, url: assinado.url, origem: "guardado" });
      // Arquivo anotado na ficha mas ausente no balde (apagado à mão,
      // por exemplo). Não desiste: limpa a anotação e segue para buscar
      // de novo no D4Sign, mais abaixo.
      await supabase.from("clients")
        .update({ contract_pdf_path: null, contract_pdf_path_at: null })
        .eq("id", clientId);
    }
  }

  // A ficha pode não ter o documento ligado — acontece com quem foi
  // marcado "assinado" à mão, antes do sync existir. A tabela de
  // documentos ainda sabe, então pergunta a ela antes de desistir.
  if (!docUuid && clientId) {
    const { data } = await supabase
      .from("d4sign_documents")
      .select("doc_uuid, pdf_path, last_seen_at")
      .eq("matched_client_id", clientId)
      .order("last_seen_at", { ascending: false })
      .limit(1);
    if (data && data.length) docUuid = data[0].doc_uuid;
  }

  if (!docUuid) {
    return json({
      ok: false,
      error: "esta ficha não tem contrato do D4Sign ligado a ela. O selo verde pode ter sido marcado à mão — nesse caso o PDF só existe no painel do D4Sign."
    }, 404);
  }

  // O documento pode já ter o arquivo guardado mesmo sem a ficha saber
  // (contrato de quem ainda não virou cliente, ou ficha recriada).
  const { data: docRow } = await supabase
    .from("d4sign_documents")
    .select("doc_uuid, pdf_path, signer_name")
    .eq("doc_uuid", docUuid)
    .maybeSingle();

  const nomeArquivo = nomeDoArquivo(client?.name ?? docRow?.signer_name ?? "", docUuid);

  if (docRow?.pdf_path) {
    const assinado = await linkAssinado(supabase, docRow.pdf_path, nomeArquivo);
    if (assinado.ok) {
      // Aproveita e conserta a ficha, para o próximo clique ser direto.
      if (clientId && !client?.contract_pdf_path) {
        await supabase.from("clients")
          .update({ contract_pdf_path: docRow.pdf_path, contract_pdf_path_at: new Date().toISOString() })
          .eq("id", clientId);
      }
      return json({ ok: true, url: assinado.url, origem: "guardado" });
    }
  }

  // --------------------------------------- caso 2: buscar no D4Sign
  const tokenApi = (Deno.env.get("D4SIGN_TOKEN_API") ?? "").trim();
  const cryptKey = (Deno.env.get("D4SIGN_CRYPT_KEY") ?? "").trim();
  if (!tokenApi || !cryptKey) {
    return json({ ok: false, error: "faltam os segredos D4SIGN_TOKEN_API e D4SIGN_CRYPT_KEY" }, 500);
  }

  const auth = "tokenAPI=" + encodeURIComponent(tokenApi) + "&cryptKey=" + encodeURIComponent(cryptKey);
  let endereco = null;

  try {
    const resposta = await fetch(
      API_BASE + "/documents/" + encodeURIComponent(docUuid) + "/download?" + auth,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ document: "true", language: "pt" })
      }
    );
    const texto = await resposta.text();

    if (resposta.status === 429) {
      return json({
        ok: false,
        error: "o D4Sign limitou as consultas nesta hora (são 10 por hora, divididas com a rodada automática dos contratos). Tenta de novo daqui a pouco — este contrato ainda não foi guardado."
      }, 429);
    }
    if (!resposta.ok) {
      return json({ ok: false, error: "o D4Sign recusou o download (HTTP " + resposta.status + "): " + texto.slice(0, 200) }, 502);
    }

    let dados = null;
    try {
      dados = JSON.parse(texto);
    } catch {
      return json({ ok: false, error: "o D4Sign devolveu resposta que não é JSON: " + texto.slice(0, 200) }, 502);
    }
    endereco = dados?.url ?? dados?.link ?? null;
  } catch (e) {
    return json({ ok: false, error: "não consegui falar com o D4Sign: " + String(e?.message ?? e) }, 502);
  }

  if (!endereco) {
    return json({ ok: false, error: "o D4Sign respondeu sem endereço de download para este documento" }, 502);
  }

  // Baixar os bytes AGORA, enquanto o endereço está vivo. Este fetch vai
  // no armazenamento deles, não na API — não gasta do teto de 10/hora.
  let bytes = null;
  try {
    const arquivo = await fetch(endereco);
    if (!arquivo.ok) {
      return json({ ok: false, error: "o endereço do D4Sign respondeu HTTP " + arquivo.status + " na hora de baixar" }, 502);
    }
    bytes = new Uint8Array(await arquivo.arrayBuffer());
  } catch (e) {
    return json({ ok: false, error: "não consegui baixar o arquivo: " + String(e?.message ?? e) }, 502);
  }

  if (!bytes || bytes.length === 0) {
    return json({ ok: false, error: "o D4Sign devolveu um arquivo vazio" }, 502);
  }

  // ------------------------------------------------- guardar de verdade
  const caminho = caminhoDoPdf(docUuid);
  const { error: upErr } = await supabase.storage
    .from(BUCKET)
    .upload(caminho, bytes, { contentType: "application/pdf", upsert: true });

  if (upErr) {
    return json({
      ok: false,
      error: "baixei o contrato mas não consegui guardar no balde '" + BUCKET + "': " + upErr.message + ". Confere se a migration 020 rodou."
    }, 500);
  }

  const agora = new Date().toISOString();

  // Anota nos dois lugares. Falha aqui NÃO cancela o download: o arquivo
  // já está guardado e o Eduardo quer o PDF agora. No pior caso o
  // próximo clique gasta uma requisição de novo.
  if (clientId) {
    await supabase.from("clients")
      .update({ contract_pdf_path: caminho, contract_pdf_path_at: agora })
      .eq("id", clientId);
  }
  await supabase.from("d4sign_documents")
    .update({ pdf_path: caminho, pdf_path_at: agora })
    .eq("doc_uuid", docUuid);

  const assinado = await linkAssinado(supabase, caminho, nomeArquivo);
  if (!assinado.ok) {
    return json({ ok: false, error: "guardei o contrato mas não consegui gerar o link: " + assinado.error }, 500);
  }

  return json({ ok: true, url: assinado.url, origem: "baixado_agora" });
});

/**
 * Link de download temporário para um arquivo do balde privado.
 *
 * Quem assina é a chave de serviço, aqui dentro. Por isso o balde pode
 * ficar 100% privado e o navegador nunca fala direto com ele — sem
 * policy de Storage para configurar à mão no painel.
 */
async function linkAssinado(supabase, caminho, nomeArquivo) {
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(caminho, LINK_TTL_SECONDS, { download: nomeArquivo });

  if (error || !data?.signedUrl) {
    return { ok: false, error: error?.message ?? "sem link" };
  }
  return { ok: true, url: data.signedUrl };
}
