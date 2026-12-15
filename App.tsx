import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Plus, ChevronRight, TrendingUp, Search, Users,
  CheckCircle2, XCircle, Trash2, Pencil,
  X, LogOut, ClipboardCheck, Clock, ChevronLeft,
  AlertCircle, UserPlus, Trophy,
  CheckSquare, Download, UserCog, Bell, FileSignature,
  CalendarClock, Link2, RefreshCw, DownloadCloud
} from 'lucide-react';
import { Client, MeetingStatus, User, UserRole, BillingConfig, ClientBilling, BillingPeriod, EagendaBooking, ReminderLogEntry, ReminderCheck, ReminderType } from './types';
import { PushSetup } from './PushSetup';
import { MobileTabBar, TabId } from './MobileTabBar';
import { ClientCardMobile } from './ClientCardMobile';
import {
  STATUS_OPTIONS, GROUP_COLORS, getNextMonths, getMonthLabel, MEETING_LABEL_TEXTS
} from './constants';
import { baixarContratoPdf } from './contratoPdf';
import { ClientForm } from './ClientForm';
import { RemindersPanel } from './RemindersPanel';
import { Auth } from './Auth';
import { SchedulingTab } from './scheduling/SchedulingTab';
import { supabase } from './supabaseClient';

const SESSION_KEY = 'rnv_current_session';

type TabType = 'overview' | 'checklist' | 'reports' | 'users' | 'tasks' | 'billing' | 'history' | 'conciliation' | 'duplicates' | 'scheduling';
type ChecklistSubFilter = 'all' | 'pending' | 'not_done' | 'rescheduled';
type StatusFilter = 'all' | 'active' | 'finalized' | 'needs_attention' | 'unsigned';

type DbClientRow = {
  id: string;
  name: string;
  phone_digits: string;
  start_month_year: string;
  start_date: number;
  sequence_in_month: number;
  group_color: string;
  status_by_month: Record<string, { status: MeetingStatus; customDate?: number; notified?: boolean }>;
  extra_meetings: number;
  closed_at?: string;
  contract_signed?: boolean;
};

const dbToClient = (row: DbClientRow): Client => ({
  id: row.id,
  name: row.name,
  phoneDigits: row.phone_digits,
  startMonthYear: row.start_month_year,
  startDate: row.start_date,
  sequenceInMonth: row.sequence_in_month,
  groupColor: row.group_color,
  statusByMonth: row.status_by_month || {},
  extraMeetings: row.extra_meetings ?? 0,
  closedAt: row.closed_at ?? undefined,
  contractSigned: row.contract_signed ?? false,
  email: (row as any).email ?? undefined,
  cpf: (row as any).cpf ?? undefined,
  contractSignedAt: (row as any).contract_signed_at ?? undefined,
  contractIssue: (row as any).contract_issue ?? undefined,
  contractPdfUrl: (row as any).contract_pdf_url ?? undefined,
  contractGrossValue: (row as any).contract_gross_value ?? undefined,
  contractMachineRate: (row as any).contract_machine_rate ?? undefined,
  contractValue: (row as any).contract_value ?? undefined,
  billingMonthOverride: (row as any).billing_month_override ?? undefined,
  paymentDay: (row as any).payment_day ?? undefined
});

/**
 * Só as colunas que a edição realmente mexeu.
 *
 * Existe pelo mesmo motivo do merge_meeting_data: mandar a ficha inteira
 * a cada alteração fazia o navegador reescrever campos que ele não
 * mudou, com valores que podiam estar velhos. Marcar um contrato como
 * assinado não tem por que tocar no telefone, nos meses nem nos valores
 * do contrato — e era assim que uma alteração de 15h desfazia o que o
 * D4Sign tinha escrito às 10h.
 *
 * Chave ausente em `data` = coluna não vai no update.
 */
const clientPatchToDb = (data: Partial<Client>): Record<string, unknown> => {
  const patch: Record<string, unknown> = {};
  if ('name' in data) patch.name = data.name;
  if ('phoneDigits' in data) patch.phone_digits = data.phoneDigits;
  if ('startMonthYear' in data) patch.start_month_year = data.startMonthYear;
  if ('startDate' in data) patch.start_date = data.startDate;
  if ('sequenceInMonth' in data) patch.sequence_in_month = data.sequenceInMonth;
  if ('groupColor' in data) patch.group_color = data.groupColor;
  if ('statusByMonth' in data) patch.status_by_month = data.statusByMonth ?? {};
  if ('extraMeetings' in data) patch.extra_meetings = data.extraMeetings ?? 0;
  if ('closedAt' in data) patch.closed_at = data.closedAt ?? null;
  if ('contractSigned' in data) patch.contract_signed = data.contractSigned ?? false;
  if ('contractGrossValue' in data) patch.contract_gross_value = data.contractGrossValue ?? null;
  if ('contractMachineRate' in data) patch.contract_machine_rate = data.contractMachineRate ?? null;
  if ('contractValue' in data) patch.contract_value = data.contractValue ?? null;
  if ('billingMonthOverride' in data) patch.billing_month_override = data.billingMonthOverride ?? null;
  if ('paymentDay' in data) patch.payment_day = data.paymentDay ?? null;
  if ('email' in data) patch.email = data.email ?? null;
  if ('cpf' in data) patch.cpf = data.cpf ?? null;
  return patch;
};

const clientToDb = (client: Client) => ({
  id: client.id,
  name: client.name,
  phone_digits: client.phoneDigits,
  start_month_year: client.startMonthYear,
  start_date: client.startDate,
  sequence_in_month: client.sequenceInMonth,
  group_color: client.groupColor,
  status_by_month: client.statusByMonth || {},
  extra_meetings: client.extraMeetings ?? 0,
  closed_at: client.closedAt ?? null,
  contract_signed: client.contractSigned ?? false,
  contract_gross_value: client.contractGrossValue ?? null,
  contract_machine_rate: client.contractMachineRate ?? null,
  contract_value: client.contractValue ?? null,
  payment_day: client.paymentDay ?? null
});

/**
 * Identidade de um grupo de duplicados: os ids ordenados e unidos.
 *
 * Ordenados porque a ordem em que os clientes aparecem na tela pode
 * mudar entre uma sessão e outra, e o mesmo grupo precisa gerar sempre a
 * mesma chave — senão "já conferi isso" não cola em nada.
 */
const chaveDoGrupo = (grupo: Array<{ id: string }>): string =>
  grupo.map(c => c.id).sort().join('|');

const dbToBooking = (row: any): EagendaBooking => ({
  appointmentKey: row.appointment_key,
  personKey: row.person_key ?? null,
  attendeeName: row.attendee_name ?? null,
  attendeeEmail: row.attendee_email ?? null,
  // A tabela do eAgenda NÃO tem coluna de telefone: ele chega no webhook
  // e fica guardado só dentro do payload cru. Ler row.attendee_phone
  // devolvia vazio sempre — a coluna nunca existiu.
  attendeePhone: row.raw?.data?.attendees?.[0]?.phone ?? null,
  startDateTime: row.start_datetime,
  monthKey: row.month_key,
  dayOfMonth: row.day_of_month,
  eventStatus: row.event_status ?? null,
  conciliationStatus: row.conciliation_status,
  matchedClientId: row.matched_client_id ?? null,
  createdAt: row.created_at,
});

