// =====================================================================
// Edge Function: booking
// Atende a PÁGINA PÚBLICA de agendamento (a que substitui o eAgenda).
//
// Cinco ações, numa função só para o deploy manual ser um só:
//   availability -> horários livres (link pessoal ou geral)
//   create       -> cria o agendamento
//   admin_create -> o painel marca em nome de um cliente cadastrado
//   manage       -> dados da página "sua reunião"
//   cancel       -> cancela (respeitando o prazo mínimo)
//
// Deploy: verify-jwt DESLIGADO (a página é pública, não tem sessão).
// A função usa a service_role e é a ÚNICA porta entre a internet e o
// banco — a página nunca fala direto com o Supabase.
//
// ⚠️ A lógica de horários abaixo é ESPELHO de scheduling/availability.ts,
//    scheduling/timezone.ts e scheduling/holidays.ts. Mudou a regra lá,
//    mude aqui (os testes do frontend cobrem a outra ponta).
// =====================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const TIMEZONE = "America/Sao_Paulo";
const MS_PER_HOUR = 3_600_000;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS"
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...CORS }
  });

const pad = (n: number) => String(n).padStart(2, "0");

// ---------------------------------------------------------------- fuso
const partsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TIMEZONE, hour12: false,
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit"
});

function civilParts(instant: Date) {
  const parts = partsFormatter.formatToParts(instant);
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value ?? 0);
  return {
    year: get("year"), month: get("month"), day: get("day"),
    hour: get("hour") % 24, minute: get("minute"), second: get("second")
  };
}

function offsetMinutesAt(instant: Date): number {
  const c = civilParts(instant);
  return (Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute, c.second) - instant.getTime()) / 60000;
}

function zonedToInstant(day: string, time: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const naive = Date.UTC(y, m - 1, d, hh, mm);
  const first = naive - offsetMinutesAt(new Date(naive)) * 60000;
  return new Date(naive - offsetMinutesAt(new Date(first)) * 60000);
}

function toDayKey(instant: Date): string {
  const c = civilParts(instant);
  return `${c.year}-${pad(c.month)}-${pad(c.day)}`;
}

function toTimeKey(instant: Date): string {
  const c = civilParts(instant);
  return `${pad(c.hour)}:${pad(c.minute)}`;
}

function addDays(day: string, delta: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const x = new Date(Date.UTC(y, m - 1, d + delta));
  return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`;
}

function weekdayOf(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

const timeToMinutes = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};
const minutesToTime = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

// ------------------------------------------------------------ feriados
function easterSunday(year: number): string {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${pad(month)}-${pad(day)}`;
}

function holidaySet(fromDay: string, toDay: string, settings: any, overrides: any[]): Set<string> {
  const result = new Set<string>();
  const firstYear = Number(fromDay.slice(0, 4));
  const lastYear = Number(toDay.slice(0, 4));

  for (let year = firstYear; year <= lastYear; year++) {
    const easter = easterSunday(year);
    const days: string[] = [];

    if (settings.block_national_holidays) {
      days.push(
        `${year}-01-01`, addDays(easter, -48), addDays(easter, -47), addDays(easter, -2),
        `${year}-04-21`, `${year}-05-01`, addDays(easter, 60), `${year}-09-07`,
        `${year}-10-12`, `${year}-11-02`, `${year}-11-15`, `${year}-11-20`, `${year}-12-25`
      );
    }
    if (settings.block_state_holidays && settings.state_code === "SP") {
      days.push(`${year}-07-09`);
    }
    /**
     * Municipais: dia de São José (19/03, padroeiro), aniversário de São
     * José dos Campos (27/07) e aniversário de Caçapava (14/04) — as duas
     * cidades onde o movimento para. Datas fixas, valem para qualquer ano.
     * Espelho de scheduling/holidays.ts.
     */
    if (settings.block_municipal_holidays !== false) {
      days.push(`${year}-03-19`, `${year}-07-27`, `${year}-04-14`);
    }
    for (const day of days) {
      if (day >= fromDay && day <= toDay) result.add(day);
    }
  }

  for (const override of overrides ?? []) {
    if (override.kind === "allow") result.delete(override.day);
    else if (override.day >= fromDay && override.day <= toDay) result.add(override.day);
  }
  return result;
}

// ------------------------------------------------------------- horários
function blockHitsSlot(block: any, day: string, time: string, duration: number): boolean {
  const to = block.date_to ?? block.date_from;
  if (day < block.date_from || day > to) return false;
  if (!block.time_from || !block.time_to) return true;

  const slotStart = timeToMinutes(time);
  const slotEnd = slotStart + duration;
  const blockStart = timeToMinutes(block.time_from.slice(0, 5));
  const blockEnd = timeToMinutes(block.time_to.slice(0, 5));
  return slotStart < blockEnd && slotEnd > blockStart;
}

type FreeSlot = { day: string; time: string; startsAt: Date };

