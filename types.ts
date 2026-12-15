export enum MeetingStatus {
  PENDING = 'PENDING',
  DONE = 'DONE',
  NOT_DONE = 'NOT_DONE',
  RESCHEDULED = 'RESCHEDULED',
  CLOSED_CONTRACT = 'CLOSED_CONTRACT',
  CANCELLED_EARLY = 'CANCELLED_EARLY'
}

export enum UserRole {
  ADMIN = 'ADMIN',
  ASSISTANT = 'ASSISTANT'
}

export interface User {
  id: string;
  name: string;
  email: string;
  password?: string;
  role: UserRole;
  active?: boolean;
}

export interface Client {
  id: string;
  name: string;
  phoneDigits: string;
  startMonthYear: string;
  startDate: number;
  sequenceInMonth: number;
  statusByMonth: Record<string, {
    status: MeetingStatus;
    customDate?: number;
    notified?: boolean;
  }>;
  groupColor: string;
  extraMeetings: number;
  closedAt?: string;
  contractSigned?: boolean;
  email?: string;           // aprendido na assinatura do contrato (D4Sign)
  cpf?: string;             // só dígitos; validado no dígito verificador
  contractSignedAt?: string;
  contractIssue?: string;   // motivo da pendência (ex.: "CPF inválido"); undefined = ok
  contractPdfUrl?: string;  // PDF assinado, baixado do D4Sign pelo d4sign-sync
  contractValue?: number;   // valor líquido fixado na época do contrato (após taxa)
  contractGrossValue?: number; // valor bruto fixado na época do contrato
  contractMachineRate?: number; // taxa fixada na época do contrato
  billingMonthOverride?: string; // mês (YYYY-MM) definido manualmente no faturamento (drag-and-drop)
  /**
   * Dia combinado com o cliente para o pagamento (1 a 31), anotado à mão
   * no card laranja. É lembrete do que foi acertado na conversa — o
   * Faturamento segue calculando a data provável dele por conta própria.
   */
  paymentDay?: number;
}

export interface Reminder {
  clientId: string;
  clientName: string;
  meetingNumber: number;
  date: string;
  status: MeetingStatus;
}

export interface BillingConfig {
  contractValue: number;
  machineRate: number;
}

export interface ClientBilling {
  clientId: string;
  clientName: string;
  billingValue: number;
  paymentStatus: 'PENDING' | 'PAID';
  paymentDate: string;
  amount: number;
  isProportional?: boolean;
}

export interface BillingPeriod {
  id: number;
  fromMonth: string;
  toMonth: string | null;
  grossValue: number;
  machineRate: number;
  netValue: number;
}

// Agendamento recebido do eAgenda, aguardando (ou já feita) conciliação.
export type ConciliationStatus = 'PENDING' | 'MATCHED' | 'IGNORED' | 'CANCELED';

export interface EagendaBooking {
  appointmentKey: string;
  personKey: string | null;
  attendeeName: string | null;
  attendeeEmail: string | null;
  /** E.164 quando veio do eAgenda; vazio nos agendamentos antigos. */
  attendeePhone: string | null;
  startDateTime: string;   // ISO
  monthKey: string;        // "2026-07"
  dayOfMonth: number;      // vira o customDate
  eventStatus: string | null;
  conciliationStatus: ConciliationStatus;
  matchedClientId: string | null;
  createdAt: string;
}

export type ReminderType = '3d' | '7d';

/**
 * O que a função send-reminders registrou ao rodar. É a prova do que o
 * sistema disparou — diferente do que a tela calcula que DEVERIA sair.
 */
export interface ReminderLogEntry {
  clientId: string;
  monthKey: string;
  reminderType: ReminderType;
  status: string;          // sent | failed | skipped
  createdAt: string;       // ISO
  /** Por onde saiu. O de 7 dias vai só por e-mail; o de 3, pelos dois. */
  sentEmail: boolean;
  sentWhatsapp: boolean;
}

/** Marca da assistente: "já conferi este no papo.ai". */
export interface ReminderCheck {
  clientId: string;
  monthKey: string;
  reminderType: ReminderType;
  checkedAt: string;
  note: string | null;
}
