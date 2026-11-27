import { supabase } from './supabaseClient';

/**
 * Baixar o contrato assinado do cliente.
 *
 * POR QUE ESTE ARQUIVO EXISTE: o botão "Baixar PDF" aparece em duas
 * telas — a tabela do computador (App.tsx) e o cartão do celular
 * (ClientCardMobile.tsx). O motor de horários deste projeto já vive
 * duplicado em dois lugares e eles divergiram em agosto/2026, com uma
 * tela mostrando horário livre que a outra sabia estar ocupado. Aqui a
 * regra fica num lugar só e as duas telas chamam.
 *
 * O download NÃO aponta mais para o D4Sign. Quem responde é a Edge
 * Function contract-pdf, que devolve um link do nosso próprio Storage,
 * gerado na hora e válido por 5 minutos. O endereço do D4Sign vencia em
 * poucos minutos e era guardado no banco — foi por isso que o botão
 * nunca funcionou desde que foi criado.
 */

interface RespostaContrato {
  ok: boolean;
  url?: string;
  /** "guardado" = já estava no sistema; "baixado_agora" = buscou no D4Sign. */
  origem?: string;
  error?: string;
}

/**
 * O recado de erro útil vem no CORPO da resposta, não na mensagem do
 * erro: a invoke do supabase-js resume qualquer status fora do 2xx como
 * "Edge Function returned a non-2xx status code", que não ajuda ninguém.
 * É no corpo que está, por exemplo, o aviso de que o D4Sign limitou as
 * consultas nesta hora.
 */
async function detalheDoErro(error: unknown): Promise<string | null> {
  if (!error || typeof error !== 'object') return null;
  const contexto = (error as { context?: unknown }).context;
  if (!contexto || typeof contexto !== 'object') return null;
  const json = (contexto as { json?: unknown }).json;
  if (typeof json !== 'function') return null;
  try {
    const corpo = await (json as () => Promise<unknown>).call(contexto);
    if (corpo && typeof corpo === 'object') {
      const texto = (corpo as { error?: unknown }).error;
      if (typeof texto === 'string' && texto.trim()) return texto;
    }
  } catch {
    // Corpo ilegível: cai na mensagem genérica, que é melhor que nada.
  }
  return null;
}

function mensagemDoErro(error: unknown): string {
  if (error instanceof Error) return error.message;
  return 'erro inesperado';
}

/** Pede o link do contrato à Edge Function. */
export async function pedirContratoPdf(clientId: string): Promise<RespostaContrato> {
  try {
    const { data, error } = await supabase.functions.invoke('contract-pdf', {
      body: { clientId }
    });

    if (error) {
      const detalhe = await detalheDoErro(error);
      return { ok: false, error: detalhe ?? mensagemDoErro(error) };
    }

    const corpo = (data ?? {}) as RespostaContrato;
    if (!corpo.ok || !corpo.url) {
      return { ok: false, error: corpo.error ?? 'a função não devolveu o link do arquivo' };
    }
    return { ok: true, url: corpo.url, origem: corpo.origem };
  } catch (error: unknown) {
    return { ok: false, error: mensagemDoErro(error) };
  }
}

/**
 * Entrega o arquivo ao navegador.
 *
 * Baixa como blob e clica num link invisível em vez de navegar para o
 * endereço: assim o Eduardo não sai da tela em que estava, e se o link
 * falhar ele vê um aviso em vez de perder o que tinha aberto. Se o
 * navegador não topar o blob (iPhone antigo em modo aplicativo), cai na
 * navegação direta, que sempre funciona.
 */
async function entregarArquivo(url: string, nomeSugerido: string): Promise<void> {
  try {
    const resposta = await fetch(url);
    if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
    const blob = await resposta.blob();
    const enderecoLocal = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = enderecoLocal;
    link.download = nomeSugerido;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    // Espera o navegador começar a baixar antes de soltar o endereço.
    setTimeout(() => URL.revokeObjectURL(enderecoLocal), 10_000);
  } catch {
    window.location.href = url;
  }
}

/** Nome com que o arquivo chega na pasta de downloads. */
function nomeDoArquivo(nomeDoCliente: string): string {
  const limpo = nomeDoCliente
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 ]/g, '')
    .trim();
  return limpo ? `Contrato - ${limpo}.pdf` : 'Contrato.pdf';
}

/**
 * Pede e entrega o contrato. Devolve a mensagem de erro quando não dá,
 * para a tela decidir como avisar.
 */
export async function baixarContratoPdf(
  client: Readonly<{ id: string; name: string }>
): Promise<{ ok: boolean; error?: string }> {
  const resposta = await pedirContratoPdf(client.id);
  if (!resposta.ok || !resposta.url) {
    return { ok: false, error: resposta.error };
  }
  await entregarArquivo(resposta.url, nomeDoArquivo(client.name));
  return { ok: true };
}