// Normaliza nome para comparação: minúsculo, sem acento, sem espaços extras.
const normalizeName = (s: string) =>
  (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

// Pontua a semelhança entre o nome do eAgenda e o nome do cliente.
const nameScore = (eagendaName: string, clientName: string): number => {
  const a = normalizeName(eagendaName);
  const b = normalizeName(clientName);
  if (!a || !b) return 0;
  if (a === b) return 100;
  if (b.startsWith(a) || a.startsWith(b)) return 80;
  if (b.includes(a) || a.includes(b)) return 60;
  const at = new Set(a.split(' '));
  const bt = b.split(' ');
  const overlap = bt.filter(t => at.has(t)).length;
  return overlap * 15;
};

/**
 * Marca, dentro da lista de "Conciliar", o que é agendamento do NOSSO
 * sistema. A lista nasceu para o eAgenda e usa o formato dele; o prefixo
 * deixa as duas fontes conviverem na mesma lista e no mesmo botão.
 */
const OWN_KEY_PREFIX = 'sistema:';

/** "(34) 99670-5992" — o mesmo jeito que a ficha mostra quando é digitada à mão. */
const formatPhoneBr = (raw: string): string => {
  let d = (raw ?? '').replace(/\D/g, '');
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
  d = d.slice(-11);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d;
};

/** "2026-09-15" no fuso de São Paulo, qualquer que seja o do navegador. */
const dayInSaoPaulo = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

const toMonthKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

const addMonths = (base: Date, delta: number) =>
  new Date(base.getFullYear(), base.getMonth() + delta, 1);

interface AppProps {
  /** Dia (AAAA-MM-DD) para abrir direto na Lista do Dia — vem do link do resumo das 21h. */
  initialDay?: string;
}

const App: React.FC<AppProps> = ({ initialDay }) => {
  const [activeTab, setActiveTab] = useState<TabType>(initialDay ? 'scheduling' : 'overview');
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [loadingClients, setLoadingClients] = useState(false);
  const [users, setUsers] = useState<User[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterMonth, setFilterMonth] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [monthDropdownOpen, setMonthDropdownOpen] = useState(false);
  const [checklistMonth, setChecklistMonth] = useState<string>(() => toMonthKey(new Date()));
  const [checklistSubFilter, setChecklistSubFilter] = useState<ChecklistSubFilter>('all');
  const [reportYear, setReportYear] = useState<number>(new Date().getFullYear());
  const [billingConfig, setBillingConfig] = useState<BillingConfig>({ contractValue: 1599, machineRate: 10 });
const [loadingBillingConfig, setLoadingBillingConfig] = useState(false);
const [editingBillingValue, setEditingBillingValue] = useState<{ clientId: string; value: string } | null>(null);
const [billingPaymentStatus, setBillingPaymentStatus] = useState<Record<string, 'PENDING' | 'PAID' | 'DEFAULTED'>>({});
  const [billingPeriods, setBillingPeriods] = useState<BillingPeriod[]>([]);
  const [newPeriodForm, setNewPeriodForm] = useState({ fromMonth: '', toMonth: '', grossValue: '', machineRate: '' });
  const [savingPeriod, setSavingPeriod] = useState(false);
  const [draggingClientId, setDraggingClientId] = useState<string | null>(null);
  const [dragOverMonth, setDragOverMonth] = useState<string | null>(null);
  /**
   * Qual mês o faturamento mostra no celular.
   *
   * No computador os meses ficam lado a lado numa faixa que rola. Em
   * 390px isso vira uma tela que "dança": nenhuma coluna cabe inteira e
   * arrastar perde a referência de qual mês está sendo lido. No celular
   * passa a ser um mês por vez, com setas.
   *
   * `null` = o usuário ainda não navegou, então vale o mês corrente.
   * Tentei fazer isso com um efeito que posicionava depois da primeira
   * renderização e não funcionava: dependia de o faturamento já estar
   * calculado naquele instante, e nem sempre estava. Derivar na hora de
   * exibir não tem esse problema — e continua respeitando a navegação,
   * porque a partir do primeiro clique o estado deixa de ser null.
   */
  const [billingMonthIndex, setBillingMonthIndex] = useState<number | null>(null);
  /**
   * Quantas gravações de ficha estão subindo neste instante.
   *
   * Serve para a atualização automática não recarregar a lista por cima
   * de uma alteração que ainda não terminou de gravar — o usuário veria
   * o próprio clique "voltar atrás" por um segundo.
   */
  const escritasEmVoo = useRef(0);
  /**
   * Primeira coluna visível do Faturamento no computador.
   *
   * null = "onde o sistema achar que é hoje", que é o mês corrente. É
   * null de propósito em vez de um número fixo: assim, quando virar o
   * ano, a tela abre em janeiro sozinha, sem ninguém lembrar de mexer.
   * Só vira número quando o Eduardo anda com as setas.
   */
  const [billingWindowStart, setBillingWindowStart] = useState<number | null>(null);
  const [historySearch, setHistorySearch] = useState('');
  const [boardBookings, setBoardBookings] = useState<EagendaBooking[]>([]);
  const [loadingBoard, setLoadingBoard] = useState(false);
  const [conciliationSelections, setConciliationSelections] = useState<Record<string, string>>({});
  const [processingBooking, setProcessingBooking] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importWindow, setImportWindow] = useState<number>(45);
  const [editingBooking, setEditingBooking] = useState<string | null>(null);
  const [manualClientId, setManualClientId] = useState<string | null>(null);
  const [conciliationFilter, setConciliationFilter] = useState<'all' | 'pending' | 'done' | 'noclient'>('all');
  const [conciliationSearch, setConciliationSearch] = useState('');

  // Tarefas do Dia: o que o sistema REALMENTE disparou (reminder_log) e o
  // que a assistente já conferiu contra o papo.ai (reminder_checks).
  // A tela até então mostrava só quem DEVERIA receber; durante a migração
  // é preciso ver também o que aconteceu de fato.
  const [reminderLog, setReminderLog] = useState<ReminderLogEntry[]>([]);
  const [reminderChecks, setReminderChecks] = useState<Record<string, ReminderCheck>>({});
  const [savingCheck, setSavingCheck] = useState<string | null>(null);
  const [copiedPhone, setCopiedPhone] = useState<string | null>(null);

  const [visibleMonths, setVisibleMonths] = useState<string[]>(() => {
    const months: string[] = [];
    let current = new Date(2025, 5, 1); // Junho 2025
    const end = addMonths(new Date(), 12);
    while (current <= end) {
      months.push(toMonthKey(current));
      current = addMonths(current, 1);
    }
    return months;
  });

  const monthsScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (activeTab !== 'overview' || loadingClients) return;
    const scrollToCurrent = () => {
      const container = monthsScrollRef.current;
      if (!container) return;
      const nowKey = toMonthKey(new Date());
      const idx = visibleMonths.indexOf(nowKey);
      if (idx === -1) return;
      const monthColWidth = 240;
      const targetLeft = idx * monthColWidth - (container.clientWidth / 2 - monthColWidth / 2);
      container.scrollLeft = Math.max(0, targetLeft);
    };
    const timer = setTimeout(scrollToCurrent, 400);
    return () => clearTimeout(timer);
  }, [activeTab, visibleMonths, loadingClients]);

  useEffect(() => {
    const session = localStorage.getItem(SESSION_KEY);
    if (session) setCurrentUser(JSON.parse(session));
  }, []);

  useEffect(() => {
    const loadClients = async () => {
      if (!currentUser) return;
      setLoadingClients(true);
      const { data, error } = await supabase
        .from('clients')
        .select('*')
        .order('start_month_year', { ascending: true })
        .order('sequence_in_month', { ascending: true });
      if (!error && data) setClients(data.map(dbToClient));
      setLoadingClients(false);
    };
    loadClients();
  }, [currentUser]);

  // Painel de conciliação: carrega os agendamentos JÁ conciliados (MATCHED).
  // O painel cruza esses contra os clientes ativos do sistema.
  const loadBoard = async () => {
    if (!currentUser) return;
    setLoadingBoard(true);
    const { data, error } = await supabase
      .from('eagenda_bookings')
      .select('*')
      .in('conciliation_status', ['MATCHED', 'PENDING'])
      .order('start_datetime', { ascending: true });
    if (!error && data) setBoardBookings(data.map(dbToBooking));
    setLoadingBoard(false);
  };

  /**
   * Agendamentos do NOSSO sistema, para a Conciliação enxergar os dois
   * mundos.
   *
   * A tela nasceu quando tudo vinha do eAgenda e por isso só olhava para
   * lá. Depois da migração, cliente que agenda pelo link novo ficava
   * invisível ali: aparecia como "sem agendamento" mesmo tendo reunião
   * marcada, e nenhum "Atualizar" resolvia — estava procurando no lugar
   * errado.
   */
  const [ownAppointments, setOwnAppointments] = useState<Array<{
    id: string; clientId: string | null; attendeeName: string | null; startsAt: string;
    attendeeEmail: string | null; attendeePhone: string | null;
  }>>([]);

  const loadOwnAppointments = async () => {
    if (!currentUser) return;
    /**
     * Sem filtrar por data.
     *
     * Carregava só os futuros e a Michele e a Ana Carolina sumiam da
     * Conciliação: as reuniões delas já tinham acontecido. É a mesma
     * confusão de antes — nesta tela o que importa é o VÍNCULO, e reunião
     * do mês passado vincula tanto quanto a de amanhã.
     *
     * O limite existe só para não arrastar anos de histórico à toa: a tela
     * mostra o agendamento mais recente de cada cliente, então o que veio
     * antes disso não muda nada do que ela exibe.
     */
    const { data, error } = await supabase
      .from('appointments')
      .select('id, client_id, attendee_name, attendee_email, attendee_phone, starts_at')
      .eq('status', 'CONFIRMED')
      .order('starts_at', { ascending: false })
      .limit(500);
    if (!error && data) {
      setOwnAppointments(data.map((r: any) => ({
        id: r.id,
        clientId: r.client_id ?? null,
        attendeeName: r.attendee_name ?? null,
        attendeeEmail: r.attendee_email ?? null,
        attendeePhone: r.attendee_phone ?? null,
        startsAt: r.starts_at
      })));
    }
  };

  useEffect(() => { loadBoard(); loadOwnAppointments(); }, [currentUser]);

  /**
   * Tarefas do Dia: o disparo real e a conferência.
   *
   * Sem isto a tela mostra apenas a intenção ("este cliente deveria ser
   * avisado"). A assistente precisa do fato ("o sistema avisou às 10:00"),
   * porque é esse fato que ela vai procurar no papo.ai.
   */
  const loadReminderState = async () => {
    if (!currentUser) return;

    const [logRes, checkRes] = await Promise.all([
      supabase.from('reminder_log').select('client_id, month_key, reminder_type, status, created_at, sent_email, sent_whatsapp'),
      supabase.from('reminder_checks').select('client_id, month_key, reminder_type, checked_at, note')
    ]);

    if (!logRes.error && logRes.data) {
      setReminderLog(logRes.data.map((r: any) => ({
        clientId: r.client_id,
        monthKey: r.month_key,
        reminderType: r.reminder_type as ReminderType,
        status: r.status,
        createdAt: r.created_at,
        sentEmail: r.sent_email === true,
        sentWhatsapp: r.sent_whatsapp === true
      })));
    }

    if (!checkRes.error && checkRes.data) {
      const map: Record<string, ReminderCheck> = {};
      checkRes.data.forEach((r: any) => {
        map[`${r.client_id}|${r.month_key}|${r.reminder_type}`] = {
          clientId: r.client_id,
          monthKey: r.month_key,
          reminderType: r.reminder_type as ReminderType,
          checkedAt: r.checked_at,
          note: r.note ?? null
        };
      });
      setReminderChecks(map);
    }
  };

  useEffect(() => { loadReminderState(); }, [currentUser]);

  /**
   * Grupos de duplicados que já foram conferidos e NÃO são duplicados.
   *
   * A tela só sabia apagar, e boa parte do que ela acusa é legítimo: a
   * mesma cliente que fez dois contratos seguidos, três pessoas com o
   * mesmo primeiro nome. Sem um "conferi, está certo", a lista nunca
   * esvaziava e o único botão à mão era o que apaga cliente de verdade.
   */
  const [duplicateDismissals, setDuplicateDismissals] = useState<Set<string>>(new Set());

  const loadDuplicateDismissals = async () => {
    if (!currentUser) return;
    const { data, error } = await supabase.from('duplicate_dismissals').select('chave');
    if (error) {
      // Leitura que falha não pode virar "nada foi conferido": isso
      // ressuscitaria todos os grupos já resolvidos de uma vez. Mantém o
      // que já está em memória e registra.
      console.error('Erro ao ler duplicate_dismissals:', error);
      return;
    }
    setDuplicateDismissals(new Set((data ?? []).map((r: any) => r.chave)));
  };

  useEffect(() => { loadDuplicateDismissals(); }, [currentUser]);

  // Enquanto a assistente está conferindo, a tela se atualiza sozinha —
  // o disparo das 10h aparece sem ela precisar recarregar a página.
  useEffect(() => {
    if (activeTab !== 'tasks' || !currentUser) return;
    const id = setInterval(loadReminderState, 60000);
    return () => clearInterval(id);
  }, [activeTab, currentUser]);

  /** Liga/desliga o "conferi este no papo.ai". */
  const toggleReminderCheck = async (
    clientId: string,
    monthKey: string,
    reminderType: ReminderType
  ) => {
    const key = `${clientId}|${monthKey}|${reminderType}`;
    const existing = reminderChecks[key];
    setSavingCheck(key);

    if (existing) {
      const { error } = await supabase.from('reminder_checks').delete()
        .eq('client_id', clientId).eq('month_key', monthKey).eq('reminder_type', reminderType);
      if (!error) {
        setReminderChecks(prev => {
          const { [key]: _removed, ...rest } = prev;
          return rest;
        });
      }
    } else {
      const checkedAt = new Date().toISOString();
      const { error } = await supabase.from('reminder_checks').upsert(
        { client_id: clientId, month_key: monthKey, reminder_type: reminderType, checked_at: checkedAt },
        { onConflict: 'client_id,month_key,reminder_type' }
      );
      if (!error) {
        setReminderChecks(prev => ({
          ...prev,
          [key]: { clientId, monthKey, reminderType, checkedAt, note: null }
        }));
      }
    }

    setSavingCheck(null);
  };

  const copyPhone = async (phone: string) => {
    try {
      await navigator.clipboard.writeText(phone);
      setCopiedPhone(phone);
      setTimeout(() => setCopiedPhone(current => (current === phone ? null : current)), 1500);
    } catch { /* navegador sem permissão de área de transferência */ }
  };

  useEffect(() => {
    if (activeTab !== 'conciliation' || !currentUser) return;
    const id = setInterval(() => { loadBoard(); loadOwnAppointments(); }, 30000);
    return () => clearInterval(id);
  }, [activeTab, currentUser]);

  useEffect(() => {
    const loadBillingConfig = async () => {
      if (!currentUser || currentUser.role !== UserRole.ADMIN) return;
      
      setLoadingBillingConfig(true);
      const { data, error } = await supabase
        .from('billing_config')
        .select('*')
        .single();
      
      if (!error && data) {
        setBillingConfig({
          contractValue: data.contract_value,
          machineRate: data.machine_rate
        });
      } else {
        // Se não existir, cria com valores padrão
        const defaultConfig = { contractValue: 1599, machineRate: 10 };
        await supabase.from('billing_config').insert({
          contract_value: defaultConfig.contractValue,
          machine_rate: defaultConfig.machineRate
        });
        setBillingConfig(defaultConfig);
      }
      
      setLoadingBillingConfig(false);
    };
    
    loadBillingConfig();
  }, [currentUser]);

  useEffect(() => {
    const loadBillingPeriods = async () => {
      if (!currentUser) return;
      const { data } = await supabase
        .from('billing_periods')
        .select('*')
        .order('from_month', { ascending: true });
      if (data) setBillingPeriods(data.map(row => ({
        id: row.id,
        fromMonth: row.from_month,
        toMonth: row.to_month ?? null,
        grossValue: row.gross_value,
        machineRate: row.machine_rate,
        netValue: row.net_value
      })));
    };
    loadBillingPeriods();
  }, [currentUser]);

  useEffect(() => {
    const loadBillingPayments = async () => {
      if (!currentUser) return;
      const { data } = await supabase.from('billing_payments').select('*');
      if (data) {
        const map: Record<string, 'PENDING' | 'PAID' | 'DEFAULTED'> = {};
        data.forEach((r: { client_id: string; month_key: string; status: string }) => {
          map[`${r.client_id}-${r.month_key}`] = r.status as 'PAID' | 'DEFAULTED' | 'PENDING';
        });
        setBillingPaymentStatus(map);
      }
    };
    loadBillingPayments();
  }, [currentUser]);

  useEffect(() => {
    const loadUsers = async () => {
      if (!currentUser || currentUser.role !== UserRole.ADMIN) return;
      setLoadingUsers(true);
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .order('name', { ascending: true });
      if (!error && data) setUsers(data as User[]);
      setLoadingUsers(false);
    };
    loadUsers();
  }, [currentUser]);

  const handleLogin = (user: User) => {
    const sessionUser = { ...user };
    delete (sessionUser as any).password;
    setCurrentUser(sessionUser);
    localStorage.setItem(SESSION_KEY, JSON.stringify(sessionUser));
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    setCurrentUser(null);
    localStorage.removeItem(SESSION_KEY);
    setClients([]);
    setActiveTab('overview');
  };

  const exportClientsToCSV = () => {
    if (clients.length === 0) { alert('Nenhum cliente para exportar.'); return; }
    const headers = ['ID', 'Nome', 'Telefone', 'Mês de Início', 'Dia de Início', 'Sequência no Mês', 'Cor do Grupo', 'Reuniões Extra', 'Status por Mês (JSON)'];
    const rows = clients.map(c => [c.id, `"${c.name}"`, c.phoneDigits, c.startMonthYear, c.startDate, c.sequenceInMonth, c.groupColor, c.extraMeetings ?? 0, JSON.stringify(c.statusByMonth)]);
    const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `rnv_clientes_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const isClientInactive = (client: Client) =>
    Object.values(client.statusByMonth).some(
      s => s.status === MeetingStatus.CLOSED_CONTRACT || s.status === MeetingStatus.CANCELLED_EARLY
    );

  /**
   * A mesma data, N meses depois — respeitando mês curto.
   *
   * Quem começou dia 31 de março não tem "31 de junho": a cobrança cai no
   * dia 30. Somar mês no JavaScript sem isso empurraria para 1º de julho.
   */
  const mesmaDataMesesDepois = (ano: number, mesZeroBase: number, dia: number, meses: number): Date => {
    const alvo = new Date(ano, mesZeroBase + meses, 1);
    const ultimoDiaDoMes = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate();
    return new Date(alvo.getFullYear(), alvo.getMonth(), Math.min(dia, ultimoDiaDoMes));
  };

  /**
   * São 4 datas de fechamento, contadas do dia em que o cliente começou:
   * a 1ª no próprio dia de início e as outras três de mês em mês. O
   * laranja acende quando chega a 4ª.
   *
   * Começou 9 de abril? 9/4 é a 1ª, 9/5 a 2ª, 9/6 a 3ª e 9/7 a 4ª — a
   * partir de 9 de julho ele entra no ciclo de cobrança.
   */
  const COBRANCAS_ATE_O_LARANJA = 4;

  const isOrangeClient = (client: Client) => {
    if (isClientInactive(client)) return false;

    /**
     * O laranja é CALENDÁRIO, não reunião feita.
     *
     * Antes ele acendia quando o cliente tinha 4 das 5 reuniões marcadas
     * como feitas. Isso deixava de fora justamente quem precisa ser
     * cobrado: cliente que parou de aparecer nunca chegava às 4 reuniões,
     * então nunca ficava laranja — e a Keyla, a Patrícia, a Jucira, a
     * Talita e o Rafael passaram do prazo sem sinal nenhum na tela.
     *
     * A cobrança não espera a reunião acontecer. A data chegou, cobra.
     */
    const [ano, mes] = client.startMonthYear.split('-').map(Number);
    if (!ano || !mes) return false;

    const quartaCobranca = mesmaDataMesesDepois(
      ano,
      mes - 1,
      client.startDate || 1,
      COBRANCAS_ATE_O_LARANJA - 1
    );

    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    return hoje >= quartaCobranca;
  };

  /**
   * Baixar o contrato assinado do cliente.
   *
   * A função contract-pdf devolve um link do nosso Storage, gerado na
   * hora. Quando o contrato ainda não está guardado (todos os antigos),
   * ela busca no D4Sign naquele instante e guarda — por isso o primeiro
   * clique de cada cliente demora alguns segundos e os seguintes são
   * imediatos. O id em `contratoBaixando` é o que troca o rótulo do
   * botão daquele cliente, e só dele.
   */
  const [contratoBaixando, setContratoBaixando] = useState<string | null>(null);

  const handleDownloadContract = async (client: Client) => {
    if (contratoBaixando) return;
    setContratoBaixando(client.id);
    try {
      const resultado = await baixarContratoPdf(client);
      if (!resultado.ok) {
        alert(`Não consegui baixar o contrato de ${client.name}.\n\n${resultado.error ?? 'erro inesperado'}`);
      }
    } finally {
      // No finally para o botão nunca ficar preso em "Baixando..." se
      // algo estourar no caminho.
      setContratoBaixando(null);
    }
  };

const addClient = async (data: Omit<Client, 'id' | 'statusByMonth' | 'groupColor' | 'sequenceInMonth'>) => {
  const colorIndex = clients.length % GROUP_COLORS.length;
  const groupColor = GROUP_COLORS[colorIndex];
  
  // Fixa os valores da época do contrato — usa período de faturamento se existir para o mês de início
  const matchingPeriod = billingPeriods
    .filter(p => p.fromMonth <= data.startMonthYear)
    .filter(p => !p.toMonth || p.toMonth >= data.startMonthYear)
    .sort((a, b) => b.fromMonth.localeCompare(a.fromMonth))[0];
  const grossValue = matchingPeriod ? matchingPeriod.grossValue : billingConfig.contractValue;
  const rate = matchingPeriod ? matchingPeriod.machineRate : billingConfig.machineRate;
  const netValue = parseFloat((grossValue - (grossValue * rate / 100)).toFixed(2));

  const newClient: Client = {
    ...data,
    id: crypto.randomUUID(),
    statusByMonth: {},
    groupColor,
    sequenceInMonth: 0,
    extraMeetings: data.extraMeetings ?? 0,
    contractGrossValue: grossValue,
    contractMachineRate: rate,
    contractValue: netValue
  };

  setClients(prev => [...prev, newClient]);

  const { error } = await supabase.from('clients').insert(clientToDb(newClient));

  if (error) {
    console.error('Erro ao inserir client:', error);
    setClients(prev => prev.filter(c => c.id !== newClient.id));
    alert(`Erro ao salvar cliente no Supabase: ${error.message}`);
  }
};

  const updateClient = async (id: string, data: Partial<Client>) => {
    const before = clients.find(c => c.id === id);
    if (!before) return;
    const updatedLocal = clients.map(c => (c.id === id ? { ...c, ...data } : c));
    setClients(updatedLocal);
    setEditingClient(null);
    // Só as colunas alteradas: ver clientPatchToDb. Mandar a ficha
    // inteira daqui desfazia o que o servidor tivesse escrito depois que
    // esta tela carregou.
    escritasEmVoo.current++;
    try {
      const { error } = await supabase.from('clients').update(clientPatchToDb(data)).eq('id', id);
      if (error) {
        console.error('Erro ao atualizar client:', error);
        setClients(prev => prev.map(c => (c.id === id ? before : c)));
        alert(`Erro ao atualizar cliente no Supabase: ${error.message}`);
      }
    } finally {
      escritasEmVoo.current--;
    }
  };

  const updateClientSequence = async (id: string, newSequence: number) => {
    const before = clients.find(c => c.id === id);
    if (!before) return;
    const updated = clients.map(c => (c.id === id ? { ...c, sequenceInMonth: newSequence } : c));
    setClients(updated);
    const after = updated.find(c => c.id === id)!;
    const { error } = await supabase
      .from('clients')
      .update({ sequence_in_month: after.sequenceInMonth })
      .eq('id', id);
    if (error) {
      console.error('Erro ao atualizar sequence:', error);
      setClients(prev => prev.map(c => (c.id === id ? before : c)));
      alert(`Erro ao atualizar sequência no Supabase: ${error.message}`);
    }
  };

  // ✅ NOVO — atualiza reuniões extras do cliente
  const updateExtraMeetings = async (id: string, delta: number) => {
    const before = clients.find(c => c.id === id);
    if (!before) return;
    const newExtra = Math.max(0, (before.extraMeetings ?? 0) + delta);
    const updated = clients.map(c => c.id === id ? { ...c, extraMeetings: newExtra } : c);
    setClients(updated);
    const { error } = await supabase
      .from('clients')
      .update({ extra_meetings: newExtra })
      .eq('id', id);
    if (error) {
      console.error('Erro ao atualizar extra_meetings:', error);
      setClients(prev => prev.map(c => c.id === id ? before : c));
      alert(`Erro ao salvar reunião extra: ${error.message}`);
    }
  };

  const updateBillingConfig = async (newConfig: BillingConfig) => {
    setBillingConfig(newConfig);

    const { error } = await supabase
      .from('billing_config')
      .update({
        contract_value: newConfig.contractValue,
        machine_rate: newConfig.machineRate
      })
      .eq('id', 1);

    if (error) {
      console.error('Erro ao atualizar billing config:', error);
      alert(`Erro ao salvar configuração: ${error.message}`);
    }
  };

  const formMonthOptions = useMemo(() => {
    const months: string[] = [];
    let d = new Date(2025, 0, 1);
    const end = addMonths(new Date(), 12);
    while (d <= end) {
      months.push(toMonthKey(d));
      d = addMonths(d, 1);
    }
    return months;
  }, []);

  const saveBillingPeriod = async () => {
    const gross = parseFloat(newPeriodForm.grossValue);
    const rate = parseFloat(newPeriodForm.machineRate);
    if (!newPeriodForm.fromMonth || isNaN(gross) || isNaN(rate)) {
      alert('Preencha o mês inicial, valor bruto e taxa.');
      return;
    }
    const net = parseFloat((gross - (gross * rate / 100)).toFixed(2));
    setSavingPeriod(true);

    const { data: periodData, error } = await supabase
      .from('billing_periods')
      .insert({
        from_month: newPeriodForm.fromMonth,
        to_month: newPeriodForm.toMonth || null,
        gross_value: gross,
        machine_rate: rate,
        net_value: net
      })
      .select()
      .single();

    if (!error && periodData) {
      // Update all clients in that month range
      const updatedClients = clients.map(c => {
        if (c.startMonthYear < newPeriodForm.fromMonth) return c;
        if (newPeriodForm.toMonth && c.startMonthYear > newPeriodForm.toMonth) return c;
        return { ...c, contractGrossValue: gross, contractMachineRate: rate, contractValue: net };
      });
      setClients(updatedClients);

      // Persist to Supabase
      const toUpdate = updatedClients.filter(c => {
        const orig = clients.find(o => o.id === c.id);
        return orig && orig.contractValue !== c.contractValue;
      });
      for (const c of toUpdate) {
        await supabase.from('clients').update({
          contract_gross_value: gross,
          contract_machine_rate: rate,
          contract_value: net
        }).eq('id', c.id);
      }

      setBillingPeriods(prev => [...prev, {
        id: periodData.id,
        fromMonth: periodData.from_month,
        toMonth: periodData.to_month ?? null,
        grossValue: periodData.gross_value,
        machineRate: periodData.machine_rate,
        netValue: periodData.net_value
      }].sort((a, b) => a.fromMonth.localeCompare(b.fromMonth)));

      setNewPeriodForm({ fromMonth: '', toMonth: '', grossValue: '', machineRate: '' });
    } else if (error) {
      alert(`Erro ao salvar período: ${error.message}`);
    }
    setSavingPeriod(false);
  };

  const deleteBillingPeriod = async (id: number) => {
    if (!confirm('Excluir este período? Os valores dos clientes não serão revertidos.')) return;
    const { error } = await supabase.from('billing_periods').delete().eq('id', id);
    if (!error) setBillingPeriods(prev => prev.filter(p => p.id !== id));
  };

  const updateClientBillingStatus = (clientId: string, status: 'PENDING' | 'PAID' | 'DEFAULTED', month?: string) => {
    const monthKey = month || 'all';
    const key = `${clientId}-${monthKey}`;
    setBillingPaymentStatus(prev => ({ ...prev, [key]: status }));
    if (status === 'PENDING') {
      supabase.from('billing_payments').delete().eq('client_id', clientId).eq('month_key', monthKey).then(() => {});
    } else {
      supabase.from('billing_payments').upsert({ client_id: clientId, month_key: monthKey, status }).then(() => {});
    }
  };

  const getBillingStatus = (clientId: string, month: string): 'PENDING' | 'PAID' | 'DEFAULTED' =>
    billingPaymentStatus[`${clientId}-${month}`] || billingPaymentStatus[clientId] || 'PENDING';

  const deleteClient = async (id: string) => {
    if (window.confirm('Tem certeza que deseja excluir este cliente permanentemente?')) {
      const before = clients;
      setClients(prev => prev.filter(c => c.id !== id));
      const { error } = await supabase.from('clients').delete().eq('id', id);
      if (error) {
        console.error('Erro ao deletar client:', error);
        setClients(before);
        alert(`Erro ao excluir cliente no Supabase: ${error.message}`);
      }
    }
  };

  /**
   * "São clientes diferentes": tira o grupo da lista para sempre.
   *
   * Grava antes de mexer na tela, ao contrário do resto do sistema, que
   * é otimista. Aqui o custo de mentir é alto: sumir da lista sem ter
   * gravado faria o Eduardo acreditar que conferiu aquele grupo, e ele
   * voltaria na próxima abertura sem explicação.
   */
  const marcarComoNaoDuplicado = async (grupo: Client[]) => {
    const chave = chaveDoGrupo(grupo);
    const nomes = grupo.map(c => c.name).join(', ');
    if (!window.confirm(
      `Marcar como clientes DIFERENTES?\n\n${nomes}\n\n` +
      'Nada é apagado. Este grupo só deixa de aparecer na lista de duplicados.\n\n' +
      'Se um novo registro parecido aparecer depois, o aviso volta.'
    )) return;

    const { error } = await supabase.from('duplicate_dismissals').upsert({
      chave,
      client_ids: grupo.map(c => c.id),
      marcado_por: currentUser?.email ?? null
    }, { onConflict: 'chave' });

    if (error) {
      alert(`Não consegui gravar essa marcação: ${error.message}`);
      return;
    }
    setDuplicateDismissals(prev => new Set(prev).add(chave));
  };

  /**
   * Apagar um registro da tela de duplicados, dizendo o que se perde.
   *
   * O aviso genérico ("excluir este cliente permanentemente") não dizia
   * o que ia junto, então o botão ficou anos sem ser usado por medo
   * justificado. Aqui o Eduardo lê o que está prestes a sumir antes de
   * confirmar.
   */
  const deleteClientDuplicado = async (client: Client) => {
    const feitas = Object.values(client.statusByMonth)
      .filter((s: any) => s?.status === MeetingStatus.DONE).length;
    const comData = Object.values(client.statusByMonth)
      .filter((s: any) => s?.customDate != null).length;

    const perdas = [
      `· ${feitas} reunião(ões) marcada(s) como realizada(s)`,
      `· ${comData} mês(es) com data agendada`,
      client.contractSigned ? '· o contrato assinado e o PDF ligado a esta ficha' : null,
      client.paymentDay ? `· a anotação de pagamento (dia ${client.paymentDay})` : null
    ].filter(Boolean).join('\n');

    if (!window.confirm(
      `APAGAR a ficha de ${client.name}?\n\n` +
      `Telefone: ${client.phoneDigits || '—'}\nInício: ${getMonthLabel(client.startMonthYear)}\n\n` +
      `Isto apaga junto:\n${perdas}\n\n` +
      'Não dá para desfazer. Se a dúvida for "são a mesma pessoa?", ' +
      'use o botão "São clientes diferentes" em vez deste.'
    )) return;

    const before = clients;
    setClients(prev => prev.filter(c => c.id !== client.id));
    const { error } = await supabase.from('clients').delete().eq('id', client.id);
    if (error) {
      setClients(before);
      alert(`Erro ao excluir cliente no Supabase: ${error.message}`);
    }
  };

  const handleEditClick = (client: Client) => {
    setEditingClient(client);
    setIsFormOpen(true);
  };

  const updateMeetingData = async (
  clientId: string,
  monthYear: string,
  updates: Partial<{ status: MeetingStatus; customDate?: number; notified?: boolean }>
) => {
  const client = clients.find(c => c.id === clientId);
  if (!client) return;

  // ✅ NOVO: se está marcando como Contrato Encerrado,
  // guarda a data de hoje. Se não, mantém o que já tinha.
  const closedAt =
    (updates.status === MeetingStatus.CLOSED_CONTRACT || updates.status === MeetingStatus.CANCELLED_EARLY)
      ? (client.closedAt ?? new Date().toISOString().split('T')[0])
      : client.closedAt;

  const updatedClient = {
    ...client,
    closedAt,   // ✅ NOVO: inclui a data de encerramento
    statusByMonth: {
      ...client.statusByMonth,
      [monthYear]: {
        ...client.statusByMonth[monthYear],
        ...updates
      }
    }
  };

    setClients(prev => prev.map(c => c.id === clientId ? updatedClient : c));

  /**
   * A GRAVAÇÃO MANDA SÓ O QUE MUDOU — e quem funde é o banco.
   *
   * Até 15/12/2026 esta função mandava a ficha INTEIRA, montada a partir
   * da cópia que o navegador carregou quando o sistema foi aberto. Essa
   * cópia nunca se atualizava, então tudo que o servidor tivesse escrito
   * no meio tempo era apagado por cima: data de agendamento que a função
   * booking acabara de gravar, contrato que o D4Sign marcara como
   * assinado, "realizada" vinda do cash-in. Foi o que sumiu com a data da
   * Fabiana — o agendamento estava na agenda, vinculado, e a planilha
   * vazia.
   *
   * Agora vai um recado pequeno ("no mês X, mude Y") e o banco funde em
   * cima do valor que está lá NAQUELE INSTANTE, com a linha travada.
   * Nenhum outro mês e nenhuma outra coluna são tocados.
   *
   * `null` apaga a chave: JSON não carrega `undefined`, então limpar o
   * campo na tela precisa viajar como null explícito.
   */
  const patch: Record<string, unknown> = {};
  if ('status' in updates) patch.status = updates.status ?? null;
  if ('customDate' in updates) patch.customDate = updates.customDate ?? null;
  if ('notified' in updates) patch.notified = updates.notified ?? null;

  escritasEmVoo.current++;
  try {
    const { data: statusByMonthReal, error } = await supabase.rpc('merge_meeting_data', {
      p_client_id: clientId,
      p_month_key: monthYear,
      p_patch: patch
    });

    if (error) {
      console.error('Erro ao atualizar reunião:', error);
      setClients(prev => prev.map(c => c.id === clientId ? client : c));
      alert(`Erro ao atualizar reunião no Supabase: ${error.message}`);
      return;
    }

    // O retorno é a ficha como ficou DE VERDADE. Usar ele aqui faz cada
    // clique ressincronizar aquele cliente, em vez de afastá-lo do banco.
    if (statusByMonthReal) {
      setClients(prev => prev.map(c =>
        c.id === clientId ? { ...c, statusByMonth: statusByMonthReal } : c
      ));
    }

    // closed_at é coluna própria e só muda quando o contrato encerra.
    // Gravada à parte, sozinha: escrever uma coluna escalar não atropela
    // nada que o servidor tenha escrito em outra.
    if (closedAt && closedAt !== client.closedAt) {
      const { error: closedError } = await supabase
        .from('clients')
        .update({ closed_at: closedAt })
        .eq('id', clientId);
      if (closedError) {
        console.error('Erro ao gravar a data de encerramento:', closedError);
        alert(`A reunião foi salva, mas a data de encerramento não: ${closedError.message}`);
      }
    }
  } finally {
    escritasEmVoo.current--;
  }
};

  // Só clientes ativos entram na conciliação (encerrados/cancelados não aparecem).
  const activeClients = useMemo(
    () => clients.filter(c => !isClientInactive(c)),
    [clients]
  );

  // Recarrega os clientes do banco (usado após a importação preencher datas).
  const reloadClients = async () => {
    const { data, error } = await supabase
      .from('clients')
      .select('*')
      .order('start_month_year', { ascending: true })
      .order('sequence_in_month', { ascending: true });
    if (!error && data) setClients(data.map(dbToClient));
  };

  /**
   * A lista de clientes volta a se atualizar sozinha.
   *
   * Ela era carregada UMA vez, no login, e ficava parada o resto do dia —
   * enquanto a Conciliação se atualiza de 30 em 30 segundos e as Tarefas
   * do Dia de 60 em 60. Numa aba aberta desde cedo (ou no aplicativo do
   * celular, que não fecha nunca), a tela mostrava a situação de horas
   * atrás: agendamento novo não aparecia, contrato recém-assinado
   * continuava "pendente".
   *
   * Isso sozinho não era o bug que apagava dado — quem apagava era a
   * gravação da ficha inteira, já corrigida. Mas ver dado velho é como se
   * descobre tarde demais, e é o que fazia parecer que o sistema "tinha
   * perdido" o que na verdade ele acabara de escrever.
   *
   * Duas defesas para não atropelar quem está digitando:
   *  - só recarrega com a aba em primeiro plano;
   *  - nunca recarrega com gravação em voo, senão o retorno do banco
   *    passaria por cima da alteração otimista que ainda está subindo.
   */
  useEffect(() => {
    if (!currentUser) return;

    const atualizar = () => {
      if (document.visibilityState !== 'visible') return;
      if (escritasEmVoo.current > 0) return;
      reloadClients();
    };

    const id = setInterval(atualizar, 120000);
    document.addEventListener('visibilitychange', atualizar);
    window.addEventListener('focus', atualizar);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', atualizar);
      window.removeEventListener('focus', atualizar);
    };
  }, [currentUser]);

  // Importa (uma vez) os agendamentos já existentes no eAgenda: casa por
  // telefone/nome só com clientes ATIVOS e preenche as datas. Não cria pendência
  // de quem não é ativo. No dia a dia o webhook faz isso sozinho.
  const runImport = async () => {
    if (!confirm(`Importar agendamentos do eAgenda numa janela de ±${importWindow} dias? Só clientes ativos do sistema serão conciliados.`)) return;
    setImporting(true);
    try {
      const { data, error } = await supabase.functions.invoke('eagenda-import', {
        body: { daysBack: importWindow, daysForward: importWindow },
      });
      if (error) throw error;
      const s = data?.summary;
      await Promise.all([loadBoard(), reloadClients()]);
      if (s) {
        alert(
          `Importação concluída (janela ±${importWindow} dias)!\n\n` +
          `• ${s.autoMatched} clientes ativos conciliados (data preenchida)\n` +
          `• ${s.notFound} agendamentos ignorados (não são clientes ativos)\n\n` +
          `${s.activeClients} clientes ativos no sistema · ${s.inWindow} agendamentos na janela`
        );
      } else {
        alert('Importação concluída.');
      }
    } catch (e: any) {
      alert(`Erro na importação: ${e?.message ?? e}`);
    } finally {
      setImporting(false);
    }
  };

  // Corrige um match errado: tira a data do cliente antigo, põe no novo e
  // atualiza o vínculo aprendido.
  const reassignConciliation = async (booking: EagendaBooking, newClientId: string) => {
    if (!newClientId || newClientId === booking.matchedClientId) { setEditingBooking(null); return; }
    setProcessingBooking(booking.appointmentKey);
    try {
      if (booking.matchedClientId) {
        const old = clients.find(c => c.id === booking.matchedClientId);
        const oldStatus = old?.statusByMonth?.[booking.monthKey]?.status;
        if (oldStatus !== MeetingStatus.DONE && oldStatus !== MeetingStatus.CLOSED_CONTRACT && oldStatus !== MeetingStatus.CANCELLED_EARLY) {
          await updateMeetingData(booking.matchedClientId, booking.monthKey, { customDate: undefined });
        }
      }
      await updateMeetingData(newClientId, booking.monthKey, { customDate: booking.dayOfMonth });
      if (booking.personKey) {
        await supabase.from('eagenda_client_links').upsert(
          { person_key: booking.personKey, client_id: newClientId, linked_name: booking.attendeeName },
          { onConflict: 'person_key' }
        );
      }
      const { error } = await supabase
        .from('eagenda_bookings')
        .update({ matched_client_id: newClientId })
        .eq('appointment_key', booking.appointmentKey);
      if (error) throw error;
      setBoardBookings(prev => prev.map(b =>
        b.appointmentKey === booking.appointmentKey ? { ...b, matchedClientId: newClientId } : b
      ));
      setEditingBooking(null);
    } catch (e: any) {
      alert(`Erro ao corrigir: ${e?.message ?? e}`);
    } finally {
      setProcessingBooking(null);
    }
  };

  // Cruza os clientes ativos com os agendamentos conciliados do eAgenda.
  // Cada ativo vira uma linha: com a data (conciliado) ou "sem agendamento".
  const conciliationRows = useMemo(() => {
    /**
     * A PRÓXIMA reunião de cada cliente, venha de onde vier.
     *
     * Antes olhava só o eAgenda e pegava a data MAIOR — que podia ser uma
     * reunião do passado. Agora junta as duas fontes e fica com a primeira
     * FUTURA, que é a única que interessa a quem está conferindo se o
     * cliente já agendou.
     */
    /**
     * "Conciliado" é ter VÍNCULO, não ter reunião futura.
     *
     * Tentei mostrar só a próxima reunião futura e quebrei a tela: todo
     * cliente cuja última reunião já passou virou "sem agendamento", mesmo
     * estando vinculado corretamente. O contador (que olha o vínculo) e a
     * lista (que passou a olhar a data) começaram a discordar.
     *
     * Então volta a valer o agendamento MAIS RECENTE de cada cliente,
     * tenha acontecido ou não — o que muda em relação ao original é que
     * agora o nosso próprio sistema entra na conta, e não só o eAgenda.
     */
    const byClient = new Map<string, { quando: string; origem: 'sistema' | 'eagenda'; booking: EagendaBooking | null }>();

    boardBookings.forEach(b => {
      if (!b.matchedClientId) return;
      const cur = byClient.get(b.matchedClientId);
      if (!cur || b.startDateTime > cur.quando) {
        byClient.set(b.matchedClientId, { quando: b.startDateTime, origem: 'eagenda', booking: b });
      }
    });

    ownAppointments.forEach(a => {
      if (!a.clientId) return;
      const cur = byClient.get(a.clientId);
      if (!cur || a.startsAt > cur.quando) {
        byClient.set(a.clientId, { quando: a.startsAt, origem: 'sistema', booking: null });
      }
    });
    const term = normalizeName(conciliationSearch);
    const digits = conciliationSearch.replace(/\D/g, '');
    return activeClients
      .filter(c => !term
        || normalizeName(c.name).includes(term)
        || (digits.length > 0 && (c.phoneDigits ?? '').replace(/\D/g, '').includes(digits)))
      .map(c => {
        const proxima = byClient.get(c.id) ?? null;
        return {
          client: c,
          booking: proxima?.booking ?? null,
          agendado: proxima ? proxima.quando : null,
          origem: proxima ? proxima.origem : null
        };
      })
      .filter(row => {
        if (conciliationFilter === 'done') return !!row.agendado;
        if (conciliationFilter === 'pending') return !row.agendado;
        return true;
      })
      .sort((a, b) => {
        // sem agendamento primeiro, depois por nome
        const ap = a.agendado ? 1 : 0, bp = b.agendado ? 1 : 0;
        if (ap !== bp) return ap - bp;
        return a.client.name.localeCompare(b.client.name);
      });
  }, [activeClients, boardBookings, ownAppointments, conciliationSearch, conciliationFilter]);

  const conciliationStats = useMemo(() => {
    // conta só clientes ATIVOS conciliados (evita passar de 'total' e dar negativo)
    const activeIds = new Set(activeClients.map(c => c.id));
    // As duas agendas contam: quem agendou pelo nosso link também está
    // conciliado. Contando só o eAgenda, o número de cima e a lista de
    // baixo discordavam.
    const done = new Set([
      ...boardBookings.filter(b => b.matchedClientId && activeIds.has(b.matchedClientId)).map(b => b.matchedClientId),
      ...ownAppointments.filter(a => a.clientId && activeIds.has(a.clientId)).map(a => a.clientId)
    ]).size;
    return { done, total: activeClients.length, pending: Math.max(0, activeClients.length - done) };
  }, [activeClients, boardBookings, ownAppointments]);

  /**
   * AGENDAMENTOS SEM FICHA — o contador que vive zerado.
   *
   * O badge de "pendentes" acima conta clientes ativos que ainda não
   * conciliaram, e isso inclui todo mundo que simplesmente ainda não
   * marcou reunião: é um número grande o tempo todo, e número que vive
   * grande ninguém olha. Quando um agendamento REAL entrava sem achar a
   * ficha, ele se escondia dentro desse número.
   *
   * Este conta outra coisa: reunião FUTURA que existe e não está ligada a
   * cliente nenhum — nem do nosso link, nem do eAgenda. O normal dele é
   * zero. Se acendeu, alguém agendou e a planilha não ficou sabendo, que
   * é exatamente o caso em que o cliente é cobrado depois de já ter
   * agendado.
   */
  const agendamentosSemFichaLista = useMemo(() => {
    const agora = new Date().toISOString();
    const doNosso = ownAppointments
      .filter(a => !a.clientId && a.startsAt >= agora)
      .map(a => ({
        chave: `own-${a.id}`,
        nome: a.attendeeName ?? 'Sem nome',
        telefone: a.attendeePhone ?? null,
        email: a.attendeeEmail ?? null,
        quando: a.startsAt,
        origem: 'nosso link' as const
      }));

    const doEagenda = boardBookings
      .filter(b => !b.matchedClientId
        && b.conciliationStatus === 'PENDING'
        && b.startDateTime >= agora
        && b.eventStatus !== 'CANCELED')
      .map(b => ({
        chave: `ea-${b.appointmentKey}`,
        nome: b.attendeeName ?? 'Sem nome',
        telefone: b.attendeePhone,
        email: b.attendeeEmail ?? null,
        quando: b.startDateTime,
        origem: 'eAgenda' as const
      }));

    return [...doNosso, ...doEagenda].sort((a, b) => a.quando.localeCompare(b.quando));
  }, [ownAppointments, boardBookings]);

  const agendamentosSemFicha = agendamentosSemFichaLista.length;

  // Detecta clientes duplicados: mesmo telefone (quase certo) ou mesmo 1º+2º nome
  // (conferir). Agrupa para o admin apagar o registro errado.
  const duplicateGroups = useMemo(() => {
    const firstTwo = (s: string) => normalizeName(s).split(' ').filter(Boolean).slice(0, 2).join(' ');
    const phoneMap = new Map<string, Client[]>();
    const nameMap = new Map<string, Client[]>();
    clients.forEach(c => {
      const p = (c.phoneDigits ?? '').replace(/\D/g, '').slice(-11);
      if (p.length >= 10) { const a = phoneMap.get(p) ?? []; a.push(c); phoneMap.set(p, a); }
      const n = firstTwo(c.name);
      if (n) { const a = nameMap.get(n) ?? []; a.push(c); nameMap.set(n, a); }
    });
    const phoneGroups = [...phoneMap.entries()]
      .filter(([, v]) => v.length > 1)
      .map(([key, cs]) => ({ key, reason: 'phone' as const, clients: cs }));
    const phoneIds = new Set(phoneGroups.flatMap(g => g.clients.map(c => c.id)));
    const nameGroups = [...nameMap.entries()]
      .filter(([, v]) => v.length > 1)
      .filter(([, v]) => !v.every(c => phoneIds.has(c.id))) // já coberto por telefone
      .map(([key, cs]) => ({ key, reason: 'name' as const, clients: cs }));

    // Tira da lista o que o Eduardo já conferiu. A chave é o CONJUNTO de
    // registros (ver chaveDoGrupo): se amanhã entrar um terceiro registro
    // naquele telefone, o conjunto muda e o aviso volta — em vez de o
    // telefone ficar marcado como resolvido para sempre.
    const conferido = (cs: Client[]) => duplicateDismissals.has(chaveDoGrupo(cs));
    const phoneRestantes = phoneGroups.filter(g => !conferido(g.clients));
    const nameRestantes = nameGroups.filter(g => !conferido(g.clients));

    return {
      phoneGroups: phoneRestantes,
      nameGroups: nameRestantes,
      total: phoneRestantes.length + nameRestantes.length
    };
  }, [clients, duplicateDismissals]);

  // Candidatos = agendamentos que alimentam o seletor manual de cada cliente
  // "sem agendamento". Inclui: (a) os que não casaram (PENDING) e (b) os que
  // casaram com um cliente que NÃO está ativo (duplicata/encerrado) — assim o
  // cliente ativo certo pode "recuperar" o agendamento preso na duplicata.
  const candidates = useMemo(() => {
    const activeIds = new Set(activeClients.map(c => c.id));

    const soltos = boardBookings.filter(b =>
      (b.conciliationStatus === 'PENDING' && !b.matchedClientId) ||
      (!!b.matchedClientId && !activeIds.has(b.matchedClientId))
    );

    /**
     * Um por pessoa — mas sem filtrar por data.
     *
     * A repetição atrapalhava mesmo: a mesma pessoa aparecia três, quatro
     * vezes e escolher virava adivinhação. Mas quando tentei mostrar só os
     * futuros sobrou UM nome na lista inteira: quase todo agendamento solto
     * é de reunião que já aconteceu, e é justamente esse que precisa ser
     * amarrado ao cliente. Fica a ocorrência mais recente de cada pessoa.
     */
    const porPessoa = new Map<string, EagendaBooking>();
    soltos.forEach(b => {
      const chave = b.personKey || normalizeName(b.attendeeName ?? '') || b.appointmentKey;
      const cur = porPessoa.get(chave);
      if (!cur || b.startDateTime > cur.startDateTime) porPessoa.set(chave, b);
    });

    /**
     * Agendamentos do NOSSO sistema que ficaram sem dono.
     *
     * Era aqui que a Conciliação travava. Quem marca pelo link geral antes
     * de ter ficha — agenda primeiro, assina o contrato depois — fica com o
     * agendamento sem cliente. A ficha só nasce na assinatura, e nada
     * voltava para amarrar os dois. Como esta lista só oferecia o eAgenda,
     * o agendamento nunca aparecia para escolher, por mais que se
     * atualizasse a tela: estava procurando no lugar errado.
     *
     * Entra também o que ficou preso numa ficha que não está mais ativa
     * (duplicata apagada, contrato encerrado), igual ao eAgenda acima.
     */
    const proprios = new Map<string, EagendaBooking>();
    ownAppointments
      .filter(a => !a.clientId || !activeIds.has(a.clientId))
      .forEach(a => {
        const chave = normalizeName(a.attendeeName ?? '') || a.id;
        // a lista vem da mais recente para a mais antiga: fica a primeira
        if (proprios.has(chave)) return;
        const dia = dayInSaoPaulo(a.startsAt);
        proprios.set(chave, {
          appointmentKey: `${OWN_KEY_PREFIX}${a.id}`,
          personKey: null,
          attendeeName: a.attendeeName,
          attendeeEmail: a.attendeeEmail,
          attendeePhone: a.attendeePhone,
          startDateTime: a.startsAt,
          monthKey: dia.slice(0, 7),
          dayOfMonth: Number(dia.slice(8, 10)),
          eventStatus: 'CONFIRMED',
          conciliationStatus: 'PENDING',
          matchedClientId: a.clientId,
          createdAt: a.startsAt
        });
      });

    return [...porPessoa.values(), ...proprios.values()]
      .sort((a, b) => new Date(b.startDateTime).getTime() - new Date(a.startDateTime).getTime());
  }, [boardBookings, activeClients, ownAppointments]);

  // Ordena os candidatos por semelhança de nome com o cliente (melhor sugestão 1º).
  const candidatesFor = (client: Client) =>
    [...candidates].sort((a, b) => nameScore(client.name, b.attendeeName ?? '') - nameScore(client.name, a.attendeeName ?? ''));

  /**
   * Vincula agendamento do NOSSO sistema a um cliente.
   *
   * Três coisas de uma vez:
   *  1. o agendamento — e os outros sem dono da mesma pessoa — ganha o cliente;
   *  2. a data vai para a ficha, como se tivesse agendado pelo link pessoal;
   *  3. telefone e e-mail digitados no agendamento completam a ficha, se ela
   *     não tiver. É o que conserta as fichas criadas pelo contrato, que
   *     nascem sem telefone.
   *
   * A ficha é gravada UMA vez, com tudo junto. Chamar updateMeetingData mês
   * a mês dentro do laço perderia datas: cada chamada parte da ficha como
   * estava antes do laço e apaga o que a anterior escreveu.
   */
  const concileOwnAppointment = async (client: Client, chosen: EagendaBooking) => {
    const chosenId = chosen.appointmentKey.slice(OWN_KEY_PREFIX.length);
    const escolhido = ownAppointments.find(a => a.id === chosenId);
    if (!escolhido) return;

    const activeIds = new Set(activeClients.map(c => c.id));
    const pessoa = normalizeName(escolhido.attendeeName ?? '');
    const grupo = ownAppointments.filter(a =>
      (!a.clientId || !activeIds.has(a.clientId)) &&
      (a.id === escolhido.id || (pessoa !== '' && normalizeName(a.attendeeName ?? '') === pessoa))
    );

    setProcessingBooking(chosen.appointmentKey);
    try {
      const { error: linkError } = await supabase
        .from('appointments')
        .update({ client_id: client.id })
        .in('id', grupo.map(a => a.id));
      if (linkError) throw linkError;

      const statusByMonth = { ...client.statusByMonth };
      for (const a of grupo) {
        const dia = dayInSaoPaulo(a.startsAt);
        const mes = dia.slice(0, 7);
        const diaDoMes = Number(dia.slice(8, 10));
        const atual = statusByMonth[mes] ?? { status: MeetingStatus.PENDING };
        if (!atual.customDate || diaDoMes >= atual.customDate) {
          statusByMonth[mes] = { ...atual, customDate: diaDoMes };
        }
      }

      const telefone = grupo.map(a => a.attendeePhone ?? '').find(p => p.replace(/\D/g, '').length >= 10);
      const email = grupo.map(a => (a.attendeeEmail ?? '').trim()).find(e => e.includes('@'));
      const semTelefone = (client.phoneDigits ?? '').replace(/\D/g, '').length < 10;

      const patch: Record<string, unknown> = { status_by_month: statusByMonth };
      if (semTelefone && telefone) patch.phone_digits = formatPhoneBr(telefone);
      if (!client.email && email) patch.email = email;

      const { error: clientError } = await supabase.from('clients').update(patch).eq('id', client.id);
      if (clientError) throw clientError;

      setClients(prev => prev.map(c => c.id === client.id ? {
        ...c,
        statusByMonth,
        phoneDigits: (patch.phone_digits as string | undefined) ?? c.phoneDigits,
        email: (patch.email as string | undefined) ?? c.email
      } : c));

      setManualClientId(null);
      await loadOwnAppointments();
    } catch (e: any) {
      alert(`Erro ao conciliar: ${e?.message ?? e}`);
    } finally {
      setProcessingBooking(null);
    }
  };

  // Concilia manualmente um cliente "sem agendamento" com um agendamento do
  // eAgenda escolhido. Vincula também os outros agendamentos da mesma pessoa.
  const manualConcile = async (client: Client, appointmentKey: string) => {
    const chosen = candidates.find(c => c.appointmentKey === appointmentKey);
    if (!chosen) return;
    if (appointmentKey.startsWith(OWN_KEY_PREFIX)) {
      await concileOwnAppointment(client, chosen);
      return;
    }
    setProcessingBooking(appointmentKey);
    try {
      // agrupa todos os agendamentos da mesma pessoa (se tiver person_key)
      const group = chosen.personKey
        ? candidates.filter(c => c.personKey === chosen.personKey)
        : [chosen];

      for (const b of group) {
        await updateMeetingData(client.id, b.monthKey, { customDate: b.dayOfMonth });
        await supabase.from('eagenda_bookings')
          .update({ conciliation_status: 'MATCHED', matched_client_id: client.id })
          .eq('appointment_key', b.appointmentKey);
      }
      if (chosen.personKey) {
        await supabase.from('eagenda_client_links').upsert(
          { person_key: chosen.personKey, client_id: client.id, linked_name: chosen.attendeeName },
          { onConflict: 'person_key' }
        );
      }
      setManualClientId(null);
      await loadBoard();
    } catch (e: any) {
      alert(`Erro ao conciliar: ${e?.message ?? e}`);
    } finally {
      setProcessingBooking(null);
    }
  };

  const addMoreMonth = () => {
    const last = visibleMonths[visibleMonths.length - 1];
    const next = getNextMonths(last, 2)[1];
    setVisibleMonths(prev => [...prev, next]);
  };

  const availableMonths = useMemo(() => {
    const months = new Set<string>();
    clients.forEach(c => months.add(c.startMonthYear));
    return Array.from(months).sort();
  }, [clients]);

  // ✅ NOVO — sequência automática por mês baseada na data da reunião
const clientsWithAutoSequence = useMemo(() => {
  // Agrupa por mês de início
  const byMonth: Record<string, Client[]> = {};
  clients.forEach(c => {
    if (!byMonth[c.startMonthYear]) byMonth[c.startMonthYear] = [];
    byMonth[c.startMonthYear].push(c);
  });

  // Dentro de cada mês, ordena por startDate e atribui sequência
  const sequenceMap: Record<string, number> = {};
  Object.values(byMonth).forEach(group => {
    group
      .sort((a, b) => a.startDate - b.startDate)
      .forEach((client, idx) => {
        sequenceMap[client.id] = idx + 1;
      });
  });

  return clients.map(c => ({
    ...c,
    sequenceInMonth: sequenceMap[c.id] ?? 1
  }));
}, [clients]);

  const filteredClients = useMemo(() => {
  return clientsWithAutoSequence  // ← era "clients"
    .filter(c => {
      const matchesSearch =
        c.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        c.phoneDigits.includes(searchTerm);
      const matchesMonth = filterMonth === 'all' || c.startMonthYear === filterMonth;
      const inactive = isClientInactive(c);
      const orange = isOrangeClient(c);
      let matchesStatus = true;
      if (statusFilter === 'active') matchesStatus = !inactive;
      else if (statusFilter === 'finalized') matchesStatus = inactive;
      else if (statusFilter === 'needs_attention') matchesStatus = orange;
      else if (statusFilter === 'unsigned') matchesStatus = !inactive && !c.contractSigned;
      return matchesSearch && matchesMonth && matchesStatus;
    })
    .sort((a, b) => {
      if (a.startMonthYear !== b.startMonthYear)
        return a.startMonthYear.localeCompare(b.startMonthYear);
      return a.startDate - b.startDate; // ← ordena por data dentro do mês
    });
}, [clientsWithAutoSequence, searchTerm, filterMonth, statusFilter]);
  
  const checklistData = useMemo(() => {
    const activeClients = clients.filter(c => !isClientInactive(c));
    const activeThisMonth = activeClients.reduce((acc, client) => {
      const totalMeetings = 5 + (client.extraMeetings ?? 0);
      const cycleMonths = getNextMonths(client.startMonthYear, totalMeetings);
      const meetingIdx = cycleMonths.indexOf(checklistMonth);
      if (meetingIdx !== -1) {
        const statusData = client.statusByMonth[checklistMonth];
        acc.push({
          client,
          meetingIdx,
          meetingLabel: MEETING_LABEL_TEXTS[meetingIdx] ?? `${meetingIdx + 1}ª Reunião`,
          status: statusData?.status || MeetingStatus.PENDING,
          doneDate: statusData?.customDate || client.startDate,
          notified: statusData?.notified ?? false
        });
      }
      return acc;
    }, [] as Array<{
      client: Client;
      meetingIdx: number;
      meetingLabel: string;
      status: MeetingStatus;
      doneDate: number;
      notified: boolean;
    }>);

    const pendingAll = activeThisMonth.filter(item =>
      item.status !== MeetingStatus.DONE &&
      item.status !== MeetingStatus.CLOSED_CONTRACT &&
      item.status !== MeetingStatus.CANCELLED_EARLY
    );
    const filteredPending = pendingAll.filter(item => {
      if (checklistSubFilter === 'all') return true;
      if (checklistSubFilter === 'pending') return item.status === MeetingStatus.PENDING;
      if (checklistSubFilter === 'not_done') return item.status === MeetingStatus.NOT_DONE;
      if (checklistSubFilter === 'rescheduled') return item.status === MeetingStatus.RESCHEDULED;
      return true;
    });

    return {
      pending: filteredPending,
      completed: activeThisMonth.filter(item =>
        item.status === MeetingStatus.DONE ||
        item.status === MeetingStatus.CLOSED_CONTRACT ||
        item.status === MeetingStatus.CANCELLED_EARLY
      ),
      counts: {
        all: pendingAll.length,
        pending: pendingAll.filter(i => i.status === MeetingStatus.PENDING).length,
        not_done: pendingAll.filter(i => i.status === MeetingStatus.NOT_DONE).length,
        rescheduled: pendingAll.filter(i => i.status === MeetingStatus.RESCHEDULED).length
      }
    };
  }, [clients, checklistMonth, checklistSubFilter]);

 const reportData = useMemo(() => {
  const months: string[] = [];
  for (let m = 1; m <= 12; m++) {
    months.push(`${reportYear}-${String(m).padStart(2, '0')}`);
  }

  // ✅ Usa TODOS os clientes (ativos + encerrados)
  // pois o startMonthYear nunca muda independente do status
  const map: Record<string, number> = {};
  clients.forEach(client => {
    const key = client.startMonthYear;
    map[key] = (map[key] || 0) + 1;
  });

  return months.map(m => ({
    label: getMonthLabel(m),
    shortLabel: getMonthLabel(m).split(' ')[0],
    count: map[m] || 0
  }));
}, [clients, reportYear]);

const billingData = useMemo(() => {
  const currentContractValue = billingConfig.contractValue - (billingConfig.contractValue * billingConfig.machineRate / 100);
  const currentMonthKey = toMonthKey(new Date());

  // 1ª passagem: calcular mês e valor de cobrança de cada cliente
  type Entry = { clientId: string; clientName: string; amount: number; isProportional: boolean; paymentMonthKey: string; paymentDay: number };
  const entries: Entry[] = [];

  // Cobrança = 5º encontro (cycleMonths[4], contado do mês de início do cliente).
  clients.forEach(client => {
    const totalMeetings = 5 + (client.extraMeetings ?? 0);
    const cycleMonths = getNextMonths(client.startMonthYear, totalMeetings);
    const isInactive = isClientInactive(client);
    const clientContractValue = client.contractValue || currentContractValue;

    let paymentMonthKey: string;
    let amount = clientContractValue;
    let isProportional = false;

    if (isInactive) {
      const closedEntry = (Object.entries(client.statusByMonth) as Array<[string, { status: MeetingStatus }]>).find(
        ([, v]) => v.status === MeetingStatus.CANCELLED_EARLY || v.status === MeetingStatus.CLOSED_CONTRACT
      );
      if (closedEntry) {
        paymentMonthKey = closedEntry[0];
        const [sy, sm] = client.startMonthYear.split('-').map(Number);
        const [cy, cm] = closedEntry[0].split('-').map(Number);
        const monthsInContract = (cy - sy) * 12 + (cm - sm) + 1;
        const monthsUntilClosed = Math.min(Math.max(monthsInContract, 1), 5);
        if (monthsUntilClosed < 5) {
          amount = (clientContractValue / 5) * monthsUntilClosed;
          isProportional = true;
        }
      } else {
        paymentMonthKey = cycleMonths[4];
      }
    } else {
      paymentMonthKey = cycleMonths[4];
    }

    // Override manual via drag-and-drop (salvo no cliente, no Supabase)
    const override = client.billingMonthOverride;
    if (override) paymentMonthKey = override;

    // Dia provável de recebimento: a data do 5º encontro (se agendada),
    // senão o dia recorrente das reuniões (dia da 1ª reunião).
    const paymentDay = client.statusByMonth[paymentMonthKey]?.customDate ?? client.startDate;

    entries.push({ clientId: client.id, clientName: client.name, amount, isProportional, paymentMonthKey, paymentDay });
  });

  // 2ª passagem: determinar range de meses dinamicamente (inclui passado se necessário)
  // T12:00:00 (meio-dia local) evita cair no mês anterior no fuso do Brasil.
  const futureEnd = toMonthKey(addMonths(new Date(currentMonthKey + '-01T12:00:00'), 11));
  const allMonths = entries.map(e => e.paymentMonthKey);
  const minMonth = allMonths.length ? allMonths.reduce((a, b) => (a < b ? a : b)) : currentMonthKey;
  const maxMonth = allMonths.length ? allMonths.reduce((a, b) => (a > b ? a : b)) : futureEnd;
  const effectiveMax = maxMonth > futureEnd ? maxMonth : futureEnd;

  const months: string[] = [];
  let cur = new Date(minMonth + '-01T12:00:00');
  const endDate = new Date(effectiveMax + '-01T12:00:00');
  while (cur <= endDate) {
    months.push(toMonthKey(cur));
    cur = addMonths(cur, 1);
  }

  const billingByMonth: Record<string, Array<{ clientId: string; clientName: string; amount: number; isProportional: boolean; paymentDay: number }>> = {};
  months.forEach(m => { billingByMonth[m] = []; });

  entries.forEach(e => {
    if (billingByMonth[e.paymentMonthKey]) {
      billingByMonth[e.paymentMonthKey].push({ clientId: e.clientId, clientName: e.clientName, amount: e.amount, isProportional: e.isProportional, paymentDay: e.paymentDay });
    }
  });

  // Ordena cada mês por dia de recebimento (crescente: menor dia no topo).
  months.forEach(m => {
    billingByMonth[m].sort((a, b) => a.paymentDay - b.paymentDay || a.clientName.localeCompare(b.clientName));
  });

  const totals: Record<string, number> = {};
  months.forEach(m => { totals[m] = billingByMonth[m].reduce((sum, item) => sum + item.amount, 0); });

  const maxClientsInMonth = Math.max(...months.map(m => billingByMonth[m].length), 1);

  return { billingByMonth, totals, calculatedValue: currentContractValue, months, maxClientsInMonth };
}, [clients, billingConfig]);
  
  const taskReminders = useMemo(() => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const reminders: Array<{
    client: Client;
    nextMeetingDate: Date;
    daysUntil: number;
    lastMeetingDate: string;
    nextMeetingLabel: string;
  }> = [];

  clients
    .filter(c => !isClientInactive(c))
    .forEach(client => {
      const totalMeetings = 5 + (client.extraMeetings ?? 0);
      const cycleMonths = getNextMonths(client.startMonthYear, totalMeetings);

      // Encontra a última reunião DONE em ordem reversa
      let lastDoneDate: Date | null = null;
      let nextMeetingLabel = '';

      for (let i = cycleMonths.length - 1; i >= 0; i--) {
        const m = cycleMonths[i];
        const s = client.statusByMonth[m];
        if (s?.status === MeetingStatus.DONE) {
          const day = s.customDate || client.startDate;
          const [year, month] = m.split('-').map(Number);
          lastDoneDate = new Date(year, month - 1, day);
          // Próxima reunião é a do mês seguinte no ciclo
          const nextIdx = i + 1;
          if (nextIdx < cycleMonths.length) {
            nextMeetingLabel = MEETING_LABEL_TEXTS[nextIdx] ?? `${nextIdx + 1}ª Reunião`;
          } else {
            nextMeetingLabel = 'Última Reunião';
          }
          break;
        }
      }

      // Se não tem nenhuma reunião feita, ignora
      if (!lastDoneDate) return;

      // Próxima reunião = última feita + 30 dias
      const nextMeeting = new Date(lastDoneDate);
      nextMeeting.setDate(nextMeeting.getDate() + 30);
      nextMeeting.setHours(0, 0, 0, 0);

      const diffMs = nextMeeting.getTime() - today.getTime();
      const daysUntil = Math.round(diffMs / (1000 * 60 * 60 * 24));

      // Só aparece se faltam exatamente 7 ou 3 dias e não foi avisado
      const nextMeetingMonthKey = toMonthKey(nextMeeting);
      const alreadyNotified = client.statusByMonth[nextMeetingMonthKey]?.notified === true;
      if ((daysUntil === 7 || daysUntil === 3) && !alreadyNotified) {
        reminders.push({
          client,
          nextMeetingDate: nextMeeting,
          daysUntil,
          lastMeetingDate: lastDoneDate.toLocaleDateString('pt-BR'),
          nextMeetingLabel
        });
      }
    });

  // Ordena: 3 dias primeiro (mais urgente), depois 7 dias
  return reminders.sort((a, b) => a.daysUntil - b.daysUntil);
}, [clients]);

  const stats = useMemo(() => {
    const totalAtivos = clients.filter(c => !isClientInactive(c)).length;
    const totalFinalizados = clients.filter(c => isClientInactive(c)).length;
    const totalAtencao = clients.filter(c => isOrangeClient(c)).length;
    const target = filterMonth === 'all' ? toMonthKey(new Date()) : filterMonth;
    const entradas = clients.filter(c => c.startMonthYear === target).length;
    return { totalAtivos, totalFinalizados, totalAtencao, entradas, labelEntradas: getMonthLabel(target) };
  }, [clients, filterMonth]);



  if (!currentUser) return <Auth onLogin={handleLogin} />;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">

      {/* NAVBAR */}
      <nav className="bg-white border-b sticky top-0 z-50 shadow-sm">
        <div className="max-w-[1600px] mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2 lg:gap-3 min-w-0">
            <div className="bg-yellow-500 p-1.5 lg:p-2 rounded-lg flex-shrink-0">
              <TrendingUp className="text-white w-5 h-5 lg:w-6 lg:h-6" />
            </div>
            <h1 className="text-base lg:text-xl font-bold text-slate-800 truncate">RNV Consultoria</h1>
          </div>
          <div className="flex items-center gap-2 lg:gap-4 flex-shrink-0">
            <div className="relative hidden md:block">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                placeholder="Pesquisar..."
                className="pl-9 pr-4 py-2 bg-slate-100 rounded-full text-sm outline-none w-64 focus:bg-white border focus:border-yellow-500"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
              />
            </div>
            <button onClick={exportClientsToCSV} className="p-2 bg-slate-100 rounded-lg hover:bg-slate-200" title="Exportar CSV">
              <Download className="w-5 h-5 text-slate-600" />
            </button>
            {/* No celular o rotulo sai e sobra so o "+": o cabecalho tem
                pouco mais de 390px e o botao inteiro comia metade dele. */}
            <button
              onClick={() => { setEditingClient(null); setIsFormOpen(true); }}
              className="bg-yellow-500 text-white p-2 lg:px-4 lg:py-2 rounded-lg font-bold hover:bg-yellow-600 flex items-center gap-2"
              title="Novo cliente"
            >
              <Plus className="w-5 h-5" />
              <span className="hidden lg:inline">Novo Cliente</span>
            </button>
            <button onClick={handleLogout} className="p-2 text-slate-400 hover:text-red-600">
              <LogOut className="w-5 h-5" />
            </button>
          </div>
        </div>
      </nav>

      {/* TABS — no computador. No celular quem navega é a barra do rodapé:
          estas abas passavam da largura da tela e o polegar não alcançava. */}
      <div className="bg-white border-b hidden lg:block">
        <div className="max-w-[1600px] mx-auto px-4 flex gap-8">
          <button onClick={() => setActiveTab('overview')} className={`py-4 text-xs font-black uppercase tracking-widest border-b-2 transition-all ${activeTab === 'overview' ? 'border-yellow-500 text-yellow-600' : 'border-transparent text-slate-400'}`}>Visão Geral</button>
          <button onClick={() => setActiveTab('checklist')} className={`py-4 text-xs font-black uppercase tracking-widest border-b-2 transition-all ${activeTab === 'checklist' ? 'border-yellow-500 text-yellow-600' : 'border-transparent text-slate-400'}`}>Checklist Mensal</button>
          <button onClick={() => setActiveTab('tasks')} className={`py-4 text-xs font-black uppercase tracking-widest border-b-2 transition-all ${activeTab === 'tasks' ? 'border-yellow-500 text-yellow-600' : 'border-transparent text-slate-400'}`}>Tarefas do Dia</button>
          <button onClick={() => setActiveTab('scheduling')} className={`py-4 text-xs font-black uppercase tracking-widest border-b-2 transition-all ${activeTab === 'scheduling' ? 'border-yellow-500 text-yellow-600' : 'border-transparent text-slate-400'}`}>Agenda</button>
          <button onClick={() => setActiveTab('history')} className={`py-4 text-xs font-black uppercase tracking-widest border-b-2 transition-all ${activeTab === 'history' ? 'border-yellow-500 text-yellow-600' : 'border-transparent text-slate-400'}`}>Histórico</button>
          <button onClick={() => setActiveTab('conciliation')} className={`relative py-4 text-xs font-black uppercase tracking-widest border-b-2 transition-all ${activeTab === 'conciliation' ? 'border-yellow-500 text-yellow-600' : 'border-transparent text-slate-400'}`}>
            Conciliação
            {/*
              Vermelho quando existe agendamento futuro sem ficha — esse
              número normalmente é zero e pede ação. Amarelo é o de
              sempre: clientes que ainda não agendaram, que é rotina.
            */}
            {agendamentosSemFicha > 0 ? (
              <span
                className="absolute -top-0.5 -right-3 min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold animate-pulse"
                title={`${agendamentosSemFicha} agendamento(s) futuro(s) sem ficha de cliente — a data não entrou na planilha`}
              >
                {agendamentosSemFicha}
              </span>
            ) : conciliationStats.pending > 0 && (
              <span className="absolute -top-0.5 -right-3 min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-yellow-500 text-white text-[10px] font-bold">
                {conciliationStats.pending}
              </span>
            )}
          </button>
          {currentUser.role === UserRole.ADMIN && (
            <>
              <button onClick={() => setActiveTab('reports')} className={`py-4 text-xs font-black uppercase tracking-widest border-b-2 transition-all ${activeTab === 'reports' ? 'border-yellow-500 text-yellow-600' : 'border-transparent text-slate-400'}`}>Relatórios</button>
              <button onClick={() => setActiveTab('billing')} className={`py-4 text-xs font-black uppercase tracking-widest border-b-2 transition-all ${activeTab === 'billing' ? 'border-yellow-500 text-yellow-600' : 'border-transparent text-slate-400'}`}>Faturamento</button>
              <button onClick={() => setActiveTab('users')} className={`py-4 text-xs font-black uppercase tracking-widest border-b-2 transition-all ${activeTab === 'users' ? 'border-yellow-500 text-yellow-600' : 'border-transparent text-slate-400'}`}>Usuários</button>
              <button onClick={() => setActiveTab('duplicates')} className={`relative py-4 text-xs font-black uppercase tracking-widest border-b-2 transition-all ${activeTab === 'duplicates' ? 'border-yellow-500 text-yellow-600' : 'border-transparent text-slate-400'}`}>
                Duplicados
                {duplicateGroups.total > 0 && (
                  <span className="absolute -top-0.5 -right-3 min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold">
                    {duplicateGroups.total}
                  </span>
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {/* MAIN */}
      <main className="flex-1 max-w-[1600px] mx-auto px-4 py-8 space-y-6 w-full pb-28 lg:pb-8">

        {/* ===== ABA: VISÃO GERAL ===== */}
        {activeTab === 'overview' && (
          <>
            {/* STATS */}
            {/* Dois por linha no celular, quatro no computador. Empilhados
                um por linha, estes quadros tomavam quase uma tela inteira
                antes de chegar na lista de clientes. */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 lg:gap-4">
              <div className="bg-white p-3 lg:p-5 rounded-xl lg:rounded-2xl border flex items-center gap-2 lg:gap-4 shadow-sm">
                <div className="bg-green-50 p-2 lg:p-3 rounded-lg lg:rounded-xl text-green-600"><Users /></div>
                <div><p className="text-[9px] lg:text-[10px] font-black text-slate-400 uppercase truncate">Ativos</p><p className="text-lg lg:text-2xl font-black text-slate-800 leading-tight">{stats.totalAtivos}</p></div>
              </div>
              <div className="bg-white p-3 lg:p-5 rounded-xl lg:rounded-2xl border flex items-center gap-2 lg:gap-4 shadow-sm">
                <div className="bg-orange-50 p-2 lg:p-3 rounded-lg lg:rounded-xl text-orange-600"><AlertCircle /></div>
                <div><p className="text-[9px] lg:text-[10px] font-black text-slate-400 uppercase truncate">Atenção</p><p className="text-lg lg:text-2xl font-black text-slate-800 leading-tight">{stats.totalAtencao}</p></div>
              </div>
              <div className="bg-white p-3 lg:p-5 rounded-xl lg:rounded-2xl border flex items-center gap-2 lg:gap-4 shadow-sm">
                <div className="bg-blue-50 p-2 lg:p-3 rounded-lg lg:rounded-xl text-blue-600"><UserPlus /></div>
                <div><p className="text-[9px] lg:text-[10px] font-black text-slate-400 uppercase truncate">{stats.labelEntradas}</p><p className="text-lg lg:text-2xl font-black text-slate-800 leading-tight">{stats.entradas}</p></div>
              </div>
              <div className="bg-white p-3 lg:p-5 rounded-xl lg:rounded-2xl border flex items-center gap-2 lg:gap-4 shadow-sm cursor-pointer hover:border-slate-400 transition-all" onClick={() => setStatusFilter('finalized')} title="Clique para ver clientes finalizados">
                <div className="bg-slate-50 p-2 lg:p-3 rounded-lg lg:rounded-xl text-slate-600"><CheckSquare /></div>
                <div><p className="text-[9px] lg:text-[10px] font-black text-slate-400 uppercase truncate">Finalizados</p><p className="text-lg lg:text-2xl font-black text-slate-800 leading-tight">{stats.totalFinalizados}</p></div>
              </div>
            </div>

            {/* FILTROS */}
            <div className="bg-white p-4 rounded-xl border shadow-sm">
              <div className="flex flex-wrap gap-2 items-center">
                <span className="text-[10px] font-black text-slate-400 uppercase mr-2">Filtrar Status:</span>
                <button onClick={() => setStatusFilter('active')} className={`px-4 py-1.5 rounded-full text-[10px] font-black uppercase border transition-all ${statusFilter === 'active' ? 'bg-green-600 text-white border-green-700 shadow-md' : 'bg-slate-50 text-slate-400 hover:bg-slate-100'}`}>Ativos</button>
                <button onClick={() => setStatusFilter('needs_attention')} className={`px-4 py-1.5 rounded-full text-[10px] font-black uppercase border transition-all ${statusFilter === 'needs_attention' ? 'bg-orange-500 text-white border-orange-600 shadow-md' : 'bg-slate-50 text-slate-400 hover:bg-slate-100'}`}>Atenção</button>
                <button onClick={() => setStatusFilter('finalized')} className={`px-4 py-1.5 rounded-full text-[10px] font-black uppercase border transition-all ${statusFilter === 'finalized' ? 'bg-slate-800 text-white border-slate-900 shadow-md' : 'bg-slate-50 text-slate-400 hover:bg-slate-100'}`}>Finalizados</button>
                <button onClick={() => setStatusFilter('unsigned')} className={`px-4 py-1.5 rounded-full text-[10px] font-black uppercase border transition-all ${statusFilter === 'unsigned' ? 'bg-yellow-500 text-white border-yellow-600 shadow-md' : 'bg-slate-50 text-slate-400 hover:bg-slate-100'}`}>Contrato Pendente</button>
                <button onClick={() => setStatusFilter('all')} className={`px-4 py-1.5 rounded-full text-[10px] font-black uppercase border transition-all ${statusFilter === 'all' ? 'bg-slate-200 text-slate-700 border-slate-300' : 'bg-slate-50 text-slate-400 hover:bg-slate-100'}`}>Todos</button>

                {/* Busca — no celular. No computador ela vive no cabeçalho,
                    que aqui não tem largura. Fica DEPOIS dos filtros de
                    propósito: primeiro se escolhe o grupo, depois se procura
                    dentro dele. */}
                <div className="relative w-full lg:hidden mt-2">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input
                    placeholder="Pesquisar cliente..."
                    className="w-full pl-9 pr-4 py-2.5 bg-slate-50 rounded-xl text-sm outline-none border focus:border-yellow-500 focus:bg-white"
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                  />
                </div>

                {/* DROPDOWN MÊS */}
                <div className="relative ml-auto">
                  <button
                    onClick={() => setMonthDropdownOpen(o => !o)}
                    className={`flex items-center gap-2 px-4 py-1.5 rounded-full text-[10px] font-black uppercase border transition-all ${filterMonth !== 'all' ? 'bg-yellow-500 text-white border-yellow-600 shadow-md' : 'bg-slate-50 text-slate-400 hover:bg-slate-100 border-slate-200'}`}
                  >
                    {filterMonth === 'all' ? 'Mês: Todos' : getMonthLabel(filterMonth)}
                    <ChevronRight className={`w-3 h-3 transition-transform ${monthDropdownOpen ? 'rotate-90' : ''}`} />
                  </button>
                  {monthDropdownOpen && (
                    <div className="absolute right-0 top-full mt-1 bg-white border rounded-xl shadow-xl z-50 min-w-[180px] py-1 animate-in fade-in">
                      <button
                        onClick={() => { setFilterMonth('all'); setMonthDropdownOpen(false); }}
                        className={`w-full text-left px-4 py-2 text-[10px] font-black uppercase hover:bg-slate-50 transition-colors ${filterMonth === 'all' ? 'text-slate-800 bg-slate-50' : 'text-slate-400'}`}
                      >
                        Todos os meses
                      </button>
                      <div className="border-t my-1" />
                      {availableMonths.map(m => (
                        <button
                          key={m}
                          onClick={() => { setFilterMonth(m); setMonthDropdownOpen(false); }}
                          className={`w-full text-left px-4 py-2 text-[10px] font-black uppercase hover:bg-slate-50 transition-colors ${filterMonth === m ? 'text-yellow-600 bg-yellow-50' : 'text-slate-500'}`}
                        >
                          {getMonthLabel(m)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* TABELA */}
            {/* ---------------------------------------- CELULAR: cartões
                A planilha abaixo tem coluna fixa de 320px e colunas de mês
                de 240px — num iPhone de 390px a primeira come a tela toda.
                Aqui a mesma informação vira um cartão por cliente, com os
                meses empilhados e nenhum controle a menos. */}
            <div className="lg:hidden space-y-3">
              {filteredClients.map(client => {
                const totalMeetings = 5 + (client.extraMeetings ?? 0);
                return (
                  <ClientCardMobile
                    key={client.id}
                    client={client}
                    cycle={getNextMonths(client.startMonthYear, totalMeetings)}
                    inactive={isClientInactive(client)}
                    orange={isOrangeClient(client)}
                    statusOptions={STATUS_OPTIONS}
                    meetingLabels={MEETING_LABEL_TEXTS}
                    getMonthLabel={getMonthLabel}
                    onEdit={handleEditClick}
                    onDelete={deleteClient}
                    onToggleContract={c => updateClient(c.id, { contractSigned: !c.contractSigned })}
                    onDownloadContract={handleDownloadContract}
                    downloadingContract={contratoBaixando === client.id}
                    onPaymentDayChange={(c, day) => updateClient(c.id, { paymentDay: day })}
                    onExtraMeetings={updateExtraMeetings}
                    onMeetingChange={updateMeetingData}
                  />
                );
              })}
              {filteredClients.length === 0 && (
                <div className="bg-white rounded-2xl border py-16 text-center text-slate-400 font-bold text-sm">
                  Nenhum cliente encontrado.
                </div>
              )}
              <button
                onClick={addMoreMonth}
                className="w-full py-3 rounded-xl bg-yellow-50 text-yellow-700 text-[11px] font-black uppercase tracking-widest"
              >
                Ver mais meses
              </button>
            </div>

            {/* ------------------------------------- COMPUTADOR: planilha */}
            <div className="bg-white border rounded-2xl shadow-xl overflow-hidden hidden lg:block">
              <div className="p-4 border-b bg-slate-50 flex items-center justify-between">
                <h2 className="font-bold text-slate-800 uppercase text-xs tracking-widest">Planilha Operacional RNV</h2>
                <button onClick={addMoreMonth} className="text-[10px] font-black text-yellow-600 uppercase bg-yellow-50 px-3 py-1.5 rounded-lg hover:bg-yellow-100 transition-colors">Ver Mais Meses</button>
              </div>
              <div className="max-h-[70vh] overflow-auto relative" ref={monthsScrollRef}>
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b sticky top-0 z-30">
                      <th className="px-6 py-4 text-left text-xs font-black text-slate-400 uppercase sticky left-0 bg-slate-50 z-40 w-80 shadow-md">Identificação</th>
                      {visibleMonths.map(m => (
                        <th key={m} className="px-4 py-4 text-center text-[10px] font-black text-slate-400 uppercase border-l w-64 min-w-[240px] sticky top-0 bg-slate-50 z-30">{getMonthLabel(m)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredClients.map(client => {
                      // ✅ Usa totalMeetings = 5 + extras do cliente
                      const totalMeetings = 5 + (client.extraMeetings ?? 0);
                      const cycle = getNextMonths(client.startMonthYear, totalMeetings);
                      const inactive = isClientInactive(client);
                      const orange = isOrangeClient(client);

                      return (
                        <tr key={client.id} className={`hover:bg-slate-50/50 transition-colors ${orange ? 'bg-orange-50' : inactive ? 'bg-slate-50/50' : ''}`}>

                          {/* COLUNA DE IDENTIFICAÇÃO */}
                          <td className={`px-4 py-4 sticky left-0 z-20 w-80 border-r shadow-sm transition-colors ${orange ? 'bg-orange-500 text-white' : inactive ? 'bg-slate-200 text-slate-500' : client.groupColor}`}>
                            <div className="flex items-start gap-3">
                             <div className={`w-10 h-10 rounded-xl flex items-center justify-center font-black text-sm flex-shrink-0 ${
  orange ? 'bg-white/20 text-white' : 'bg-slate-800 text-white'
}`}>
  {client.sequenceInMonth}
</div>
                              <div className="flex-1 min-w-0">
                                <p className={`font-bold truncate text-sm uppercase ${inactive ? 'line-through opacity-50' : ''}`}>{client.name}</p>
                                <a
                                  href={`https://wa.me/55${client.phoneDigits.replace(/\D/g, '')}`}
                                  target="whatsapp_web"
                                  rel="noopener noreferrer"
                                  className={`text-[10px] font-black opacity-70 hover:opacity-100 underline underline-offset-2 ${orange ? 'text-white' : 'text-green-700'}`}
                                >
                                  📱 {client.phoneDigits}
                                </a>
                                <p className="text-[10px] font-black opacity-50 mt-0.5">
                                  Início: {getMonthLabel(client.startMonthYear)}
                                </p>
                                <button
                                  onClick={() => updateClient(client.id, { contractSigned: !client.contractSigned })}
                                  className={`text-[8px] font-black px-2 py-0.5 rounded-full uppercase mt-1 inline-flex items-center gap-1 transition-all ${
                                    client.contractSigned
                                      ? orange ? 'bg-white/30 text-white' : 'bg-green-100 text-green-700 border border-green-300'
                                      : orange ? 'bg-white/10 text-white/70 border border-white/30' : 'bg-yellow-50 text-yellow-700 border border-yellow-300'
                                  }`}
                                  title={client.contractIssue
                                    ? `${client.contractIssue} — o cliente precisa refazer o contrato`
                                    : client.contractSigned ? 'Contrato assinado (clique para alterar)' : 'Contrato pendente (clique para marcar como assinado)'}
                                >
                                  <FileSignature className="w-2.5 h-2.5" />
                                  {client.contractSigned ? 'Contrato Assinado' : 'Contrato Pendente'}
                                </button>
                                {/*
                                  O contrato assinado.

                                  Aparece para QUEM TEM CONTRATO ASSINADO, e
                                  não só para quem tem endereço guardado na
                                  ficha como antes: o endereço antigo vencia
                                  em minutos, então quase toda ficha estava
                                  com ele vazio ou morto — e sem botão não
                                  havia nem como pedir o arquivo.
                                */}
                                {(client.contractSigned || client.contractPdfUrl) && (
                                  <button
                                    onClick={() => handleDownloadContract(client)}
                                    disabled={contratoBaixando === client.id}
                                    className={`text-[8px] font-black px-2 py-0.5 rounded-full uppercase mt-1 ml-1 inline-flex items-center gap-1 transition-all disabled:opacity-60 ${
                                      orange
                                        ? 'bg-white/30 text-white hover:bg-white/40'
                                        : 'bg-slate-100 text-slate-600 border border-slate-300 hover:bg-slate-200'
                                    }`}
                                    title="Baixar o contrato assinado (PDF do D4Sign)"
                                  >
                                    {contratoBaixando === client.id ? (
                                      <>
                                        <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                                        Baixando
                                      </>
                                    ) : (
                                      <>
                                        <Download className="w-2.5 h-2.5" />
                                        Baixar PDF
                                      </>
                                    )}
                                  </button>
                                )}
                                {/*
                                  DIA DE PAGAMENTO COMBINADO — só no laranja.

                                  O laranja é o mês em que aquele cliente
                                  paga, e é na conversa desse mês que ele diz
                                  "meu cartão vira dia 15". Esse acerto não
                                  tinha onde morar e virava papel ou memória.

                                  É anotação, não conta: o Faturamento segue
                                  calculando a data provável por conta
                                  própria. Os dois números podem divergir, e
                                  tudo bem — um é projeção, o outro é o que
                                  foi combinado.
                                */}
                                {orange && (
                                  <div className="mt-1 inline-flex items-center gap-1.5 bg-white/20 rounded-full pl-2 pr-1 py-0.5">
                                    <span className="text-[8px] font-black uppercase tracking-wider text-white/80">Paga dia</span>
                                    <input
                                      type="number"
                                      min={1}
                                      max={31}
                                      inputMode="numeric"
                                      value={client.paymentDay ?? ''}
                                      placeholder="--"
                                      onClick={e => e.stopPropagation()}
                                      onChange={e => {
                                        const bruto = e.target.value.trim();
                                        if (bruto === '') { updateClient(client.id, { paymentDay: undefined }); return; }
                                        const dia = Number(bruto);
                                        // Fora de 1–31 é digitação errada: ignora em vez de gravar
                                        // número impossível e deixar o banco recusar depois.
                                        if (!Number.isInteger(dia) || dia < 1 || dia > 31) return;
                                        updateClient(client.id, { paymentDay: dia });
                                      }}
                                      className="w-9 bg-white/90 text-slate-800 text-[10px] font-black text-center rounded-full py-0.5 outline-none focus:ring-2 focus:ring-white"
                                      title="Dia combinado com o cliente para o pagamento (só anotação)"
                                    />
                                  </div>
                                )}

                                {/* Preencheu errado: mostra o motivo pra assistente saber o que cobrar */}
                                {client.contractIssue && (
                                  <p className={`text-[9px] font-black mt-0.5 leading-tight ${orange ? 'text-white' : 'text-red-600'}`}>
                                    ⚠ {client.contractIssue}
                                  </p>
                                )}
{inactive && client.closedAt && (
  <p className="text-[9px] text-slate-400 font-medium mt-0.5">
    Encerrado em {new Date(client.closedAt + 'T12:00:00').toLocaleDateString('pt-BR')}
  </p>
)}
                              </div>

                              {/* BOTÕES DIREITA */}
                              <div className="flex flex-col gap-1 items-center">
                                <button onClick={() => handleEditClick(client)} className="p-1 hover:scale-110 transition-transform" title="Editar"><Pencil className="w-4 h-4" /></button>
                                <button onClick={() => deleteClient(client.id)} className="p-1 hover:scale-110 transition-transform" title="Excluir"><Trash2 className="w-4 h-4" /></button>

                                {/* ✅ BOTÕES DE REUNIÃO EXTRA */}
                                <div className="flex flex-col items-center mt-1 gap-0.5">
                                  <button
                                    onClick={() => updateExtraMeetings(client.id, 1)}
                                    className={`w-5 h-5 rounded-full text-[11px] font-black flex items-center justify-center transition-all ${orange ? 'bg-white/30 hover:bg-white/50 text-white' : 'bg-slate-700 hover:bg-yellow-500 text-white'}`}
                                    title="Adicionar reunião extra"
                                  >
                                    +
                                  </button>
                                  {(client.extraMeetings ?? 0) > 0 && (
                                    <>
                                      <span className={`text-[8px] font-black ${orange ? 'text-white/80' : 'text-slate-500'}`}>
                                        +{client.extraMeetings}
                                      </span>
                                      <button
                                        onClick={() => updateExtraMeetings(client.id, -1)}
                                        className={`w-5 h-5 rounded-full text-[11px] font-black flex items-center justify-center transition-all ${orange ? 'bg-white/20 hover:bg-white/40 text-white' : 'bg-slate-200 hover:bg-red-400 hover:text-white text-slate-500'}`}
                                        title="Remover reunião extra"
                                      >
                                        −
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>

                          {/* COLUNAS DE MESES */}
                          {visibleMonths.map(m => {
                            const cycleIdx = cycle.indexOf(m);
                            const s = client.statusByMonth[m];
                            const isClosed = s?.status === MeetingStatus.CLOSED_CONTRACT;
                            // ✅ Label dinâmico para reuniões além da 5ª
                            const meetingLabel = MEETING_LABEL_TEXTS[cycleIdx] ?? `${cycleIdx + 1}ª Reunião`;

                            return (
                              <td key={m} className={`px-4 py-4 border-l text-center ${cycleIdx !== -1 ? 'bg-white' : 'bg-slate-50/30 opacity-30'}`}>
                                {cycleIdx !== -1 && (
                                  <div className="flex flex-col gap-2">
                                    <div className="flex justify-between text-[9px] font-black text-slate-400 uppercase">
                                      <span>{meetingLabel}</span>
                                      <span className="bg-yellow-50 text-yellow-700 px-1.5 rounded">Dia {client.startDate}</span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <button
                                        onClick={() => updateMeetingData(client.id, m, { status: s?.status === MeetingStatus.NOT_DONE ? MeetingStatus.PENDING : MeetingStatus.NOT_DONE })}
                                        className={`w-5 h-5 rounded-full border transition-all flex-shrink-0 ${s?.status === MeetingStatus.NOT_DONE ? 'bg-red-500 border-red-600 scale-110 shadow-sm' : 'bg-white hover:border-red-300'}`}
                                        title="Não realizada"
                                      />
                                      <div className="flex-1 bg-slate-50 rounded border px-2 py-1">
                                        <span className="text-[8px] font-black text-slate-400 block text-center leading-none mb-1">REALIZADO DIA</span>
                                        <input
                                          type="number"
                                          min={1}
                                          max={31}
                                          value={s?.customDate || ''}
                                          onChange={e => updateMeetingData(client.id, m, { customDate: parseInt(e.target.value) || undefined })}
                                          className="w-full bg-transparent text-center font-black text-xs outline-none"
                                          placeholder="--"
                                        />
                                      </div>
                                      <button
                                        onClick={() => updateMeetingData(client.id, m, { status: s?.status === MeetingStatus.DONE ? MeetingStatus.PENDING : MeetingStatus.DONE })}
                                        className={`w-5 h-5 rounded-full border transition-all flex-shrink-0 ${s?.status === MeetingStatus.DONE ? 'bg-green-500 border-green-600 scale-110 shadow-sm' : 'bg-white hover:border-green-300'}`}
                                        title="Realizada"
                                      />
                                    </div>
                                    <select
                                      value={s?.status || MeetingStatus.PENDING}
                                      onChange={e => updateMeetingData(client.id, m, { status: e.target.value as MeetingStatus })}
                                      className={`text-[9px] font-black border rounded p-1 outline-none transition-colors ${s?.status === MeetingStatus.RESCHEDULED ? 'bg-blue-50 text-blue-700 border-blue-200' : isClosed ? 'bg-slate-100 text-slate-500 border-slate-300' : 'bg-white'}`}
                                    >
                                      {STATUS_OPTIONS.map(o => (
                                        <option key={o.value} value={o.value}>{o.label}</option>
                                      ))}
                                    </select>
                                    {/*
                                      Quem JÁ AGENDOU conta como avisado.

                                      Não há o que cobrar de quem já marcou a
                                      reunião — o aviso existe para fazer o
                                      cliente agendar. Antes o botão só olhava
                                      a marcação manual, então cliente que
                                      agendou sozinho pelo link continuava
                                      aparecendo como "Avisar", e a lista
                                      pedia trabalho que não existia.

                                      É LEITURA, não gravação: nada é escrito
                                      no banco por causa disso. Se a reunião
                                      for cancelada e a data sumir, o botão
                                      volta a pedir aviso sozinho.
                                    */}
                                    {(() => {
                                      const agendou = s?.customDate != null;
                                      const avisado = s?.notified === true || agendou;
                                      return (
                                        <button
                                          onClick={() => updateMeetingData(client.id, m, { notified: !s?.notified })}
                                          className={`w-full text-[8px] font-black py-1 rounded flex items-center justify-center gap-1 transition-all ${avisado ? 'bg-blue-500 text-white' : 'bg-slate-50 text-slate-400 hover:bg-blue-50 hover:text-blue-500 border border-slate-200'}`}
                                          title={agendou
                                            ? 'Já agendou — não precisa avisar'
                                            : avisado ? 'Cliente avisado ✓ (clique para desfazer)' : 'Marcar como avisado'}
                                        >
                                          <Bell className="w-3 h-3" />
                                          {avisado ? 'Avisado ✓' : 'Avisar'}
                                        </button>
                                      );
                                    })()}
                                  </div>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                    {filteredClients.length === 0 && (
                      <tr>
                        <td colSpan={visibleMonths.length + 1} className="py-16 text-center text-slate-400 font-bold text-sm">
                          Nenhum cliente encontrado.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {/* ===== ABA: CHECKLIST MENSAL ===== */}
        {activeTab === 'checklist' && (
          <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4">
            <div className="bg-white p-6 rounded-2xl border flex items-center justify-between shadow-sm">
              <div>
                <h2 className="text-xl font-black flex items-center gap-3 text-slate-800">
                  <ClipboardCheck className="text-yellow-500 w-7 h-7" /> Checklist Mensal
                </h2>
                <p className="text-xs text-slate-400 font-bold uppercase tracking-widest mt-1">
                  Controle de Reuniões de {getMonthLabel(checklistMonth)}
                </p>
              </div>
              <div className="flex items-center gap-3 bg-slate-100 p-2 rounded-xl">
                <button onClick={() => { const d = addMonths(new Date(checklistMonth + '-01'), -1); setChecklistMonth(toMonthKey(d)); }} className="p-2 hover:bg-white rounded-lg transition-all shadow-sm">
                  <ChevronLeft className="w-5 h-5 text-slate-600" />
                </button>
                <span className="font-black text-xs uppercase text-slate-700 min-w-[140px] text-center">{getMonthLabel(checklistMonth)}</span>
                <button onClick={() => { const d = addMonths(new Date(checklistMonth + '-01'), 1); setChecklistMonth(toMonthKey(d)); }} className="p-2 hover:bg-white rounded-lg transition-all shadow-sm">
                  <ChevronRight className="w-5 h-5 text-slate-600" />
                </button>
              </div>
            </div>

            <div className="bg-white p-4 rounded-xl border shadow-sm flex flex-wrap gap-2 items-center">
              <span className="text-[10px] font-black text-slate-400 uppercase mr-2">Filtrar:</span>
              {[
                { key: 'all', label: `Todos (${checklistData.counts.all})` },
                { key: 'pending', label: `Pendentes (${checklistData.counts.pending})` },
                { key: 'not_done', label: `Não Realizadas (${checklistData.counts.not_done})` },
                { key: 'rescheduled', label: `Remarcadas (${checklistData.counts.rescheduled})` }
              ].map(f => (
                <button key={f.key} onClick={() => setChecklistSubFilter(f.key as ChecklistSubFilter)} className={`px-4 py-1.5 rounded-full text-[10px] font-black uppercase border transition-all ${checklistSubFilter === f.key ? 'bg-yellow-500 text-white border-yellow-600 shadow-md' : 'bg-slate-50 text-slate-400 hover:bg-slate-100'}`}>
                  {f.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="space-y-4">
                <h3 className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-2 px-2">
                  <Clock className="w-4 h-4" /> Pendentes ({checklistData.pending.length})
                </h3>
                {checklistData.pending.length === 0 && (
                  <div className="bg-green-50 p-6 rounded-xl border border-green-100 text-center text-green-600 font-bold text-sm">
                    🎉 Todas as reuniões foram realizadas!
                  </div>
                )}
                {checklistData.pending.map((item: any) => (
                  <div key={item.client.id} className={`bg-white p-4 rounded-xl border shadow-sm flex items-center justify-between group hover:border-yellow-200 transition-all ${item.notified ? 'border-blue-200 bg-blue-50/30' : ''}`}>
                    <div className="flex items-center gap-4">
                      <div className="w-10 h-10 bg-slate-800 text-white rounded-lg flex items-center justify-center font-black text-xs">{item.client.sequenceInMonth}</div>
                      <div>
                        <div className="flex items-center gap-2">
                          <p className="font-bold text-slate-800 text-sm uppercase">{item.client.name}</p>
                          <span className={`text-[8px] font-black px-1.5 py-0.5 rounded-full uppercase ${item.client.contractSigned ? 'bg-green-100 text-green-700' : 'bg-yellow-50 text-yellow-700 border border-yellow-200'}`}>
                            {item.client.contractSigned ? '✓ Assinado' : '⏳ Pendente'}
                          </span>
                        </div>
                        <p className="text-[10px] font-black text-yellow-600 uppercase">{item.meetingLabel} • Ideal: Dia {item.client.startDate}</p>
                        <p className="text-[10px] text-slate-400 font-bold">{item.client.phoneDigits}</p>
                        {item.notified && (
                          <span className="text-[9px] font-black text-blue-500 uppercase tracking-wide">✓ Avisado</span>
                        )}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => updateMeetingData(item.client.id, checklistMonth, { notified: !item.notified })}
                        className={`p-2 rounded-lg transition-all ${item.notified ? 'bg-blue-500 text-white' : 'bg-slate-50 text-slate-400 hover:bg-blue-50 hover:text-blue-500'}`}
                        title={item.notified ? 'Avisado ✓ (clique para desfazer)' : 'Marcar como avisado'}
                      >
                        <Bell className="w-5 h-5" />
                      </button>
                      <button onClick={() => updateMeetingData(item.client.id, checklistMonth, { status: MeetingStatus.DONE, customDate: new Date().getDate() })} className="p-2 bg-green-50 text-green-600 rounded-lg hover:bg-green-500 hover:text-white transition-all" title="Marcar como realizada">
                        <CheckCircle2 className="w-5 h-5" />
                      </button>
                      <button onClick={() => updateMeetingData(item.client.id, checklistMonth, { status: MeetingStatus.NOT_DONE })} className="p-2 bg-red-50 text-red-600 rounded-lg hover:bg-red-500 hover:text-white transition-all" title="Marcar como não realizada">
                        <XCircle className="w-5 h-5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="space-y-4">
                <h3 className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-2 px-2">
                  <CheckCircle2 className="w-4 h-4 text-green-500" /> Concluídas ({checklistData.completed.length})
                </h3>
                {checklistData.completed.map((item: any) => (
                  <div key={item.client.id} className="bg-green-50/50 p-4 rounded-xl border border-green-100 flex items-center justify-between opacity-80">
                    <div className="flex items-center gap-4">
                      <div className="w-10 h-10 bg-green-500 text-white rounded-lg flex items-center justify-center">
                        <CheckCircle2 className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="font-bold text-slate-700 text-sm uppercase line-through">{item.client.name}</p>
                        <p className="text-[10px] font-black text-green-600 uppercase">{item.meetingLabel} • Feito Dia {item.doneDate}</p>
                      </div>
                    </div>
                    <button onClick={() => updateMeetingData(item.client.id, checklistMonth, { status: MeetingStatus.PENDING })} className="text-slate-400 hover:text-red-500 transition-colors" title="Reverter para pendente">
                      <X className="w-5 h-5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

      {/* ===== ABA: TAREFAS DO DIA ===== */}
{activeTab === 'tasks' && (() => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Gera os 7 dias: 3 atrás + hoje + 3 à frente
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(today.getDate() + (i - 3));
    return d;
  });

  // Para cada cliente ativo com pelo menos 1 reunião feita,
  // calcula a próxima reunião e em quantos dias ela cai
  const getClientReminders = () => {
    const result: Array<{
      client: Client;
      nextMeetingDate: Date;
      daysUntil: number;
      lastMeetingDate: string;
      nextMeetingLabel: string;
    }> = [];

    clients
      .filter(c => !isClientInactive(c))
      .forEach(client => {
        const totalMeetings = 5 + (client.extraMeetings ?? 0);
        const cycleMonths = getNextMonths(client.startMonthYear, totalMeetings);

        let lastDoneDate: Date | null = null;
        let nextMeetingLabel = '';

        for (let i = cycleMonths.length - 1; i >= 0; i--) {
          const m = cycleMonths[i];
          const s = client.statusByMonth[m];
          if (s?.status === MeetingStatus.DONE) {
            const day = s.customDate || client.startDate;
            const [year, month] = m.split('-').map(Number);
            lastDoneDate = new Date(year, month - 1, day);
            const nextIdx = i + 1;
            nextMeetingLabel = nextIdx < cycleMonths.length
              ? (MEETING_LABEL_TEXTS[nextIdx] ?? `${nextIdx + 1}ª Reunião`)
              : 'Última Reunião';
            break;
          }
        }

        if (!lastDoneDate) return;

        const nextMeeting = new Date(lastDoneDate);
        nextMeeting.setDate(nextMeeting.getDate() + 30);
        nextMeeting.setHours(0, 0, 0, 0);

        const diffMs = nextMeeting.getTime() - today.getTime();
        const daysUntil = Math.round(diffMs / (1000 * 60 * 60 * 24));

        // Só aparece se a reunião cai em 3 ou 7 dias a partir de HOJE, não foi
        // avisado E ainda não tem data agendada (se já agendou no eAgenda, sai).
        const nextMeetingMonthKey = toMonthKey(nextMeeting);
        const alreadyNotified = client.statusByMonth[nextMeetingMonthKey]?.notified === true;
        const alreadyScheduled = client.statusByMonth[nextMeetingMonthKey]?.customDate != null;
        if ((daysUntil === 3 || daysUntil === 7) && !alreadyNotified && !alreadyScheduled) {
          result.push({
            client,
            nextMeetingDate: nextMeeting,
            daysUntil,
            lastMeetingDate: lastDoneDate.toLocaleDateString('pt-BR'),
            nextMeetingLabel
          });
        }
      });

    return result;
  };

  const allReminders = getClientReminders();

  type DayReminderItem = {
    client: Client;
    nextMeetingDate: Date;
    monthKey: string;
    lastMeetingDate: string;
    nextMeetingLabel: string;
  };

  /**
   * O que o sistema fez com este lembrete — a informação que a assistente
   * usa para conferir contra o papo.ai.
   *
   * 'sent'    o disparo aconteceu; a mensagem TEM que estar no papo.ai
   * 'queued'  ainda vai sair no cron das 10h; não é para procurar
   * 'missing' devia ter saído e não saiu; é aqui que ela age
   *
   * O 'missing' só vale a partir de 13/08/2026, dia em que o canal do
   * WhatsApp voltou e a fila foi destravada. Antes disso o silêncio era
   * a queda do canal, não uma falha por cliente — marcar aqueles dias de
   * vermelho seria ruído, e ruído faz a conferência perder o sentido.
   */
  const CHECK_ERA_START = new Date(2026, 7, 13);

  const reminderStateOf = (
    item: DayReminderItem,
    type: ReminderType,
    day: Date
  ): {
    state: 'sent' | 'queued' | 'late' | 'missing';
    at: string | null;
    byEmail?: boolean;
    byWhatsapp?: boolean;
  } => {
    const entry = reminderLog.find(
      r => r.clientId === item.client.id && r.monthKey === item.monthKey && r.reminderType === type
    );

    if (entry && entry.status === 'sent') {
      const at = new Date(entry.createdAt);
      return {
        state: 'sent',
        at: at.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
        byEmail: entry.sentEmail,
        byWhatsapp: entry.sentWhatsapp
      };
    }

    // Hoje antes das 10h, ou qualquer dia futuro: ainda vai sair.
    const isFuture = day.getTime() > today.getTime();
    const beforeDispatch = day.getTime() === today.getTime() && new Date().getHours() < 10;
    if (isFuture || beforeDispatch) return { state: 'queued', at: null };

    // Dia que já passou e o lembrete não saiu.
    //
    // Não é "sai às 10h" — isso já passou — e também não é caso perdido:
    // a cobrança de 3 dias vale até 7 dias DEPOIS da data prevista, então
    // esse cliente continua na fila e o sistema ainda vai mandar sozinho
    // no próximo disparo. Dizer "sai às 10h" aqui fez o Eduardo concluir
    // que a assistente teria de mandar na mão. É 'late': o sistema
    // resolve, ela só acompanha.
    return { state: day.getTime() < CHECK_ERA_START.getTime() ? 'late' : 'missing', at: null };
  };

  const formatPhone = (digits: string): string => {
    const d = (digits ?? '').replace(/\D/g, '').replace(/^55/, '');
    if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
    if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    return digits ?? '';
  };

  // Para cada dia da janela, calcula quem aparece naquele dia
  // Um cliente aparece num dia D se:
  //   - sua reunião é em D+3 (lembrete de 3 dias)
  //   - sua reunião é em D+7 (lembrete de 7 dias)
  const getDayReminders = (day: Date) => {
    return clients
      .filter(c => !isClientInactive(c))
      .reduce((acc, client) => {
        const totalMeetings = 5 + (client.extraMeetings ?? 0);
        const cycleMonths = getNextMonths(client.startMonthYear, totalMeetings);

        let lastDoneDate: Date | null = null;
        let nextMeetingLabel = '';

        for (let i = cycleMonths.length - 1; i >= 0; i--) {
          const m = cycleMonths[i];
          const s = client.statusByMonth[m];
          if (s?.status === MeetingStatus.DONE) {
            const d = s.customDate || client.startDate;
            const [year, month] = m.split('-').map(Number);
            lastDoneDate = new Date(year, month - 1, d);
            const nextIdx = i + 1;
            nextMeetingLabel = nextIdx < cycleMonths.length
              ? (MEETING_LABEL_TEXTS[nextIdx] ?? `${nextIdx + 1}ª Reunião`)
              : 'Última Reunião';
            break;
          }
        }

        if (!lastDoneDate) return acc;

        const nextMeeting = new Date(lastDoneDate);
        nextMeeting.setDate(nextMeeting.getDate() + 30);
        nextMeeting.setHours(0, 0, 0, 0);

        const diffFromDay = Math.round(
          (nextMeeting.getTime() - day.getTime()) / (1000 * 60 * 60 * 24)
        );

        // Quem JÁ AGENDOU sai da lista: não há mais o que cobrar.
        //
        // O `notified` ficou de fora de propósito. Ele era o filtro certo
        // no tempo do envio manual, mas hoje a própria função acende esse
        // flag ao disparar — então continuar filtrando por ele fazia o
        // cliente DESAPARECER da tela no instante em que era avisado, que
        // é justamente o momento em que a assistente precisa vê-lo para
        // conferir a entrega no papo.ai.
        const nextMeetingMonthKey = toMonthKey(nextMeeting);
        const alreadyScheduled = client.statusByMonth[nextMeetingMonthKey]?.customDate != null;
        if (alreadyScheduled) return acc;

        const base = {
          client,
          nextMeetingDate: nextMeeting,
          monthKey: nextMeetingMonthKey,
          lastMeetingDate: lastDoneDate.toLocaleDateString('pt-BR'),
          nextMeetingLabel
        };

        if (diffFromDay === 3) {
          acc.tres.push(base);
        } else if (diffFromDay === 7) {
          acc.sete.push(base);
        }

        return acc;
      }, {
        tres: [] as DayReminderItem[],
        sete: [] as DayReminderItem[]
      });
  };

  const totalHoje = getDayReminders(today);
  const totalHojeCount = totalHoje.tres.length + totalHoje.sete.length;
  const totalGeral = days.reduce((sum, d) => {
    const r = getDayReminders(d);
    return sum + r.tres.length + r.sete.length;
  }, 0);

  // Os números que a assistente bate contra o papo.ai antes de abrir
  // cliente por cliente: se "Enviadas hoje" fecha, a conferência acabou.
  // Varre a janela inteira, não só hoje: o cliente atrasado aparece no dia
  // em que o lembrete deveria ter saído, mas quem age é o disparo de hoje.
  // Contar só "hoje" esconderia justamente quem mais precisa de atenção.
  const contagem = days.reduce(
    (acc, d) => {
      const doDia = getDayReminders(d);
      (['3d', '7d'] as ReminderType[]).forEach(type => {
        const lista = type === '3d' ? doDia.tres : doDia.sete;
        lista.forEach(item => {
          const { state } = reminderStateOf(item, type, d);
          const isHoje = d.getTime() === today.getTime();
          if (state === 'sent' && isHoje) acc.sent += 1;
          else if (state === 'queued' && isHoje) acc.queued += 1;
          else if (state === 'missing') acc.missing += 1;
          else if (state === 'late') acc.late += 1;
        });
      });
      return acc;
    },
    { sent: 0, queued: 0, missing: 0, late: 0 }
  );

  /**
   * O cartão de um cliente na conferência. Nome, telefone para achar a
   * conversa no papo.ai, o que o sistema fez e o "já conferi".
   */
  const renderReminderCard = (item: DayReminderItem, type: ReminderType, day: Date) => {
    const { state, at, byEmail, byWhatsapp } = reminderStateOf(item, type, day);
    const checkKey = `${item.client.id}|${item.monthKey}|${type}`;
    const checked = Boolean(reminderChecks[checkKey]);
    const phoneDigits = (item.client.phoneDigits ?? '').replace(/\D/g, '');
    const isTres = type === '3d';

    const tom = checked
      ? 'bg-emerald-50 border-emerald-200'
      : state === 'missing'
      ? 'bg-red-50 border-red-300'
      : state === 'late'
      ? 'bg-amber-50 border-amber-200'
      : isTres
      ? 'bg-red-50/60 border-red-100'
      : 'bg-yellow-50/60 border-yellow-100';

    return (
      <div key={item.client.id} className={`p-3 rounded-xl border-2 transition-all ${tom}`}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="font-black text-slate-800 text-xs uppercase truncate">{item.client.name}</p>

            {/* O telefone é como ela acha a conversa no papo.ai. */}
            <button
              onClick={() => copyPhone(phoneDigits)}
              className="mt-1 flex items-center gap-1.5 text-[11px] font-bold text-slate-600 hover:text-slate-900 transition-colors"
              title="Copiar telefone para buscar no papo.ai"
            >
              {formatPhone(phoneDigits)}
              <span className="text-[9px] text-slate-400">
                {copiedPhone === phoneDigits ? '✓ copiado' : '📋'}
              </span>
            </button>

            <p className="text-[9px] text-slate-400 font-bold mt-1">
              {item.nextMeetingLabel} • reunião {item.nextMeetingDate.toLocaleDateString('pt-BR')}
            </p>
          </div>

          {/* "Já conferi este no papo.ai" */}
          <button
            onClick={() => toggleReminderCheck(item.client.id, item.monthKey, type)}
            disabled={savingCheck === checkKey}
            className={`flex-shrink-0 w-7 h-7 rounded-lg text-xs font-black transition-all disabled:opacity-40 ${
              checked
                ? 'bg-emerald-500 text-white'
                : 'bg-white text-slate-300 border-2 border-slate-200 hover:border-emerald-400 hover:text-emerald-500'
            }`}
            title={checked ? 'Conferido ✓ (clique para desmarcar)' : 'Marcar como conferido no papo.ai'}
          >
            ✓
          </button>
        </div>

        <div className="mt-2 flex items-center justify-between gap-2">
          {state === 'sent' && (
            <span className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[9px] font-black uppercase tracking-wider text-emerald-600 bg-emerald-100 px-2 py-1 rounded-md">
                ✅ Enviado {at}
              </span>
              {/*
                Por onde saiu. O lembrete de 7 dias vai SÓ por e-mail; o de
                3 dias vai pelos dois. Sem estes símbolos a assistente
                procura no papo.ai uma mensagem de 7 dias que nunca existiu.
              */}
              {byEmail && (
                <span
                  className="text-[9px] font-black text-sky-700 bg-sky-100 px-1.5 py-1 rounded-md"
                  title="Enviado por e-mail"
                >
                  ✉️ E-mail
                </span>
              )}
              {byWhatsapp && (
                <span
                  className="text-[9px] font-black text-green-700 bg-green-100 px-1.5 py-1 rounded-md"
                  title="Também enviado no WhatsApp — dá para conferir no papo.ai"
                >
                  💬 WhatsApp
                </span>
              )}
            </span>
          )}
          {state === 'queued' && (
            <span className="text-[9px] font-black uppercase tracking-wider text-slate-500 bg-slate-100 px-2 py-1 rounded-md">
              ⏳ Sai às 10h
            </span>
          )}
          {state === 'late' && (
            <span className="text-[9px] font-black uppercase tracking-wider text-amber-700 bg-amber-100 px-2 py-1 rounded-md">
              ⏳ Atrasado — na fila de hoje
            </span>
          )}
          {state === 'missing' && (
            <span className="text-[9px] font-black uppercase tracking-wider text-red-600 bg-red-100 px-2 py-1 rounded-md">
              ⚠️ Não enviado
            </span>
          )}

          {/* O envio na mão só faz sentido quando o automático falhou. */}
          {state === 'missing' && phoneDigits && (
            <a
              href={`https://wa.me/55${phoneDigits}?text=${encodeURIComponent(`Olá ${item.client.name}! Passando para lembrar que sua próxima reunião de consultoria está chegando. Vamos agendar?`)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-shrink-0 bg-green-500 hover:bg-green-600 text-white text-[10px] font-black px-3 py-1.5 rounded-lg transition-all"
            >
              📱 Enviar
            </a>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4">

      {/* CABEÇALHO */}
      <div className="bg-white p-6 rounded-2xl border shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-black flex items-center gap-3 text-slate-800">
            <CheckCircle2 className="text-yellow-500 w-7 h-7" /> Tarefas do Dia
          </h2>
          <p className="text-xs text-slate-400 font-bold uppercase tracking-widest mt-1">
            Conferência com o papo.ai • Janela de 7 dias
          </p>
        </div>
        <div className="flex gap-3 flex-wrap">
          <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-200 text-center min-w-[100px]">
            <p className="text-[10px] font-black text-emerald-700 uppercase tracking-widest leading-none mb-1">Enviadas hoje</p>
            <p className="text-3xl font-black text-emerald-600">{contagem.sent}</p>
          </div>
          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 text-center min-w-[100px]">
            <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest leading-none mb-1">Na fila</p>
            <p className="text-3xl font-black text-slate-700">{contagem.queued}</p>
          </div>
          {contagem.late > 0 && (
            <div className="p-4 bg-amber-50 rounded-2xl border border-amber-300 text-center min-w-[100px]">
              <p className="text-[10px] font-black text-amber-700 uppercase tracking-widest leading-none mb-1">Atrasadas</p>
              <p className="text-3xl font-black text-amber-600">{contagem.late}</p>
            </div>
          )}
          {contagem.missing > 0 && (
            <div className="p-4 bg-red-50 rounded-2xl border-2 border-red-300 text-center min-w-[100px]">
              <p className="text-[10px] font-black text-red-700 uppercase tracking-widest leading-none mb-1">Não enviadas</p>
              <p className="text-3xl font-black text-red-600">{contagem.missing}</p>
            </div>
          )}
          <div className="p-4 bg-yellow-50 rounded-2xl border border-yellow-200 text-center min-w-[100px]">
            <p className="text-[10px] font-black text-yellow-700 uppercase tracking-widest leading-none mb-1">Hoje</p>
            <p className="text-3xl font-black text-yellow-600">{totalHojeCount}</p>
          </div>
        </div>
      </div>

      {/* NENHUM LEMBRETE */}
      {totalGeral === 0 && (
        <div className="bg-white p-12 rounded-2xl border shadow-sm text-center">
          <p className="text-4xl mb-4">🎉</p>
          <p className="text-lg font-black text-slate-700">Nenhum lembrete na janela de 7 dias!</p>
          <p className="text-sm text-slate-400 font-medium mt-1">Todos os clientes estão em dia.</p>
        </div>
      )}

      {/* CARDS POR DIA */}
      {days.map(day => {
        const { tres, sete } = getDayReminders(day);
        const total = tres.length + sete.length;
        if (total === 0) return null;

        const isToday = day.getTime() === today.getTime();
        const isPast = day.getTime() < today.getTime();
        const diffDay = Math.round((day.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

        const dayLabel = isToday
          ? 'HOJE'
          : isPast
          ? `HÁ ${Math.abs(diffDay)} DIA${Math.abs(diffDay) > 1 ? 'S' : ''}`
          : diffDay === 1 ? 'AMANHÃ' : `EM ${diffDay} DIAS`;

        return (
          <div key={day.toISOString()} className={`bg-white rounded-2xl border-2 shadow-sm overflow-hidden ${
            isToday ? 'border-yellow-400' : isPast ? 'border-red-200' : 'border-slate-200'
          }`}>

            {/* HEADER DO DIA */}
            <div className={`px-6 py-4 flex items-center justify-between ${
              isToday ? 'bg-yellow-500' : isPast ? 'bg-red-50' : 'bg-slate-50'
            }`}>
              <div className="flex items-center gap-3">
                <span className={`text-sm font-black uppercase tracking-widest ${
                  isToday ? 'text-white' : isPast ? 'text-red-600' : 'text-slate-600'
                }`}>
                  {dayLabel}
                </span>
                <span className={`text-xs font-bold ${
                  isToday ? 'text-yellow-100' : isPast ? 'text-red-400' : 'text-slate-400'
                }`}>
                  {day.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}
                </span>
              </div>
              <span className={`text-[10px] font-black px-3 py-1 rounded-full ${
                isToday ? 'bg-white/20 text-white' : isPast ? 'bg-red-100 text-red-600' : 'bg-white text-slate-500'
              }`}>
                {total} lembrete{total > 1 ? 's' : ''}
              </span>
            </div>

            <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">

              {/* COLUNA 3 DIAS */}
              <div className="space-y-2">
                <div className="flex items-center gap-2 mb-3">
                  <div className="w-2 h-2 rounded-full bg-red-500 flex-shrink-0" />
                  <span className="text-[10px] font-black uppercase tracking-widest text-red-500">
                    Lembrete 3 dias <span className="text-slate-400">· ✉️ e 💬</span>
                  </span>
                  <span className="ml-auto text-[10px] font-black bg-red-50 text-red-500 px-2 py-0.5 rounded-full">
                    {tres.length}
                  </span>
                </div>
                {tres.length === 0 ? (
                  <p className="text-[11px] text-slate-300 font-bold text-center py-4">Nenhum cliente</p>
                ) : (
                  tres.map(item => renderReminderCard(item, '3d', day))
                )}
              </div>

              {/* COLUNA 7 DIAS */}
              <div className="space-y-2">
                <div className="flex items-center gap-2 mb-3">
                  <div className="w-2 h-2 rounded-full bg-yellow-500 flex-shrink-0" />
                  <span className="text-[10px] font-black uppercase tracking-widest text-yellow-600">
                    Lembrete 7 dias <span className="text-slate-400">· só ✉️</span>
                  </span>
                  <span className="ml-auto text-[10px] font-black bg-yellow-50 text-yellow-600 px-2 py-0.5 rounded-full">
                    {sete.length}
                  </span>
                </div>
                {sete.length === 0 ? (
                  <p className="text-[11px] text-slate-300 font-bold text-center py-4">Nenhum cliente</p>
                ) : (
                  sete.map(item => renderReminderCard(item, '7d', day))
                )}
              </div>

            </div>
          </div>
        );
      })}

    </div>
  );
})()}

   {/* ===== ABA: FATURAMENTO ===== */}
{activeTab === 'billing' && currentUser.role === UserRole.ADMIN && (
  <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4">
    
    {/* CABEÇALHO + PERÍODOS — compacto */}
    <div className="bg-white px-4 py-3 rounded-2xl border shadow-sm">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-base font-black flex items-center gap-2 text-slate-800">
          <Trophy className="text-yellow-500 w-5 h-5" /> Faturamento
        </h2>
        <span className="text-[9px] text-slate-400 font-bold uppercase tracking-widest">Períodos de cobrança</span>
      </div>

      {/* PERÍODOS CADASTRADOS — chips inline */}
      {billingPeriods.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-2">
          {billingPeriods.map(p => (
            <div key={p.id} className="flex items-center gap-1.5 bg-slate-50 border rounded-lg px-2.5 py-1 text-[10px] font-bold text-slate-600">
              <span>{getMonthLabel(p.fromMonth)} → {p.toMonth ? getMonthLabel(p.toMonth) : 'em diante'}</span>
              <span className="text-slate-300">|</span>
              <span className="text-yellow-600 font-black">R$ {p.netValue.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
              <span className="text-slate-300">|</span>
              <span className="text-slate-400">{p.machineRate}%</span>
              <button onClick={() => deleteBillingPeriod(p.id)} className="text-slate-300 hover:text-red-400 ml-0.5" title="Excluir">
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* FORMULÁRIO COMPACTO — tudo em uma linha */}
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={newPeriodForm.fromMonth}
          onChange={e => setNewPeriodForm(f => ({ ...f, fromMonth: e.target.value }))}
          className="bg-slate-50 border rounded-lg px-2 py-1.5 font-bold text-xs outline-none focus:ring-1 focus:ring-yellow-500 text-slate-600"
        >
          <option value="">De...</option>
          {formMonthOptions.map(m => <option key={m} value={m}>{getMonthLabel(m)}</option>)}
        </select>
        <select
          value={newPeriodForm.toMonth}
          onChange={e => setNewPeriodForm(f => ({ ...f, toMonth: e.target.value }))}
          className="bg-slate-50 border rounded-lg px-2 py-1.5 font-bold text-xs outline-none focus:ring-1 focus:ring-yellow-500 text-slate-600"
        >
          <option value="">Até...</option>
          {formMonthOptions.map(m => <option key={m} value={m}>{getMonthLabel(m)}</option>)}
        </select>
        <input
          type="number"
          value={newPeriodForm.grossValue}
          onChange={e => setNewPeriodForm(f => ({ ...f, grossValue: e.target.value }))}
          placeholder="Valor bruto"
          className="bg-slate-50 border rounded-lg px-2 py-1.5 font-bold text-xs outline-none focus:ring-1 focus:ring-yellow-500 w-28"
          step="0.01"
        />
        <input
          type="number"
          value={newPeriodForm.machineRate}
          onChange={e => setNewPeriodForm(f => ({ ...f, machineRate: e.target.value }))}
          placeholder="Taxa %"
          className="bg-slate-50 border rounded-lg px-2 py-1.5 font-bold text-xs outline-none focus:ring-1 focus:ring-yellow-500 w-20"
          step="0.01" min="0" max="100"
        />
        {newPeriodForm.grossValue && newPeriodForm.machineRate && (
          <span className="text-xs font-black text-yellow-600 bg-yellow-50 border border-yellow-200 rounded-lg px-2 py-1.5">
            = R$ {(parseFloat(newPeriodForm.grossValue) * (1 - parseFloat(newPeriodForm.machineRate) / 100)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
        )}
        <button
          onClick={saveBillingPeriod}
          disabled={savingPeriod || !newPeriodForm.fromMonth || !newPeriodForm.grossValue || !newPeriodForm.machineRate}
          className="bg-yellow-500 hover:bg-yellow-600 disabled:opacity-40 text-white font-black text-[10px] uppercase tracking-widest px-3 py-1.5 rounded-lg transition-all"
        >
          {savingPeriod ? '...' : 'Salvar'}
        </button>
      </div>
    </div>

    {/* RESUMO FINANCEIRO */}
    {(() => {
      const getRelevantMonth = (c: Client) => {
        const totalMeetings = 5 + (c.extraMeetings ?? 0);
        const cycleMonths = getNextMonths(c.startMonthYear, totalMeetings);
        const isInactive = isClientInactive(c);
        const closedAtDate = c.closedAt ? new Date(c.closedAt + 'T12:00:00') : null;
        const closedMonth = closedAtDate ? toMonthKey(closedAtDate) : null;
        return isInactive && closedMonth ? closedMonth : cycleMonths[4];
      };
      const totalBruto = Object.values(billingData.totals).reduce((a, b) => a + b, 0);
      const totalDefaulted = clients.reduce((sum, c) => {
        const m = getRelevantMonth(c);
        if (!m || getBillingStatus(c.id, m) !== 'DEFAULTED') return sum;
        return sum + (billingData.billingByMonth[m]?.find(b => b.clientId === c.id)?.amount || 0);
      }, 0);
      const totalPending = clients.reduce((sum, c) => {
        const m = getRelevantMonth(c);
        if (!m || getBillingStatus(c.id, m) !== 'PENDING') return sum;
        return sum + (billingData.billingByMonth[m]?.find(b => b.clientId === c.id)?.amount || 0);
      }, 0);
      const totalPaid = clients.reduce((sum, c) => {
        const m = getRelevantMonth(c);
        if (!m || getBillingStatus(c.id, m) !== 'PAID') return sum;
        return sum + (billingData.billingByMonth[m]?.find(b => b.clientId === c.id)?.amount || 0);
      }, 0);
      const fmt = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-white p-6 rounded-2xl border shadow-sm">
            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">A Receber (Total)</p>
            <p className="text-3xl font-black text-slate-800">R$ {fmt(totalBruto - totalDefaulted)}</p>
            {totalDefaulted > 0 && (
              <p className="text-[10px] font-bold text-red-400 mt-1 flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-red-400 inline-block flex-shrink-0" />
                Inadimplência: − R$ {fmt(totalDefaulted)}
              </p>
            )}
          </div>
          <div className="bg-white p-6 rounded-2xl border shadow-sm">
            <p className="text-[10px] font-black text-red-500 uppercase tracking-widest mb-2">Pendente de Cobrar</p>
            <p className="text-3xl font-black text-red-600">R$ {fmt(totalPending)}</p>
          </div>
          <div className="bg-white p-6 rounded-2xl border shadow-sm">
            <p className="text-[10px] font-black text-green-600 uppercase tracking-widest mb-2">Já Recebido</p>
            <p className="text-3xl font-black text-green-600">R$ {fmt(totalPaid)}</p>
          </div>
        </div>
      );
    })()}

    {/* TABELA GRID COMPACTA */}
    <div className="bg-white border rounded-2xl shadow-xl overflow-hidden">
      <div className="p-4 border-b bg-slate-50 flex items-center justify-between">
        <h3 className="font-bold text-slate-800 uppercase text-xs tracking-widest">Faturamento Mensal — Grid Fixo</h3>
      </div>

      <div className="overflow-auto max-h-[75vh]">
        {(() => {
          /**
           * O mês em foco: o que o usuário escolheu nas setas ou, enquanto
           * ele não escolheu nada, o mês corrente. A lista de meses começa
           * em janeiro/2026 (primeiro cliente), então sem isto a tela abria
           * oito meses antes do número que interessa.
           *
           * Se o mês de hoje não estiver na lista — só aconteceria se o
           * faturamento terminasse no passado — cai no último, que é o mais
           * próximo do presente.
           */
          const hoje = new Date();
          const chaveHoje = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}`;
          const indiceHoje = billingData.months.indexOf(chaveHoje);
          const mesEmFoco = billingMonthIndex
            ?? (indiceHoje >= 0 ? indiceHoje : Math.max(0, billingData.months.length - 1));
          const ultimo = billingData.months.length - 1;

          /**
           * A JANELA DO COMPUTADOR — 12 meses a partir do mês atual.
           *
           * Antes a grade desenhava TODOS os meses lado a lado, do mais
           * antigo com cobrança (janeiro/26) até um ano à frente. Para
           * chegar no mês de hoje era meia tela de rolagem horizontal
           * toda vez que a aba abria.
           *
           * O começo não é fixo: é o índice do mês corrente, calculado a
           * cada abertura. Quando virar janeiro, a tela abre em janeiro
           * sem ninguém mexer em nada — que é o que importa daqui a duas
           * semanas.
           *
           * Se o faturamento tiver menos de 12 meses de vida, encosta no
           * começo em vez de deixar coluna vazia à direita.
           */
          const MESES_NA_JANELA = 12;
          const ultimoComeco = Math.max(0, billingData.months.length - MESES_NA_JANELA);
          const comecoPadrao = Math.min(indiceHoje >= 0 ? indiceHoje : 0, ultimoComeco);
          const janelaInicio = Math.max(0, Math.min(billingWindowStart ?? comecoPadrao, ultimoComeco));
          const janelaFim = Math.min(janelaInicio + MESES_NA_JANELA, billingData.months.length);
          const andarJanela = (passo: number) => setBillingWindowStart(
            Math.max(0, Math.min(janelaInicio + passo, ultimoComeco))
          );
          const rotuloJanela = billingData.months.length
            ? `${getMonthLabel(billingData.months[janelaInicio] ?? '')} — ${getMonthLabel(billingData.months[janelaFim - 1] ?? '')}`
            : '';

          return (
        <>
        {/* Setas de mes — so no celular. */}
        <div className="lg:hidden flex items-center justify-between px-4 py-3 border-b bg-slate-50">
          <button
            onClick={() => setBillingMonthIndex(Math.max(0, mesEmFoco - 1))}
            disabled={mesEmFoco === 0}
            className="px-3 py-2 rounded-lg bg-white border text-slate-600 text-xs font-black disabled:opacity-30"
          >
            &lsaquo; Anterior
          </button>
          <span className="text-xs font-black uppercase tracking-widest text-slate-600">
            {getMonthLabel(billingData.months[mesEmFoco] ?? '')}
          </span>
          <button
            onClick={() => setBillingMonthIndex(Math.min(ultimo, mesEmFoco + 1))}
            disabled={mesEmFoco >= ultimo}
            className="px-3 py-2 rounded-lg bg-white border text-slate-600 text-xs font-black disabled:opacity-30"
          >
            Proximo &rsaquo;
          </button>
        </div>

        {/* Setas de ano/mês — só no computador. */}
        <div className="hidden lg:flex items-center justify-between px-6 py-3 border-b bg-slate-50">
          <div className="flex items-center gap-2">
            <button
              onClick={() => andarJanela(-12)}
              disabled={janelaInicio === 0}
              className="px-3 py-2 rounded-lg bg-white border text-slate-600 text-xs font-black disabled:opacity-30 hover:bg-slate-100 transition-colors"
              title="Voltar um ano"
            >
              &laquo; Ano
            </button>
            <button
              onClick={() => andarJanela(-1)}
              disabled={janelaInicio === 0}
              className="px-3 py-2 rounded-lg bg-white border text-slate-600 text-xs font-black disabled:opacity-30 hover:bg-slate-100 transition-colors"
              title="Voltar um mês"
            >
              &lsaquo; Mês
            </button>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs font-black uppercase tracking-widest text-slate-600">{rotuloJanela}</span>
            {/* Só aparece quando saiu do lugar — senão é botão que não faz nada. */}
            {billingWindowStart !== null && billingWindowStart !== comecoPadrao && (
              <button
                onClick={() => setBillingWindowStart(null)}
                className="px-3 py-1.5 rounded-lg bg-yellow-50 text-yellow-700 text-[10px] font-black uppercase tracking-widest hover:bg-yellow-100 transition-colors"
                title="Voltar para o mês atual"
              >
                Hoje
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => andarJanela(1)}
              disabled={janelaInicio >= ultimoComeco}
              className="px-3 py-2 rounded-lg bg-white border text-slate-600 text-xs font-black disabled:opacity-30 hover:bg-slate-100 transition-colors"
              title="Avançar um mês"
            >
              Mês &rsaquo;
            </button>
            <button
              onClick={() => andarJanela(12)}
              disabled={janelaInicio >= ultimoComeco}
              className="px-3 py-2 rounded-lg bg-white border text-slate-600 text-xs font-black disabled:opacity-30 hover:bg-slate-100 transition-colors"
              title="Avançar um ano"
            >
              Ano &raquo;
            </button>
          </div>
        </div>

        <div className="flex flex-col lg:inline-flex lg:flex-row gap-4 p-4 lg:p-6 min-w-full">

          {billingData.months.map((month, monthIdx) => {
            // No celular, so o mes escolhido nas setas acima.
            const escondidoNoCelular = monthIdx !== mesEmFoco;
            // No computador, so os 12 meses da janela.
            const foraDaJanela = monthIdx < janelaInicio || monthIdx >= janelaFim;
            const clientsThisMonth = billingData.billingByMonth[month] || [];
            const total = billingData.totals[month] || 0;
            // meio-dia local evita voltar para o mês anterior no fuso do Brasil (UTC-3)
            const monthLabel = new Date(month + '-01T12:00:00').toLocaleDateString('pt-BR', { month: 'long', year: '2-digit' }).toUpperCase();
            
            return (
              <div
                key={month}
                className={`flex-col gap-1.5 lg:gap-2 w-full lg:w-auto lg:min-w-[220px] rounded-xl transition-all ${escondidoNoCelular ? 'hidden' : 'flex'} ${foraDaJanela ? 'lg:hidden' : 'lg:flex'} ${dragOverMonth === month && draggingClientId ? 'ring-2 ring-yellow-400 bg-yellow-50/30' : ''}`}
                onDragOver={(e) => { e.preventDefault(); setDragOverMonth(month); }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOverMonth(null); }}
                onDrop={async (e) => {
                  e.preventDefault();
                  const clientId = draggingClientId;
                  setDraggingClientId(null);
                  setDragOverMonth(null);
                  if (!clientId) return;
                  const prev = clients.find(c => c.id === clientId)?.billingMonthOverride;
                  // otimista: atualiza na hora
                  setClients(cs => cs.map(c => c.id === clientId ? { ...c, billingMonthOverride: month } : c));
                  // persiste no Supabase
                  const { error } = await supabase
                    .from('clients')
                    .update({ billing_month_override: month })
                    .eq('id', clientId);
                  if (error) {
                    // rollback + aviso
                    setClients(cs => cs.map(c => c.id === clientId ? { ...c, billingMonthOverride: prev } : c));
                    alert(`Não consegui salvar o deslocamento: ${error.message}`);
                  }
                }}
              >
                {/* HEADER DO MÊS */}
                <div className="bg-gradient-to-r from-yellow-400 to-yellow-500 text-white px-4 py-3 rounded-xl font-black text-center text-sm shadow-md">
                  {monthLabel}
                </div>

                {/* TOTAL DO MÊS — NO TOPO */}
                <div className="bg-yellow-100 rounded-lg px-3 py-2 text-center border-2 border-yellow-300 shadow-sm">
                  <p className="text-[9px] font-black text-yellow-700 uppercase">Total</p>
                  <p className="text-sm font-black text-yellow-600">
                    R$ {total.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </p>
                </div>

                {/* CLIENTES DO MÊS (GRID FIXO) */}
                <div className="space-y-2">
                  {Array.from({ length: billingData.maxClientsInMonth }).map((_, idx) => {
                    const item = clientsThisMonth[idx];
                    
                    if (!item) {
                      return (
                        <div
                          key={`empty-${idx}`}
                          className="bg-slate-50 border-2 border-dashed border-slate-200 rounded-lg px-3 py-2 h-16 flex items-center justify-center text-slate-300"
                        >
                          —
                        </div>
                      );
                    }

                    const client = clients.find(c => c.id === item.clientId);
                    if (!client) return null;

                    const isInactive = isClientInactive(client);
                    const closedAtDate = client.closedAt ? new Date(client.closedAt + 'T12:00:00') : null;
                    const closedMonth = closedAtDate ? toMonthKey(closedAtDate) : null;
                    const isPaymentMonth = isInactive && closedMonth === month;
                    const paymentStatus = getBillingStatus(client.id, month);

                    return (
                      <div
                        key={item.clientId}
                        draggable={true}
                        onDragStart={() => setDraggingClientId(item.clientId)}
                        onDragEnd={() => { setDraggingClientId(null); setDragOverMonth(null); }}
                        className={`rounded-lg px-3 py-1.5 lg:py-2 border-2 transition-all ${
                          paymentStatus === 'PAID'
                            ? 'bg-green-50 border-green-300 shadow-sm'
                            : paymentStatus === 'DEFAULTED'
                            ? 'bg-red-50 border-red-200 shadow-sm'
                            : 'bg-white border-slate-200'
                        } cursor-grab active:cursor-grabbing select-none ${draggingClientId === item.clientId ? 'opacity-40' : ''}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex-1 min-w-0">
                            <p className={`text-xs font-black truncate ${paymentStatus === 'DEFAULTED' ? 'text-red-400 line-through' : 'text-slate-700'}`}>
                              R$ {item.amount.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </p>
                            <p className="text-[10px] font-bold text-slate-600 truncate mt-0.5">
                              {client.name}
                            </p>
                            <p className="text-[9px] font-black text-yellow-600 mt-0.5">
                              Receb. {String(item.paymentDay).padStart(2, '0')}/{month.split('-')[1]}/{month.split('-')[0]}
                            </p>
                            {client.contractGrossValue && (
                              <p className="text-[8px] text-slate-400 font-bold">
                                Contrato: R$ {client.contractGrossValue.toLocaleString('pt-BR')} • {client.contractMachineRate}% taxa
                              </p>
                            )}
                            {item.isProportional && (
                              <span className="text-[8px] font-black bg-orange-100 text-orange-600 px-1.5 py-0.5 rounded inline-block mt-1 uppercase">
                                Prop.
                              </span>
                            )}
                          </div>

                          <div className="flex flex-col gap-1 flex-shrink-0">
                            {/* Bolinha verde — pago */}
                            <button
                              onClick={() => updateClientBillingStatus(client.id, paymentStatus === 'PAID' ? 'PENDING' : 'PAID', month)}
                              className={`w-5 h-5 rounded-full transition-all border-2 ${
                                paymentStatus === 'PAID'
                                  ? 'bg-green-500 border-green-600 shadow-sm'
                                  : 'bg-white border-slate-300 hover:border-green-400'
                              }`}
                              title={paymentStatus === 'PAID' ? 'Pago ✓ (clique para desmarcar)' : 'Marcar como pago'}
                            />
                            {/* Bolinha vermelha — inadimplente */}
                            <button
                              onClick={() => updateClientBillingStatus(client.id, paymentStatus === 'DEFAULTED' ? 'PENDING' : 'DEFAULTED', month)}
                              className={`w-5 h-5 rounded-full transition-all border-2 ${
                                paymentStatus === 'DEFAULTED'
                                  ? 'bg-red-500 border-red-600 shadow-sm'
                                  : 'bg-white border-slate-200 hover:border-red-400'
                              }`}
                              title={paymentStatus === 'DEFAULTED' ? 'Inadimplente (clique para desmarcar)' : 'Marcar como inadimplente'}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

        </div>
        </>
          );
        })()}
      </div>
    </div>

  </div>
)} 
        
        {/* ===== ABA: RELATÓRIOS ===== */}
       {activeTab === 'reports' && (
  <div className="space-y-8 animate-in fade-in slide-in-from-bottom-2 duration-500">
    <div className="bg-white p-8 rounded-3xl border border-slate-200 shadow-sm space-y-8">

      {/* CABEÇALHO + SELETOR DE ANO */}
      <div className="flex flex-wrap items-center justify-between gap-6">
        <div>
          <h2 className="text-2xl font-black text-slate-800 flex items-center gap-3">
            <Trophy className="text-yellow-500 w-7 h-7" /> Clientes por Mês de Entrada
          </h2>
          <p className="text-slate-500 font-medium">
            Todos os clientes que iniciaram a consultoria em {reportYear} (ativos + encerrados)
          </p>
        </div>

        {/* Seletor de ano */}
        <div className="flex items-center gap-3 bg-slate-100 p-2 rounded-xl">
          <button
            onClick={() => setReportYear(y => y - 1)}
            className="p-2 hover:bg-white rounded-lg transition-all shadow-sm"
          >
            <ChevronLeft className="w-5 h-5 text-slate-600" />
          </button>
          <span className="text-2xl font-black text-slate-800 min-w-[80px] text-center">
            {reportYear}
          </span>
          <button
            onClick={() => setReportYear(y => y + 1)}
            className="p-2 hover:bg-white rounded-lg transition-all shadow-sm"
          >
            <ChevronRight className="w-5 h-5 text-slate-600" />
          </button>
        </div>

        {/* Total do ano */}
        <div className="p-4 bg-yellow-50 rounded-2xl border border-yellow-200 text-center min-w-[150px]">
          <p className="text-[10px] font-black text-yellow-700 uppercase tracking-widest leading-none mb-1">
            Total {reportYear}
          </p>
          <p className="text-3xl font-black text-yellow-600">
            {reportData.reduce((a, b) => a + b.count, 0)}
          </p>
        </div>
      </div>

      {/* GRÁFICO DE BARRAS */}
      <div className="overflow-x-auto pb-4">
        <div className="relative h-80 min-w-[700px] pt-10 px-4">

          {/* Linha de base */}
          <div className="absolute left-4 right-4 bottom-12 h-px bg-slate-200" />

          {/* Barras */}
          <div className="absolute inset-x-4 top-10 bottom-12 flex items-end justify-between gap-3 bg-slate-50/50 rounded-xl p-2">
            {reportData.map((data, idx) => {
              const max = Math.max(...reportData.map(d => d.count), 1);
              const heightPercent = max > 0 ? (data.count / max) * 100 : 0;
              const isCurrentMonth =
                reportYear === new Date().getFullYear() &&
                idx === new Date().getMonth();

              return (
                <div
                  key={idx}
                  className="group relative flex flex-col items-center flex-1"
                >
                  {/* Tooltip hover */}
                  <div className="absolute -top-8 opacity-0 group-hover:opacity-100 transition-all bg-slate-800 text-white text-[10px] font-black px-2 py-1 rounded shadow-lg whitespace-nowrap z-10">
                    {data.count} {data.count === 1 ? 'cliente' : 'clientes'}
                  </div>

                  {/* Número em cima da barra */}
                  {data.count > 0 && (
                    <span
                      className="absolute font-black text-xs text-slate-600"
                      style={{ bottom: `calc(${heightPercent}% + 6px)` }}
                    >
                      {data.count}
                    </span>
                  )}

                  {/* Barra */}
                  {data.count > 0 ? (
                    <div
                      style={{ height: `${heightPercent}%`, minHeight: '8px' }}
                      className={`w-full rounded-t-xl transition-all duration-700 ${
                        isCurrentMonth
                          ? 'bg-gradient-to-t from-yellow-600 to-amber-400 shadow-lg shadow-yellow-500/40 ring-1 ring-yellow-600'
                          : 'bg-gradient-to-t from-slate-700 to-slate-500 group-hover:from-yellow-600 group-hover:to-yellow-400'
                      }`}
                    />
                  ) : (
                    <div className="w-full h-2 rounded-t bg-slate-100" />
                  )}

                  {/* Label do mês */}
                  <div className="absolute top-[105%] flex flex-col items-center">
                    <span className={`text-[10px] font-black uppercase tracking-tighter ${
                      isCurrentMonth ? 'text-yellow-600' : 'text-slate-400'
                    }`}>
                      {data.shortLabel}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* GRADE RESUMO — 12 cards com contagem por mês */}
      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-3 pt-4 border-t">
        {reportData.map((data, idx) => {
          const isCurrentMonth =
            reportYear === new Date().getFullYear() &&
            idx === new Date().getMonth();
          return (
            <div
              key={idx}
              className={`p-3 rounded-xl text-center border transition-all ${
                isCurrentMonth
                  ? 'bg-yellow-500 border-yellow-600 shadow-md'
                  : data.count > 0
                  ? 'bg-yellow-50 border-yellow-200'
                  : 'bg-slate-50 border-slate-100'
              }`}
            >
              <p className={`text-[9px] font-black uppercase ${
                isCurrentMonth ? 'text-yellow-100' : 'text-slate-400'
              }`}>
                {data.shortLabel}
              </p>
              <p className={`text-xl font-black ${
                isCurrentMonth
                  ? 'text-white'
                  : data.count > 0
                  ? 'text-yellow-600'
                  : 'text-slate-300'
              }`}>
                {data.count}
              </p>
            </div>
          );
        })}
      </div>

      {/* BREAKDOWN CANCELAMENTOS */}
      {(() => {
        const yearClients = clients.filter(c => c.startMonthYear.startsWith(String(reportYear)));
        const ativos = yearClients.filter(c => !isClientInactive(c)).length;
        const natural = yearClients.filter(c =>
          Object.values(c.statusByMonth).some(s => s.status === MeetingStatus.CLOSED_CONTRACT)
        ).length;
        const antecipado = yearClients.filter(c =>
          Object.values(c.statusByMonth).some(s => s.status === MeetingStatus.CANCELLED_EARLY)
        ).length;
        const total = yearClients.length;
        const taxaCancelamento = total > 0 ? Math.round((antecipado / total) * 100) : 0;
        return (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-2">
            <div className="p-4 bg-green-50 rounded-2xl border border-green-200 text-center">
              <p className="text-[9px] font-black text-green-600 uppercase tracking-widest mb-1">Ativos</p>
              <p className="text-2xl font-black text-green-700">{ativos}</p>
            </div>
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 text-center">
              <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1">Finalizado</p>
              <p className="text-2xl font-black text-slate-700">{natural}</p>
            </div>
            <div className="p-4 bg-red-50 rounded-2xl border border-red-200 text-center">
              <p className="text-[9px] font-black text-red-500 uppercase tracking-widest mb-1">Cancelado Antecip.</p>
              <p className="text-2xl font-black text-red-600">{antecipado}</p>
            </div>
            <div className="p-4 bg-orange-50 rounded-2xl border border-orange-200 text-center">
              <p className="text-[9px] font-black text-orange-600 uppercase tracking-widest mb-1">Taxa Cancelamento</p>
              <p className="text-2xl font-black text-orange-700">{taxaCancelamento}%</p>
            </div>
          </div>
        );
      })()}
    </div>
  </div>
)}
        {/* ===== ABA: USUÁRIOS ===== */}
        {activeTab === 'users' && (
          <div className="bg-white p-6 rounded-2xl border shadow-sm animate-in fade-in">
            <h2 className="text-xl font-black mb-8 flex items-center gap-3 text-slate-800">
              <UserCog className="text-yellow-500 w-7 h-7" /> Gestão de Usuários
            </h2>
            {loadingUsers ? (
              <p className="text-slate-400 font-bold text-center py-8">Carregando usuários...</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {users.map(u => (
                  <div key={u.id} className="flex items-center justify-between p-5 bg-slate-50 rounded-2xl border hover:border-yellow-200 transition-all">
                    <div className="flex items-center gap-4">
                      <div className="w-12 h-12 bg-slate-800 text-white rounded-xl flex items-center justify-center font-black text-lg shadow-sm">{u.name.charAt(0).toUpperCase()}</div>
                      <div>
                        <p className="font-bold text-slate-800 uppercase text-sm">{u.name}</p>
                        <p className="text-xs text-slate-400 font-medium">{u.email}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="flex items-center gap-2">
                        <label className="text-sm font-medium text-slate-600">Ativo:</label>
                        <input type="checkbox" checked={u.active ?? true} onChange={async e => {
                          const { error } = await supabase.from('profiles').update({ active: e.target.checked }).eq('id', u.id);
                          if (!error) setUsers(prev => prev.map(usr => usr.id === u.id ? { ...usr, active: e.target.checked } : usr));
                        }} className="w-4 h-4 accent-yellow-500" />
                      </div>
                      <select value={u.role} onChange={async e => {
                        const { error } = await supabase.from('profiles').update({ role: e.target.value }).eq('id', u.id);
                        if (!error) setUsers(prev => prev.map(usr => usr.id === u.id ? { ...usr, role: e.target.value as UserRole } : usr));
                      }} className="px-3 py-1 text-sm border border-slate-300 rounded-lg bg-white focus:ring-2 focus:ring-yellow-500 outline-none uppercase">
                        <option value={UserRole.ADMIN}>Admin</option>
                        <option value={UserRole.ASSISTANT}>Assistente</option>
                      </select>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ===== ABA: HISTÓRICO ===== */}
        {activeTab === 'history' && (() => {
          const q = historySearch.toLowerCase().trim();
          const finalized = clients
            .filter(c => Object.values(c.statusByMonth).some((s: { status: MeetingStatus }) => s.status === MeetingStatus.CLOSED_CONTRACT))
            .filter(c => !q || c.name.toLowerCase().includes(q))
            .sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''));
          const cancelled = clients
            .filter(c => Object.values(c.statusByMonth).some((s: { status: MeetingStatus }) => s.status === MeetingStatus.CANCELLED_EARLY))
            .filter(c => !q || c.name.toLowerCase().includes(q))
            .sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''));

          const getEndInfo = (c: Client) => {
            if (c.closedAt) {
              const d = new Date(c.closedAt + 'T12:00:00');
              return { month: toMonthKey(d), date: d.toLocaleDateString('pt-BR') };
            }
            const entry = (Object.entries(c.statusByMonth) as Array<[string, { status: MeetingStatus }]>).find(
              ([, v]) => v.status === MeetingStatus.CANCELLED_EARLY || v.status === MeetingStatus.CLOSED_CONTRACT
            );
            return { month: entry?.[0] ?? null, date: null };
          };

          const statusStyle = (s: MeetingStatus) => {
            switch (s) {
              case MeetingStatus.DONE: return 'bg-green-100 text-green-700';
              case MeetingStatus.NOT_DONE: return 'bg-red-100 text-red-600';
              case MeetingStatus.RESCHEDULED: return 'bg-blue-100 text-blue-600';
              case MeetingStatus.CANCELLED_EARLY: return 'bg-red-200 text-red-800';
              case MeetingStatus.CLOSED_CONTRACT: return 'bg-slate-100 text-slate-500';
              default: return 'bg-slate-50 text-slate-300';
            }
          };
          const statusText = (s: MeetingStatus) => {
            switch (s) {
              case MeetingStatus.DONE: return 'Realizada';
              case MeetingStatus.NOT_DONE: return 'Não Realizada';
              case MeetingStatus.RESCHEDULED: return 'Remarcada';
              case MeetingStatus.CANCELLED_EARLY: return 'Cancelado';
              case MeetingStatus.CLOSED_CONTRACT: return 'Finalizado';
              default: return 'Pendente';
            }
          };
          const shortMo = (m: string) => {
            const mo = parseInt(m.split('-')[1]) - 1;
            return ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'][mo];
          };

          const renderCard = (client: Client, accentClass: string) => {
            const totalMeetings = 5 + (client.extraMeetings ?? 0);
            const cycleMonths = getNextMonths(client.startMonthYear, totalMeetings);
            const { month: endMonth, date: endDate } = getEndInfo(client);
            const done = cycleMonths.filter(m => client.statusByMonth[m]?.status === MeetingStatus.DONE).length;
            return (
              <div key={client.id} className={`bg-white rounded-xl border-2 ${accentClass} shadow-sm p-4 flex flex-col gap-3`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <p className="font-black text-sm text-slate-800 uppercase truncate">{client.name}</p>
                    <p className="text-[10px] text-slate-400 font-bold mt-0.5">
                      {getMonthLabel(client.startMonthYear)}
                      {endMonth ? ` → ${getMonthLabel(endMonth)}` : ''}
                      {endDate ? ` · Enc. ${endDate}` : ''}
                    </p>
                  </div>
                  <span className="text-[10px] font-black text-slate-400 flex-shrink-0">{done}/{totalMeetings} reuniões</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {cycleMonths.map((m, i) => {
                    const st = client.statusByMonth[m]?.status ?? MeetingStatus.PENDING;
                    return (
                      <span key={m} className={`text-[9px] font-black px-2 py-1 rounded-lg ${statusStyle(st)}`}>
                        {i + 1}ª · {shortMo(m)}: {statusText(st)}
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          };

          return (
            <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2">
              <div className="bg-white p-6 rounded-2xl border shadow-sm flex flex-col sm:flex-row sm:items-center gap-4">
                <div className="flex-1">
                  <h2 className="text-xl font-black flex items-center gap-3 text-slate-800">
                    <ClipboardCheck className="text-yellow-500 w-7 h-7" /> Histórico de Contratos
                  </h2>
                  <p className="text-xs text-slate-400 font-bold uppercase tracking-widest mt-1">
                    {finalized.length} finalizado{finalized.length !== 1 ? 's' : ''} &bull; {cancelled.length} cancelado{cancelled.length !== 1 ? 's' : ''} antecipadamente
                  </p>
                </div>
                <div className="relative w-full sm:w-64">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
                  <input
                    type="text"
                    placeholder="Buscar por nome..."
                    value={historySearch}
                    onChange={e => setHistorySearch(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 text-sm font-bold border rounded-xl outline-none focus:ring-2 focus:ring-yellow-400 bg-slate-50 text-slate-700 placeholder-slate-300"
                  />
                </div>
              </div>

              <div className="space-y-3">
                <h3 className="text-xs font-black text-slate-700 uppercase tracking-widest flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-green-500" /> Contratos Finalizados ({finalized.length})
                </h3>
                {finalized.length === 0 ? (
                  <div className="bg-white rounded-xl border p-8 text-center text-slate-400 font-bold text-sm">Nenhum contrato finalizado ainda.</div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {finalized.map(c => renderCard(c, 'border-green-200'))}
                  </div>
                )}
              </div>

              <div className="space-y-3">
                <h3 className="text-xs font-black text-slate-700 uppercase tracking-widest flex items-center gap-2">
                  <XCircle className="w-4 h-4 text-red-500" /> Cancelamentos Antecipados ({cancelled.length})
                </h3>
                {cancelled.length === 0 ? (
                  <div className="bg-white rounded-xl border p-8 text-center text-slate-400 font-bold text-sm">Nenhum cancelamento antecipado.</div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {cancelled.map(c => renderCard(c, 'border-red-200'))}
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {/* ===== ABA: CONCILIAÇÃO (eAgenda) ===== */}
        {/* ===== ABA: AGENDA (sistema de agendamento próprio) ===== */}
        {activeTab === 'scheduling' && (
          <SchedulingTab clients={clients} role={currentUser.role} initialDay={initialDay} />
        )}

        {activeTab === 'conciliation' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div>
                <h2 className="text-2xl font-black text-slate-800 flex items-center gap-2">
                  <CalendarClock className="w-6 h-6 text-yellow-500" />
                  Conciliação de agendamentos
                </h2>
                <p className="text-sm text-slate-500 mt-1">
                  Seus clientes ativos cruzados com as reuniões marcadas. Quem agenda pelo
                  link entra sozinho; aqui você confere e acerta o que ficou de fora.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {/*
                  O botão "Importar do eAgenda" saiu daqui em 15/12/2026.

                  O eAgenda não recebe mais agendamento: nenhum cliente tem
                  o link dele. A importação era de uso único, para acertar a
                  base na migração, e já fez o que tinha que fazer. Deixar
                  um botão que puxa de uma agenda morta é convite a
                  reimportar lixo antigo por engano.

                  A FUNÇÃO continua existindo (runImport) e os dados antigos
                  do eAgenda continuam sendo lidos: eles ainda sustentam
                  reuniões passadas e a checagem de horário ocupado. O que
                  saiu foi só a porta na tela.
                */}
                <button
                  onClick={loadBoard}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 text-sm font-semibold transition-colors"
                >
                  <RefreshCw className={`w-4 h-4 ${loadingBoard ? 'animate-spin' : ''}`} />
                  Atualizar
                </button>
              </div>
            </div>

            {/* Resumo + filtros */}
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div className="flex items-center gap-2 text-sm">
                <span className="px-3 py-1 rounded-full bg-green-100 text-green-700 font-bold">{conciliationStats.done} conciliados</span>
                <span className="px-3 py-1 rounded-full bg-yellow-100 text-yellow-700 font-bold">{conciliationStats.pending} sem agendamento</span>
                <span className="px-3 py-1 rounded-full bg-slate-100 text-slate-600 font-semibold">{conciliationStats.total} ativos</span>
                {/*
                  Só aparece quando há o que resolver. Chip que vive na
                  tela com zero vira paisagem; este acende e some.
                */}
                {agendamentosSemFicha > 0 && (
                  <button
                    onClick={() => setConciliationFilter(conciliationFilter === 'noclient' ? 'all' : 'noclient')}
                    className={`px-3 py-1 rounded-full font-bold transition-colors ${
                      conciliationFilter === 'noclient'
                        ? 'bg-red-500 text-white'
                        : 'bg-red-100 text-red-700 hover:bg-red-200'
                    }`}
                    title="Ver quem agendou sem ter ficha no sistema"
                  >
                    ⚠ {agendamentosSemFicha} agendamento(s) sem ficha
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <div className="flex rounded-lg border border-slate-200 overflow-hidden text-xs font-semibold">
                  {([['all','Todos'],['pending','Sem agendamento'],['done','Conciliados']] as const).map(([val, label]) => (
                    <button
                      key={val}
                      onClick={() => setConciliationFilter(val)}
                      className={`px-3 py-2 transition-colors ${conciliationFilter === val ? 'bg-yellow-500 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    value={conciliationSearch}
                    onChange={e => setConciliationSearch(e.target.value)}
                    placeholder="Buscar cliente…"
                    className="pl-9 pr-3 py-2 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-yellow-400"
                  />
                </div>
              </div>
            </div>

            {/*
              QUEM AGENDOU SEM TER FICHA.

              A ficha só nasce quando o contrato é assinado — o D4Sign é
              quem cria. Então esta lista é, na prática, a lista de quem
              marcou reunião e ainda NÃO assinou o contrato. Era um número
              vermelho sem nomes: dizia que havia problema e não dizia com
              quem, então não dava para correr atrás de ninguém.
            */}
            {conciliationFilter === 'noclient' && (
              <div className="bg-white rounded-xl border border-red-200 overflow-hidden">
                <div className="px-4 py-3 bg-red-50 border-b border-red-200">
                  <p className="text-[11px] font-black uppercase tracking-widest text-red-700">
                    Agendou e não tem ficha ({agendamentosSemFichaLista.length})
                  </p>
                  <p className="text-xs text-red-600/80 mt-0.5">
                    A ficha nasce na assinatura do contrato. Quem está aqui marcou reunião e,
                    quase sempre, ainda não assinou — é a lista de quem cobrar.
                  </p>
                </div>

                {agendamentosSemFichaLista.length === 0 ? (
                  <div className="text-center py-12 text-slate-400 text-sm">Ninguém nessa situação agora 🎉</div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {agendamentosSemFichaLista.map(item => {
                      const digitos = (item.telefone ?? '').replace(/\D/g, '');
                      const whats = digitos.length >= 10
                        ? `https://wa.me/${digitos.startsWith('55') ? digitos : `55${digitos}`}`
                        : null;
                      const quando = new Date(item.quando);
                      return (
                        <div key={item.chave} className="px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-slate-800">{item.nome}</p>
                            <p className="text-xs text-slate-400">
                              {item.telefone || 'sem telefone'}
                              {item.email ? ` · ${item.email}` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-3">
                            <div className="text-right">
                              <p className="text-sm font-black text-slate-700">
                                {quando.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}
                                {' · '}
                                {quando.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })}
                              </p>
                              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{item.origem}</p>
                            </div>
                            {whats && (
                              <a
                                href={whats}
                                target="_blank"
                                rel="noreferrer"
                                className="px-3 py-1.5 rounded-lg bg-green-50 text-green-700 border border-green-200 text-[11px] font-black uppercase tracking-widest hover:bg-green-100 transition-colors"
                              >
                                WhatsApp
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <p className="px-4 py-3 text-xs text-slate-400 border-t border-slate-100">
                  Se alguém daqui já é cliente seu e só não foi reconhecido, use o filtro
                  <b> Sem agendamento</b> e ligue o agendamento à ficha dele por lá.
                </p>
              </div>
            )}

            {/* Placar: SISTEMA (ativos) × agendamentos */}
            <div className={`bg-white rounded-xl border border-slate-200 overflow-hidden ${conciliationFilter === 'noclient' ? 'hidden' : ''}`}>
              <div className="grid grid-cols-2 bg-slate-50 border-b border-slate-200 text-[11px] font-black uppercase tracking-widest text-slate-500">
                <div className="px-4 py-3 border-r border-slate-200 bg-yellow-50">Sistema ({conciliationStats.total} ativos)</div>
                <div className="px-4 py-3">Agendamento</div>
              </div>

              {loadingBoard && boardBookings.length === 0 ? (
                <div className="text-center py-16 text-slate-400 text-sm">Carregando…</div>
              ) : conciliationRows.length === 0 ? (
                <div className="text-center py-16 text-slate-400 text-sm">Nenhum cliente ativo encontrado.</div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {conciliationRows.map(({ client, booking, agendado, origem }) => {
                    const isEditing = editingBooking === client.id;
                    const selectedId = conciliationSelections[client.id] ?? client.id;
                    const busy = booking ? processingBooking === booking.appointmentKey : false;
                    // A data vem do eAgenda ou do nosso sistema — o que
                    // importa para quem confere é que ele já agendou.
                    const dateLabel = agendado
                      ? new Date(agendado).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
                      : null;
                    const horaLabel = agendado
                      ? new Date(agendado).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
                      : null;
                    return (
                      <div key={client.id} className="grid grid-cols-2">
                        {/* Lado SISTEMA */}
                        <div className={`px-4 py-3 border-r border-slate-100 ${agendado ? 'bg-yellow-50/40' : 'bg-yellow-50'}`}>
                          <p className="text-sm font-bold text-slate-800">{client.name}</p>
                          <p className="text-xs text-slate-400">{client.phoneDigits}</p>
                        </div>

                        {/* Lado eAGENDA */}
                        <div className="px-4 py-3">
                          {agendado ? (
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-sm font-bold text-green-600 flex items-center gap-1">
                                  <CheckCircle2 className="w-4 h-4 shrink-0" /> {dateLabel} · {horaLabel}
                                </p>
                                <p className="text-xs text-slate-400 truncate">
                                  {origem === 'sistema' ? (
                                    <span className="text-emerald-600 font-bold">agendou pelo nosso link</span>
                                  ) : (
                                    <>eAgenda · {booking?.attendeeName}</>
                                  )}
                                </p>
                              </div>
                              {/* Só o que veio do eAgenda precisa de correção
                                  manual: o do nosso sistema já nasce ligado
                                  ao cliente certo, não há o que conciliar. */}
                              {!isEditing && origem === 'eagenda' && (
                                <button
                                  onClick={() => { setEditingBooking(client.id); setConciliationSelections(prev => ({ ...prev, [client.id]: client.id })); }}
                                  className="text-xs font-semibold text-slate-400 hover:text-yellow-600 flex items-center gap-1 shrink-0"
                                >
                                  <Pencil className="w-3.5 h-3.5" /> Corrigir
                                </button>
                              )}
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-sm text-slate-300 italic">— sem agendamento —</p>
                              {manualClientId !== client.id && (
                                <button
                                  onClick={() => {
                                    const best = candidatesFor(client)[0];
                                    setManualClientId(client.id);
                                    setConciliationSelections(prev => ({ ...prev, [client.id]: best?.appointmentKey ?? '' }));
                                  }}
                                  className="text-xs font-semibold text-yellow-600 hover:text-yellow-700 flex items-center gap-1 shrink-0"
                                >
                                  <Link2 className="w-3.5 h-3.5" /> Conciliar
                                </button>
                              )}
                            </div>
                          )}

                          {manualClientId === client.id && !agendado && (() => {
                            /**
                             * Lista curta e buscável, no lugar do menu nativo.
                             *
                             * Antes vinha o histórico inteiro do eAgenda: a
                             * mesma pessoa três, quatro vezes, com datas de
                             * meses atrás e sem como digitar para achar. Agora
                             * são só os agendamentos futuros ainda sem dono,
                             * um por pessoa, e o campo filtra enquanto digita.
                             */
                            const termo = normalizeName(conciliationSelections[`busca-${client.id}`] ?? '');
                            const todos = candidatesFor(client);
                            const opts = termo
                              ? todos.filter(c => normalizeName(c.attendeeName ?? '').includes(termo))
                              : todos;
                            const chosenKey = conciliationSelections[client.id] ?? opts[0]?.appointmentKey ?? '';
                            const chosenBusy = processingBooking === chosenKey;
                            return (
                              <div className="mt-2">
                                {todos.length === 0 ? (
                                  <p className="text-xs text-slate-400">Nenhum agendamento sem dono para sugerir — nem no nosso link, nem no eAgenda.</p>
                                ) : (
                                  <div className="space-y-2">
                                    <input
                                      value={conciliationSelections[`busca-${client.id}`] ?? ''}
                                      onChange={e => setConciliationSelections(prev => ({ ...prev, [`busca-${client.id}`]: e.target.value }))}
                                      placeholder="Digite para filtrar…"
                                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-yellow-400"
                                    />

                                    <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
                                      {opts.length === 0 && (
                                        <p className="px-3 py-3 text-xs text-slate-400">Nenhum nome com esse texto.</p>
                                      )}
                                      {opts.map((c, i) => (
                                        <button
                                          key={c.appointmentKey}
                                          onClick={() => setConciliationSelections(prev => ({ ...prev, [client.id]: c.appointmentKey }))}
                                          className={`w-full text-left px-3 py-2 text-sm transition-colors ${
                                            chosenKey === c.appointmentKey ? 'bg-yellow-50 text-yellow-800 font-bold' : 'hover:bg-slate-50 text-slate-600'
                                          }`}
                                        >
                                          {i === 0 && !termo ? '⭐ ' : ''}{c.attendeeName ?? 'Sem nome'}
                                          <span className="text-slate-400"> · {String(c.dayOfMonth).padStart(2, '0')}/{c.monthKey.split('-')[1]}</span>
                                          <span className={`ml-1.5 text-[9px] font-black uppercase tracking-wider ${c.appointmentKey.startsWith(OWN_KEY_PREFIX) ? 'text-emerald-600' : 'text-slate-300'}`}>
                                            {c.appointmentKey.startsWith(OWN_KEY_PREFIX) ? 'nosso link' : 'eAgenda'}
                                          </span>
                                        </button>
                                      ))}
                                    </div>

                                    <div className="flex items-center gap-2 flex-wrap">
                                    <button
                                      disabled={chosenBusy || !chosenKey}
                                      onClick={() => manualConcile(client, chosenKey)}
                                      className="px-3 py-1.5 rounded-lg bg-green-500 hover:bg-green-600 disabled:opacity-40 text-white text-xs font-bold"
                                    >
                                      {chosenBusy ? '…' : 'Vincular'}
                                    </button>
                                    <button
                                      onClick={() => setManualClientId(null)}
                                      className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-500 text-xs font-semibold"
                                    >
                                      Cancelar
                                    </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          {isEditing && booking && (
                            <div className="mt-2 flex items-center gap-2 flex-wrap">
                              <select
                                value={selectedId}
                                onChange={e => setConciliationSelections(prev => ({ ...prev, [client.id]: e.target.value }))}
                                className="flex-1 min-w-[180px] rounded-lg border border-slate-200 px-2 py-1.5 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-yellow-400"
                              >
                                {activeClients.map(c => (
                                  <option key={c.id} value={c.id}>{c.name} ({c.phoneDigits})</option>
                                ))}
                              </select>
                              <button
                                disabled={busy}
                                onClick={() => reassignConciliation(booking, selectedId)}
                                className="px-3 py-1.5 rounded-lg bg-green-500 hover:bg-green-600 disabled:opacity-40 text-white text-xs font-bold"
                              >
                                {busy ? '…' : 'Salvar'}
                              </button>
                              <button
                                onClick={() => setEditingBooking(null)}
                                className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-500 text-xs font-semibold"
                              >
                                Cancelar
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ===== ABA: DUPLICADOS ===== */}
        {/* ===== ABA: PERFIL (celular) =====
            Reúne o que se ajusta uma vez e não se procura todo dia: quem
            está logado, as notificações do aparelho e a saída. A tarja de
            "notificações ativas" vivia fixa no topo da Visão Geral,
            repetindo todo dia algo que já estava resolvido. */}
        {activeTab === 'profile' && (
          <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 lg:hidden">
            <div className="bg-white rounded-2xl border shadow-sm p-5">
              <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-yellow-500 flex items-center justify-center text-white font-black text-xl">
                  {(currentUser.name || currentUser.email || '?').slice(0, 1).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <p className="font-black text-slate-800 truncate">{currentUser.name}</p>
                  <p className="text-xs text-slate-400 truncate">{currentUser.email}</p>
                  <span className="mt-1 inline-block text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">
                    {currentUser.role === UserRole.ADMIN ? 'Administrador' : 'Assistente'}
                  </span>
                </div>
              </div>
            </div>

            <div>
              <p className="px-1 pb-2 text-[10px] font-black uppercase tracking-widest text-slate-400">
                Notificações
              </p>
              <PushSetup userEmail={currentUser?.email} />
            </div>

            <button
              onClick={handleLogout}
              className="w-full py-3.5 rounded-2xl bg-white border text-red-600 font-black text-sm flex items-center justify-center gap-2"
            >
              <LogOut className="w-4 h-4" />
              Sair
            </button>

            <p className="text-center text-[10px] text-slate-300 pt-2">
              RNV Consultoria · agenda.rnvconsultoria.com
            </p>
          </div>
        )}

        {activeTab === 'duplicates' && currentUser.role === UserRole.ADMIN && (
          <div className="space-y-6">
            <div>
              <h2 className="text-2xl font-black text-slate-800 flex items-center gap-2">
                <Users className="w-6 h-6 text-yellow-500" />
                Clientes Duplicados
              </h2>
              <p className="text-sm text-slate-500 mt-1">
                Clientes com o mesmo telefone (duplicata quase certa) ou mesmo nome (confira).
                São <b>dois caminhos</b>: se for a mesma pessoa cadastrada duas vezes, apague o
                registro errado e mantenha o que tem as reuniões certas. Se forem pessoas
                diferentes — ou a mesma cliente que fez <b>dois contratos</b> —, clique em
                <b> “São clientes diferentes”</b>: nada é apagado e o grupo some da lista.
              </p>
            </div>

            {duplicateGroups.total === 0 ? (
              <div className="text-center py-16 bg-white rounded-xl border border-slate-100">
                <CheckCircle2 className="w-10 h-10 text-green-400 mx-auto mb-3" />
                <p className="text-slate-600 font-semibold">Nenhum duplicado encontrado 🎉</p>
              </div>
            ) : (
              <div className="space-y-6">
                {[...duplicateGroups.phoneGroups, ...duplicateGroups.nameGroups].map((group, gi) => (
                  <div key={`${group.reason}-${gi}`} className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                    <div className={`px-4 py-2 text-[11px] font-black uppercase tracking-widest flex items-center justify-between gap-2 ${group.reason === 'phone' ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-600'}`}>
                      <span className="flex items-center gap-2">
                        {group.reason === 'phone'
                          ? <>📞 Mesmo telefone · {group.clients.length} registros</>
                          : <>🔤 Mesmo nome (conferir) · {group.clients.length} registros</>}
                      </span>
                      {/*
                        A saída para quem NÃO é duplicado. Sem ela o único
                        botão da tela era o que apaga, e metade desta lista
                        é gente legítima: cliente que fez dois contratos,
                        homônimos. Nada é apagado aqui.
                      */}
                      <button
                        onClick={() => marcarComoNaoDuplicado(group.clients)}
                        className="shrink-0 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-600 text-[10px] font-black uppercase tracking-widest hover:bg-green-50 hover:text-green-700 hover:border-green-300 transition-colors"
                        title="Conferi: são pessoas (ou contratos) diferentes. Tira da lista sem apagar nada."
                      >
                        ✓ São clientes diferentes
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-100">
                      {group.clients.map(c => {
                        const inactive = isClientInactive(c);
                        const doneCount = Object.values(c.statusByMonth).filter((s: any) => s?.status === MeetingStatus.DONE).length;
                        const hasDate = Object.values(c.statusByMonth).some((s: any) => s?.customDate != null);
                        return (
                          <div key={c.id} className="p-4">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-sm font-bold text-slate-800 truncate">{c.name}</p>
                                <p className="text-xs text-slate-400">{c.phoneDigits}</p>
                              </div>
                              <button
                                onClick={() => deleteClientDuplicado(c)}
                                className="p-2 rounded-lg bg-red-50 text-red-500 hover:bg-red-500 hover:text-white transition-colors shrink-0"
                                title="Apagar este registro (mostra antes o que se perde)"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                            <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] font-bold">
                              <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">Início {getMonthLabel(c.startMonthYear)}</span>
                              <span className={`px-2 py-0.5 rounded-full ${inactive ? 'bg-slate-200 text-slate-600' : 'bg-green-100 text-green-700'}`}>{inactive ? 'Encerrado' : 'Ativo'}</span>
                              <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-600">{doneCount} reunião(ões) feita(s)</span>
                              {hasDate && <span className="px-2 py-0.5 rounded-full bg-yellow-100 text-yellow-700">tem data agendada</span>}
                              {c.contractSigned && <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600">contrato ✓</span>}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
                <p className="text-xs text-slate-400">
                  Dica: geralmente o registro certo é o que tem <b>mais reuniões feitas</b> e/ou <b>data agendada</b>.
                  Apague o outro. Se um agendamento ficar "solto", ele reaparece como candidato na aba Conciliação.
                </p>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Navegação de rodapé — só no celular. */}
      <MobileTabBar
        activeTab={activeTab}
        onChange={(tab: TabId) => setActiveTab(tab)}
        isAdmin={currentUser.role === UserRole.ADMIN}
        pendingConciliation={conciliationStats.pending}
        duplicates={duplicateGroups.total}
      />

      {/* MODAL */}
      {isFormOpen && (
  <ClientForm
    onAdd={async data => { await addClient(data); setIsFormOpen(false); }}
    onUpdate={async (id, data) => { await updateClient(id, data); setIsFormOpen(false); }}
    onClose={() => { setIsFormOpen(false); setEditingClient(null); }}
    clientToEdit={editingClient}
  />
)}

      <footer className="py-8 border-t bg-white mt-auto">
        <p className="text-[10px] text-slate-400 font-black uppercase text-center tracking-[0.3em]">
          RNV Consultoria Financeira &copy; {new Date().getFullYear()}
        </p>
      </footer>
    </div>
  );
};

export default App;