function computeFreeSlots(
  now: Date, settings: any, rules: any[], blocks: any[], taken: Set<number>, overrides: any[]
): FreeSlot[] {
  const duration = settings.slot_duration_minutes;
  const today = toDayKey(now);
  const lastDay = addDays(today, settings.max_advance_days);
  const earliest = now.getTime() + settings.min_notice_hours * MS_PER_HOUR;
  const holidays = holidaySet(today, lastDay, settings, overrides);

  const seen = new Set<number>();
  const slots: FreeSlot[] = [];

  for (let day = today; day <= lastDay; day = addDays(day, 1)) {
    if (holidays.has(day)) continue;
    const weekday = weekdayOf(day);

    for (const rule of rules) {
      if (rule.weekday !== weekday || rule.active === false) continue;
      const rangeStart = timeToMinutes(rule.start_time.slice(0, 5));
      const rangeEnd = timeToMinutes(rule.end_time.slice(0, 5));

      for (let at = rangeStart; at + duration <= rangeEnd; at += duration) {
        const time = minutesToTime(at);
        const startsAt = zonedToInstant(day, time);
        const stamp = startsAt.getTime();

        if (seen.has(stamp)) continue;
        seen.add(stamp);

        if (stamp < earliest) continue;
        if (taken.has(stamp)) continue;
        if (blocks.some(b => blockHitsSlot(b, day, time, duration))) continue;

        slots.push({ day, time, startsAt });
      }
    }
  }

  return slots.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

// ---------------------------------------------------------------- util
const normalizePhone = (raw: string): string => {
  let d = (raw ?? "").replace(/\D/g, "");
  if (d.length > 11 && d.startsWith("55")) d = d.slice(2);
  return d.slice(-11);
};

const firstName = (full: string): string => (full ?? "").trim().split(/\s+/)[0] ?? "";

const INACTIVE_STATUSES = new Set(["CLOSED_CONTRACT", "CANCELLED_EARLY"]);

const normalizeName = (s: string): string =>
  (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ").trim();

const firstTwoNames = (s: string): string =>
  normalizeName(s).split(" ").filter(Boolean).slice(0, 2).join(" ");

const isInactive = (client: any): boolean =>
  Object.values(client?.status_by_month ?? {})
    .some((s: any) => INACTIVE_STATUSES.has(s?.status));

/**
 * Descobre de quem é o agendamento feito pelo LINK GERAL.
 *
 * O link pessoal não precisa disto — o token já diz quem é. Mas quando o
 * Eduardo manda o link geral para um cliente que já existe (ele pede o
 * link no meio do mês, por exemplo), a data tem que cair na ficha certa
 * em vez de criar um estranho. É a mesma conciliação que o eAgenda fazia,
 * e ela só decide quando tem CERTEZA: telefone, e-mail ou nome que batem
 * com EXATAMENTE UM cliente ativo. Empate ou nenhum resultado deixa em
 * branco, e a aba Conciliação resolve depois.
 */
async function findClientId(
  supabase: any, phone: string, email: string | null, name: string,
): Promise<string | null> {
  const { data: clients } = await supabase
    .from("clients")
    .select("id, name, phone_digits, email, status_by_month");

  const ativos = (clients ?? []).filter((c: any) => !isInactive(c));

  const soUm = (lista: any[]): string | null =>
    lista.length === 1 ? lista[0].id : null;

  if (phone) {
    const porTelefone = ativos.filter(
      (c: any) => normalizePhone(c.phone_digits ?? "") === phone,
    );
    const achou = soUm(porTelefone);
    if (achou) return achou;
  }

  if (email) {
    const alvo = email.toLowerCase().trim();
    const porEmail = ativos.filter(
      (c: any) => (c.email ?? "").toLowerCase().trim() === alvo,
    );
    const achou = soUm(porEmail);
    if (achou) return achou;
  }

  const alvoNome = firstTwoNames(name);
  if (alvoNome) {
    const porNome = ativos.filter(
      (c: any) => firstTwoNames(c.name ?? "") === alvoNome,
    );
    const achou = soUm(porNome);
    if (achou) return achou;
  }

  return null;
}

// Valor colado num segredo ou digitado num cadastro quase sempre traz
// espaço ou quebra de linha invisível junto. A Meta REJEITA parâmetro de
// template que contenha quebra de linha, então tudo que vai para o
// WhatsApp passa por aqui antes.
const cleanText = (value: string | null | undefined): string =>
  (value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();

const cleanUrl = (value: string | null | undefined): string =>
  (value ?? "").replace(/\s+/g, "").replace(/\/+$/, "");

const newToken = () => crypto.randomUUID().replace(/-/g, "");

const WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

/** "quinta-feira, 13/08 às 15:00" — o texto que vai na confirmação. */
function meetingLabel(instant: Date): string {
  const c = civilParts(instant);
  const weekday = WEEKDAYS[weekdayOf(toDayKey(instant))];
  const suffix = weekday === "sábado" || weekday === "domingo" ? "" : "-feira";
  return `${weekday}${suffix}, ${pad(c.day)}/${pad(c.month)} às ${pad(c.hour)}:${pad(c.minute)}`;
}

/** O papo.ai exige DDI + DDD + número. */
const toWhatsApp = (digits: string | null): string | null => {
  const clean = (digits ?? "").replace(/\D/g, "");
  if (clean.length < 10) return null;
  return clean.startsWith("55") ? clean : `55${clean}`;
};

/**
 * Avisa o Eduardo no celular. Falhar aqui nunca derruba o que veio antes:
 * é notificação, não parte do agendamento.
 */
async function pushAviso(title: string, body: string, url = "/"): Promise<void> {
  try {
    await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/send-push`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`
      },
      body: JSON.stringify({ title, body, url })
    });
  } catch { /* sem push não é motivo para nada falhar */ }
}

/**
 * Confirmação por e-mail, logo depois de agendar.
 *
 * Era WhatsApp até 17/08/2026. Trocado porque a cadeia do WhatsApp tem
 * três donos (WABA de terceiro, papo.ai e Meta) e nenhum deles é a RNV —
 * em dez dias isso custou um número perdido e cinco dias de silêncio. O
 * domínio é nosso, e quem manda é a função send-email.
 *
 * Falhar aqui NÃO desfaz nada: o agendamento já está gravado, e ficar sem
 * o e-mail de confirmação é muito menos grave que perder a reunião.
 */
async function sendConfirmation(supabase: any, input: {
  appointmentId: string; name: string; phone: string | null;
  email: string | null; startsAt: Date; manageToken: string;
  meetUrl?: string | null;
}): Promise<{ ok: boolean; detail: string | null }> {
  const email = cleanText(input.email);

  // Sem endereço não há o que enviar — mas fica registrado, porque é
  // isso que faz o caso aparecer na tela em vez de sumir.
  if (!email || !email.includes("@")) {
    await supabase.from("scheduling_notifications").insert({
      kind: "confirmation",
      appointment_id: input.appointmentId,
      ok: false,
      detail: "cliente sem e-mail"
    });
    return { ok: false, detail: "cliente sem e-mail" };
  }

  const siteUrl = cleanUrl(Deno.env.get("SITE_URL"));

  let ok = false;
  let detail: string | null = null;
  try {
    const response = await fetch(
      `${Deno.env.get("SUPABASE_URL")}/functions/v1/send-email`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`
        },
        body: JSON.stringify({
          template: "confirmacao",
          to: email,
          data: {
            first_name: firstName(input.name),
            full_name: input.name,
            meeting_label: meetingLabel(input.startsAt),
            // O link do Meet é o que o cliente quer na hora. Sem ele,
            // o e-mail explica que chega pelo convite do Google Agenda.
            meet_url: input.meetUrl ?? null,
            manage_url: siteUrl ? `${siteUrl}/r/${input.manageToken}` : null
          }
        })
      }
    );
    const body = await response.json().catch(() => null);
    ok = response.ok && body?.ok === true;
    if (!ok) detail = body?.error ?? `HTTP ${response.status}`;
  } catch (e) {
    detail = String(e);
  }

  await supabase.from("scheduling_notifications").insert({
    kind: "confirmation",
    appointment_id: input.appointmentId,
    ok,
    detail
  });

  return { ok, detail };
}

// ------------------------------------------------------------- Google
// Se o Google falhar, o AGENDAMENTO NÃO FALHA: grava sem link, registra o
// erro e o cliente vê "o link chega no WhatsApp". Perder uma reunião
// porque o Google piscou seria muito pior que ficar sem link por um tempo.

async function googleAccessToken(supabase: any): Promise<string | null> {
  const { data } = await supabase
    .from("google_credentials").select("*").eq("id", 1).maybeSingle();
  if (!data?.refresh_token) return null;

  // Reaproveita o access_token enquanto ele valer (com 2 min de folga).
  if (data.access_token && data.expires_at && new Date(data.expires_at).getTime() - Date.now() > 120000) {
    return data.access_token;
  }

  const clientId = Deno.env.get("GOOGLE_CLIENT_ID");
  const clientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET");
  if (!clientId || !clientSecret) return null;

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: data.refresh_token,
      grant_type: "refresh_token"
    })
  });

  const tokens = await response.json();

  if (!response.ok || !tokens.access_token) {
    // Token revogado (troca de senha, "remover acesso" na conta Google).
    // Fica registrado para a aba Google avisar em vermelho.
    await supabase.from("google_credentials").update({
      last_error: tokens.error_description ?? tokens.error ?? "falha ao renovar o acesso"
    }).eq("id", 1);
    return null;
  }

  await supabase.from("google_credentials").update({
    access_token: tokens.access_token,
    expires_at: new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000).toISOString(),
    last_error: null
  }).eq("id", 1);

  return tokens.access_token;
}

/** Horários em que o Eduardo já tem compromisso na agenda pessoal dele. */
async function googleBusyRanges(
  supabase: any, fromIso: string, toIso: string
): Promise<Array<{ start: number; end: number }>> {
  try {
    const token = await googleAccessToken(supabase);
    if (!token) return [];

    const response = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        timeMin: fromIso, timeMax: toIso, timeZone: TIMEZONE,
        items: [{ id: "primary" }]
      })
    });
    if (!response.ok) return [];

    const body = await response.json();
    const busy = body?.calendars?.primary?.busy ?? [];
    return busy.map((slot: any) => ({
      start: new Date(slot.start).getTime(),
      end: new Date(slot.end).getTime()
    }));
  } catch {
    // Fail-open de propósito: se o Google não responde, é melhor oferecer
    // os horários (e no pior caso ter um conflito) do que mostrar uma
    // agenda vazia e perder agendamentos.
    return [];
  }
}

async function createMeetEvent(supabase: any, appointment: {
  startsAt: Date; endsAt: Date; name: string; email: string | null;
}): Promise<{ meetUrl?: string; eventId?: string; error?: string }> {
  try {
    const token = await googleAccessToken(supabase);
    if (!token) return { error: "google_nao_conectado" };

    const url = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events");
    url.searchParams.set("conferenceDataVersion", "1");
    // Faz o Google mandar o convite por e-mail para o cliente (de graça).
    url.searchParams.set("sendUpdates", "all");

    const response = await fetch(url.toString(), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        summary: `Consultoria financeira - ${appointment.name}`,
        start: { dateTime: appointment.startsAt.toISOString(), timeZone: TIMEZONE },
        end: { dateTime: appointment.endsAt.toISOString(), timeZone: TIMEZONE },
        attendees: appointment.email ? [{ email: appointment.email }] : [],
        conferenceData: {
          createRequest: {
            requestId: crypto.randomUUID(),
            conferenceSolutionKey: { type: "hangoutsMeet" }
          }
        },
        // Os mesmos lembretes que o eAgenda já configurava no evento.
        reminders: {
          useDefault: false,
          overrides: [
            { method: "email", minutes: 24 * 60 },
            { method: "popup", minutes: 30 }
          ]
        }
      })
    });

    const event = await response.json();
    if (!response.ok) {
      return { error: event?.error?.message ?? `HTTP ${response.status}` };
    }

    const meetUrl =
      event.hangoutLink ??
      event.conferenceData?.entryPoints?.find((e: any) => e.entryPointType === "video")?.uri;

    return { meetUrl, eventId: event.id };
  } catch (e) {
    return { error: String(e) };
  }
}

/** "(34) 99670-5992" — o mesmo jeito que a ficha mostra quando é digitada à mão. */
const formatPhoneBr = (raw: string): string => {
  const d = normalizePhone(raw);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d;
};

/**
 * Leva o agendamento para a ficha do cliente, numa escrita só:
 *  - a data do mês no statusByMonth, que é o que o resto do sistema lê
 *    (dentro do mês vale o maior dia: remarcação para a frente ganha);
 *  - telefone e e-mail, SE a ficha ainda não tiver.
 *
 * O segundo item é o que faltava. Ficha criada pela assinatura do contrato
 * nasce sem telefone — o D4Sign não informa — e quem completava era o
 * eAgenda. Com o eAgenda desligado ninguém completava, e a ficha ficava sem
 * número mesmo o cliente tendo digitado o telefone ao agendar.
 *
 * Nunca sobrescreve: ficha que já tem telefone continua com o dela.
 */
async function mirrorOnClient(
  supabase: any, clientId: string, day: string,
  contact: { phone: string | null; email: string | null },
): Promise<void> {
  const { data: clientRow } = await supabase
    .from("clients").select("status_by_month, phone_digits, email").eq("id", clientId).maybeSingle();
  if (!clientRow) return;

  const patch: Record<string, unknown> = {};

  const monthKey = day.slice(0, 7);
  const dayOfMonth = Number(day.slice(8));
  const statusByMonth = { ...(clientRow.status_by_month ?? {}) };
  const current = statusByMonth[monthKey] ?? { status: "PENDING" };
  if (!current.customDate || dayOfMonth >= current.customDate) {
    statusByMonth[monthKey] = { ...current, customDate: dayOfMonth };
    patch.status_by_month = statusByMonth;
  }

  if (normalizePhone(clientRow.phone_digits ?? "").length < 10 && contact.phone) {
    patch.phone_digits = formatPhoneBr(contact.phone);
  }
  if (!cleanText(clientRow.email) && contact.email) {
    patch.email = contact.email;
  }

  if (Object.keys(patch).length > 0) {
    await supabase.from("clients").update(patch).eq("id", clientId);
  }
}

/**
 * Evento no Google com link do Meet, e depois a confirmação por e-mail.
 * Nessa ordem de propósito: o e-mail já sai com o link da videochamada.
 * Nenhuma das duas desfaz o agendamento se falhar.
 */
async function attachMeetAndConfirm(supabase: any, input: {
  appointmentId: string; startsAt: Date; endsAt: Date; name: string;
  phone: string | null; email: string | null; manageToken: string;
}): Promise<{ meetUrl: string | null; confirmation: { ok: boolean; detail: string | null } }> {
  const meet = await createMeetEvent(supabase, {
    startsAt: input.startsAt, endsAt: input.endsAt, name: input.name, email: input.email
  });

  await supabase.from("appointments").update({
    meet_url: meet.meetUrl ?? null,
    google_event_id: meet.eventId ?? null,
    meet_attempts: 1,
    meet_error: meet.error ?? null
  }).eq("id", input.appointmentId);

  const confirmation = await sendConfirmation(supabase, {
    appointmentId: input.appointmentId,
    name: input.name,
    phone: input.phone,
    email: input.email,
    startsAt: input.startsAt,
    manageToken: input.manageToken,
    meetUrl: meet.meetUrl ?? null
  });

  return { meetUrl: meet.meetUrl ?? null, confirmation };
}

/** Última data de reunião do cliente, lida do statusByMonth. */
function lastMeetingDay(statusByMonth: Record<string, any>): string | null {
  let best: string | null = null;
  for (const [monthKey, value] of Object.entries(statusByMonth ?? {})) {
    if (!value?.customDate) continue;
    const day = `${monthKey}-${pad(Number(value.customDate))}`;
    if (!best || day > best) best = day;
  }
  return best;
}

// ================================================================ main
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);

  let payload: any;
  try { payload = await req.json(); } catch { return json({ ok: false, error: "invalid_json" }, 400); }

  const action: string = payload?.action ?? "";
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  const now = new Date();

  const loadConfig = async () => {
    const [settingsRes, rulesRes, blocksRes, overridesRes] = await Promise.all([
      supabase.from("scheduling_settings").select("*").eq("id", 1).maybeSingle(),
      supabase.from("availability_rules").select("*").eq("active", true),
      supabase.from("schedule_blocks").select("*"),
      supabase.from("holiday_overrides").select("*")
    ]);
    return {
      settings: settingsRes.data ?? {
        slot_duration_minutes: 60, min_notice_hours: 24, max_advance_days: 15,
        cancel_min_notice_hours: 5, block_national_holidays: true,
        block_state_holidays: true, state_code: "SP"
      },
      rules: rulesRes.data ?? [],
      blocks: blocksRes.data ?? [],
      overrides: overridesRes.data ?? []
    };
  };

  /**
   * Horários já ocupados — dos DOIS sistemas.
   *
   * Enquanto o eAgenda não é desligado, quem agenda lá também ocupa o
   * horário aqui. Ler a tabela dele na hora, em vez de depender da
   * importação manual de bloqueios, é o que impede duas reuniões no mesmo
   * horário durante a convivência. Depois que o eAgenda sair do ar essa
   * tabela simplesmente para de crescer, e a consulta não devolve nada.
   */
  const takenInstants = async (fromIso: string, toIso: string) => {
    const [proprios, eagenda] = await Promise.all([
      supabase
        .from("appointments")
        .select("starts_at")
        .eq("status", "CONFIRMED")
        .gte("starts_at", fromIso)
        .lte("starts_at", toIso),
      supabase
        .from("eagenda_bookings")
        .select("start_datetime")
        .in("conciliation_status", ["MATCHED", "PENDING"])
        .gte("start_datetime", fromIso)
        .lte("start_datetime", toIso),
    ]);

    const ocupados = new Set<number>();
    for (const r of proprios.data ?? []) ocupados.add(new Date(r.starts_at).getTime());
    for (const r of eagenda.data ?? []) ocupados.add(new Date(r.start_datetime).getTime());
    return ocupados;
  };

  // ------------------------------------------------------- availability
  if (action === "availability") {
    const token: string | null = payload?.token ?? null;
    const config = await loadConfig();

    let client: any = null;
    let link: any = null;

    if (token) {
      const { data: linkRow } = await supabase
        .from("booking_links").select("*").eq("token", token).eq("active", true).maybeSingle();
      if (!linkRow) return json({ ok: false, error: "invalid_token" }, 404);
      link = linkRow;

      const { data: clientRow } = await supabase
        .from("clients").select("id, name, status_by_month, closed_at")
        .eq("id", linkRow.client_id).maybeSingle();
      if (!clientRow) return json({ ok: false, error: "invalid_token" }, 404);
      client = clientRow;
    }

    // Link de encaixe: vale por um horário só, mesmo fora da grade.
    if (link?.fit_in_starts_at) {
      const startsAt = new Date(link.fit_in_starts_at);
      const stillFree = !(await takenInstants(link.fit_in_starts_at, link.fit_in_starts_at)).size;
      return json({
        ok: true,
        mode: "fit_in",
        firstName: firstName(client?.name ?? ""),
        durationMinutes: config.settings.slot_duration_minutes,
        suggestedDay: null,
        days: stillFree
          ? [{ day: toDayKey(startsAt), times: [toTimeKey(startsAt)] }]
          : []
      });
    }

    const today = toDayKey(now);
    const lastDay = addDays(today, config.settings.max_advance_days);
    const taken = await takenInstants(
      zonedToInstant(today, "00:00").toISOString(),
      zonedToInstant(addDays(lastDay, 1), "00:00").toISOString()
    );

    let slots = computeFreeSlots(now, config.settings, config.rules, config.blocks, taken, config.overrides);

    // Tira o que já está comprometido na agenda pessoal do Google.
    const busy = await googleBusyRanges(
      supabase,
      zonedToInstant(today, "00:00").toISOString(),
      zonedToInstant(addDays(lastDay, 1), "00:00").toISOString()
    );
    if (busy.length > 0) {
      const duration = config.settings.slot_duration_minutes * 60000;
      slots = slots.filter(slot => {
        const start = slot.startsAt.getTime();
        const end = start + duration;
        return !busy.some(range => start < range.end && end > range.start);
      });
    }

    const byDay = new Map<string, string[]>();
    for (const slot of slots) {
      if (!byDay.has(slot.day)) byDay.set(slot.day, []);
      byDay.get(slot.day)!.push(slot.time);
    }

    const last = client ? lastMeetingDay(client.status_by_month) : null;

    return json({
      ok: true,
      mode: token ? "personal" : "public",
      firstName: firstName(client?.name ?? ""),
      durationMinutes: config.settings.slot_duration_minutes,
      lastMeetingDay: last,
      suggestedDay: last ? addDays(last, 30) : null,
      days: [...byDay.entries()].map(([day, times]) => ({ day, times }))
    });
  }

  // -------------------------------------------------------------- create
  if (action === "create") {
    const { token, day, time } = payload ?? {};
    if (!day || !time) return json({ ok: false, error: "missing_slot" }, 400);
    if (!payload?.consent) return json({ ok: false, error: "missing_consent" }, 400);

    const config = await loadConfig();
    const duration = config.settings.slot_duration_minutes;
    const startsAt = zonedToInstant(day, time);
    const endsAt = new Date(startsAt.getTime() + duration * 60000);

    let clientId: string | null = null;
    let name = (payload?.name ?? "").trim();
    let email = (payload?.email ?? "").trim() || null;
    let phone = normalizePhone(payload?.phone ?? "");
    let source = "public_link";
    let link: any = null;

    if (token) {
      const { data: linkRow } = await supabase
        .from("booking_links").select("*").eq("token", token).eq("active", true).maybeSingle();
      if (!linkRow) return json({ ok: false, error: "invalid_token" }, 404);
      link = linkRow;

      const { data: clientRow } = await supabase
        .from("clients").select("id, name, phone_digits, email").eq("id", linkRow.client_id).maybeSingle();
      if (!clientRow) return json({ ok: false, error: "invalid_token" }, 404);

      clientId = clientRow.id;
      name = clientRow.name;
      email = clientRow.email ?? email;
      phone = clientRow.phone_digits ?? phone;
      source = linkRow.fit_in_starts_at ? "fit_in" : "personal_link";
    } else {
      if (!name || !phone) return json({ ok: false, error: "missing_contact" }, 400);

      // Cliente que já existe entra na ficha dele, não vira um estranho.
      clientId = await findClientId(supabase, phone, email, name);

      /**
       * Já tem reunião marcada? Depende de quem é.
       *
       * A trava existia para um robô não empilhar agendamentos com o mesmo
       * telefone. Só que ela pegava também o cliente de verdade querendo
       * remarcar — e como ele não tinha o link de gerenciamento à mão,
       * ficava sem saída: não conseguia marcar nem desmarcar.
       *
       * Agora: quem é cliente cadastrado REMARCA (a reunião anterior é
       * cancelada e a nova entra no lugar). Telefone desconhecido continua
       * barrado, que era o caso que a trava queria pegar.
       */
      const { data: already } = await supabase
        .from("appointments").select("id, google_event_id")
        .eq("attendee_phone", phone).eq("status", "CONFIRMED")
        .gte("starts_at", now.toISOString());

      if (already && already.length > 0) {
        if (!clientId) {
          return json({ ok: false, error: "already_booked" }, 409);
        }

        for (const anterior of already) {
          await supabase.from("appointments").update({
            status: "CANCELED",
            canceled_at: new Date().toISOString(),
            cancel_reason: "Remarcado pelo cliente"
          }).eq("id", anterior.id);

          if (anterior.google_event_id) {
            try {
              const gtoken = await googleAccessToken(supabase);
              if (gtoken) {
                await fetch(
                  `https://www.googleapis.com/calendar/v3/calendars/primary/events/${anterior.google_event_id}?sendUpdates=all`,
                  { method: "DELETE", headers: { authorization: `Bearer ${gtoken}` } }
                );
              }
            } catch { /* o Google falhar não impede a remarcação */ }
          }
        }
      }
    }

    // O horário ainda é oferecível? (protege contra payload adulterado)
    if (link?.fit_in_starts_at) {
      if (new Date(link.fit_in_starts_at).getTime() !== startsAt.getTime()) {
        return json({ ok: false, error: "slot_unavailable" }, 409);
      }
    } else {
      const taken = await takenInstants(startsAt.toISOString(), startsAt.toISOString());
      const free = computeFreeSlots(now, config.settings, config.rules, config.blocks, taken, config.overrides);
      if (!free.some(s => s.startsAt.getTime() === startsAt.getTime())) {
        return json({ ok: false, error: "slot_unavailable" }, 409);
      }
    }

    const manageToken = newToken();

    const { data: created, error } = await supabase
      .from("appointments")
      .insert({
        client_id: clientId,
        starts_at: startsAt.toISOString(),
        ends_at: endsAt.toISOString(),
        attendee_name: name || null,
        attendee_email: email,
        attendee_phone: phone || null,
        status: "CONFIRMED",
        manage_token: manageToken,
        source
      })
      .select("id")
      .single();

    if (error) {
      // O índice único do banco é a trava real da dupla marcação: se dois
      // clientes clicarem no mesmo segundo, um dos dois cai aqui.
      const duplicated = (error as any).code === "23505";
      return json({ ok: false, error: duplicated ? "slot_taken" : "insert_failed" }, duplicated ? 409 : 500);
    }

    // A data vai para a ficha, e o telefone/e-mail digitados completam o
    // que faltar nela. O nosso agendamento tem precedência sobre o eAgenda.
    if (clientId) {
      await mirrorOnClient(supabase, clientId, day, { phone: phone || null, email });
    }

    if (link) {
      await supabase.from("booking_links")
        .update({ last_used_at: new Date().toISOString() })
        .eq("token", link.token);
      // Link de encaixe é de uso único.
      if (link.fit_in_starts_at) {
        await supabase.from("booking_links").update({ active: false }).eq("token", link.token);
      }
    }

    const { meetUrl } = await attachMeetAndConfirm(supabase, {
      appointmentId: created.id,
      startsAt,
      endsAt,
      name: name || "Cliente",
      phone: phone || null,
      email,
      manageToken
    });

    /**
     * O aviso que o Eduardo pediu: saber na hora que alguém marcou.
     *
     * O título é só o nome da empresa porque o iPhone já escreve "de RNV
     * Consultoria" embaixo da notificação — pôr o assunto ali em cima
     * fazia a frase aparecer partida em dois lugares. O recado inteiro
     * fica no corpo, como uma mensagem que alguém mandaria.
     */
    /**
     * Quando NÃO se achou a ficha, o aviso precisa pedir ação.
     *
     * O sistema se recusa a adivinhar de quem é o agendamento quando o
     * telefone não bate com nenhum cadastro, ou quando dois clientes
     * ativos têm o mesmo primeiro e segundo nome. Essa recusa está certa
     * — chutar erraria a ficha um dia. O que estava errado era o
     * silêncio: a reunião era criada, o Meet saía, o cliente recebia a
     * confirmação, o push dizia "fulana marcou" e a planilha não recebia
     * data nenhuma. Tudo parecia ter dado certo, e o cliente continuava
     * sendo cobrado para agendar o que já tinha agendado.
     */
    await pushAviso(
      "RNV Consultoria",
      clientId
        ? `${name || "Um cliente"} acabou de marcar uma reunião para ${meetingLabel(startsAt)}.`
        : `${name || "Alguém"} marcou para ${meetingLabel(startsAt)}, mas não achei a ficha. Abra a Conciliação para ligar o agendamento ao cliente.`,
      "/"
    );

    return json({
      ok: true,
      appointmentId: created.id,
      manageToken,
      meetUrl
    });
  }

  // -------------------------------------------------------- admin_create
  if (action === "admin_create") {
    /**
     * Marcar pelo painel, em nome de um cliente cadastrado.
     *
     * Era o que o eAgenda fazia e o sistema novo não tinha: clicar num
     * horário, escolher o cliente e pronto — ele recebe a confirmação como
     * se tivesse marcado sozinho. Sem isso, a única saída era mandar o link
     * e esperar o cliente escolher.
     *
     * Diferenças para o agendamento do cliente, todas de propósito:
     *  - a sessão é conferida no Supabase (não basta dizer que é admin);
     *  - sem antecedência mínima nem limite de dias: quem administra a
     *    agenda pode encaixar alguém amanhã cedo;
     *  - não cancela reunião anterior do cliente — o painel avisa antes, e
     *    quem decide é quem está marcando;
     *  - não manda notificação para o celular: quem marcou já sabe.
     */
    const accessToken: string = payload?.accessToken ?? "";
    if (!accessToken) return json({ ok: false, error: "unauthorized" }, 401);
    const { data: userData } = await supabase.auth.getUser(accessToken);
    if (!userData?.user) return json({ ok: false, error: "unauthorized" }, 401);

    const requestedClientId: string = payload?.clientId ?? "";
    const day: string = payload?.day ?? "";
    const time: string = payload?.time ?? "";
    if (!requestedClientId || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(time)) {
      return json({ ok: false, error: "missing_slot" }, 400);
    }

    const { data: clientRow } = await supabase
      .from("clients").select("id, name, phone_digits, email").eq("id", requestedClientId).maybeSingle();
    if (!clientRow) return json({ ok: false, error: "not_found" }, 404);

    const config = await loadConfig();
    const startsAt = zonedToInstant(day, time);
    const endsAt = new Date(startsAt.getTime() + config.settings.slot_duration_minutes * 60000);
    if (startsAt.getTime() <= now.getTime()) return json({ ok: false, error: "slot_in_past" }, 409);

    // As duas agendas: horário tomado no eAgenda também não pode.
    const taken = await takenInstants(startsAt.toISOString(), startsAt.toISOString());
    if (taken.has(startsAt.getTime())) return json({ ok: false, error: "slot_taken" }, 409);

    const name = cleanText(clientRow.name) || "Cliente";
    const email = cleanText(clientRow.email) || null;
    const phone = normalizePhone(clientRow.phone_digits ?? "") || null;
    const manageToken = newToken();

    const { data: created, error } = await supabase
      .from("appointments")
      .insert({
        client_id: clientRow.id,
        starts_at: startsAt.toISOString(),
        ends_at: endsAt.toISOString(),
        attendee_name: name,
        attendee_email: email,
        attendee_phone: phone,
        status: "CONFIRMED",
        manage_token: manageToken,
        source: "manual"
      })
      .select("id")
      .single();

    if (error) {
      const duplicated = (error as any).code === "23505";
      return json({ ok: false, error: duplicated ? "slot_taken" : "insert_failed" }, duplicated ? 409 : 500);
    }

    await mirrorOnClient(supabase, clientRow.id, day, { phone, email });

    const { meetUrl, confirmation } = await attachMeetAndConfirm(supabase, {
      appointmentId: created.id, startsAt, endsAt, name, phone, email, manageToken
    });

    return json({
      ok: true,
      appointmentId: created.id,
      meetUrl,
      emailSent: confirmation.ok,
      emailTo: email,
      emailDetail: confirmation.detail
    });
  }

  // -------------------------------------------------------------- manage
  if (action === "manage" || action === "cancel") {
    /**
     * Duas portas para a mesma reunião:
     *
     *   manageToken  — o cliente, pelo link que recebeu no e-mail
     *   accessToken  — o Eduardo ou a assistente, pelo painel
     *
     * O painel precisava existir: sem ele, uma reunião marcada não podia
     * ser desfeita por ninguém. O cliente ficava travado ao tentar remarcar
     * ("você já tem reunião") e do lado de cá não havia botão nenhum — a
     * única saída era mexer no banco à mão.
     *
     * Quem entra pelo painel tem a sessão conferida no Supabase antes de
     * qualquer coisa. Não basta mandar `admin: true`.
     */
    const manageToken: string = payload?.manageToken ?? "";
    const appointmentId: string = payload?.appointmentId ?? "";
    const accessToken: string = payload?.accessToken ?? "";

    let isAdmin = false;
    if (!manageToken && appointmentId && accessToken) {
      const { data: userData } = await supabase.auth.getUser(accessToken);
      if (!userData?.user) return json({ ok: false, error: "unauthorized" }, 401);
      isAdmin = true;
    }

    if (!manageToken && !isAdmin) return json({ ok: false, error: "missing_token" }, 400);

    const { data: appointment } = isAdmin
      ? await supabase.from("appointments").select("*").eq("id", appointmentId).maybeSingle()
      : await supabase.from("appointments").select("*").eq("manage_token", manageToken).maybeSingle();
    if (!appointment) return json({ ok: false, error: "not_found" }, 404);

    const config = await loadConfig();
    const startsAt = new Date(appointment.starts_at);
    // O prazo mínimo existe para o cliente não desmarcar em cima da hora.
    // Para quem administra a agenda ele não faz sentido: às vezes é
    // justamente em cima da hora que se precisa desmarcar.
    const cancelable =
      appointment.status === "CONFIRMED" &&
      (isAdmin ||
        startsAt.getTime() - now.getTime() >= config.settings.cancel_min_notice_hours * MS_PER_HOUR);

    if (action === "manage") {
      return json({
        ok: true,
        appointment: {
          day: toDayKey(startsAt),
          time: toTimeKey(startsAt),
          status: appointment.status,
          meetUrl: appointment.meet_url,
          name: appointment.attendee_name
        },
        cancelable,
        cancelMinNoticeHours: config.settings.cancel_min_notice_hours
      });
    }

    if (!cancelable) return json({ ok: false, error: "too_late" }, 409);

    await supabase.from("appointments").update({
      status: "CANCELED",
      canceled_at: new Date().toISOString(),
      cancel_reason: isAdmin ? "Cancelado pela RNV" : "Cancelado pelo cliente"
    }).eq("id", appointment.id);

    // Tira o evento da agenda do Google (e avisa o cliente pelo convite).
    if (appointment.google_event_id) {
      try {
        const token = await googleAccessToken(supabase);
        if (token) {
          await fetch(
            `https://www.googleapis.com/calendar/v3/calendars/primary/events/${appointment.google_event_id}?sendUpdates=all`,
            { method: "DELETE", headers: { authorization: `Bearer ${token}` } }
          );
        }
      } catch { /* o cancelamento no sistema vale mesmo se o Google falhar */ }
    }

    // Limpa a data do mês, sem tocar em reunião já realizada.
    if (appointment.client_id) {
      const day = toDayKey(startsAt);
      const monthKey = day.slice(0, 7);
      const dayOfMonth = Number(day.slice(8));
      const { data: clientRow } = await supabase
        .from("clients").select("status_by_month").eq("id", appointment.client_id).maybeSingle();

      const statusByMonth = { ...(clientRow?.status_by_month ?? {}) };
      const entry = statusByMonth[monthKey];
      const protectedStatus = ["DONE", "CLOSED_CONTRACT", "CANCELLED_EARLY"];

      if (entry?.customDate === dayOfMonth && !protectedStatus.includes(entry.status)) {
        const { customDate, ...rest } = entry;
        statusByMonth[monthKey] = rest;
        await supabase.from("clients").update({ status_by_month: statusByMonth }).eq("id", appointment.client_id);
      }
    }

    return json({ ok: true });
  }

  return json({ ok: false, error: "unknown_action" }, 400);
});
