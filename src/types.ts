export type ContractStatus = 'Rascunho' | 'Enviado' | 'Assinado'
export type EventStatus = 'Proposta' | 'Confirmado' | 'Concluído'

export interface Client {
  id: string
  name: string
  document: string
  rg?: string
  address?: string
  email: string
  phone: string
  phoneSecondary?: string
  notes?: string
  createdAt: string
  updatedAt: string
}


export interface MenuChoiceGroup {
  id: string
  label: string
  options: string[]
  required?: boolean
  multiple?: boolean
  maxSelections?: number
  note?: string
}

export interface MenuSection {
  title: string
  items: string[]
  note?: string
}

export interface MaterialContact {
  name?: string
  phone: string
  note?: string
}

export interface MaterialPaymentData {
  pixLabel?: string
  pixKey?: string
  financialEmail?: string
  proofWhatsapp?: string
  proofInstructions?: string[]
}

export interface MenuItem {
  id: string
  name: string
  description: string
  pricePerPerson: number
  /** Valor por pessoa para aumento do pacote comunicado/pago antes do prazo limite. */
  extraGuestAdvancePrice?: number
  /** Valor punitivo por pessoa excedente apurada no dia do evento. */
  extraGuestEventDayPrice?: number
  category: string
  items: string[]
  active?: boolean
  sourceLabel?: string
  unitRestriction?: string
  sections?: MenuSection[]
  includedServices?: string[]
  includedNotes?: string[]
  excludedItems?: string[]
  deliveryInstructions?: string[]
  choiceGroups?: MenuChoiceGroup[]
  cakeFieldLabel?: string
  contractTemplateId?: string
  contacts?: MaterialContact[]
  socials?: string[]
  website?: string
  sourceText?: string
}

export interface ServiceItem {
  id: string
  name: string
  description: string
  price: number
  pricing: 'fixed' | 'person'
  quantity?: number
}

export interface ReceivedPayment {
  id: string
  date: string
  amount: number
  method: string
  reference?: string
  notes?: string
}

export interface EventServiceItem {
  id: string
  serviceId?: string
  name: string
  description: string
  price: number
  quantity: number
  pricing: 'fixed' | 'person'
}

export interface PaymentEntry {
  date: string
  checkNumber: string
  amount: number
}

export interface ContractTemplate {
  id: string
  name: string
  description: string
  sourceLabel: string
  type: 'services' | 'space-rental'
  financialEmail: string
  cancellationSummary: string
  paymentMethods: string[]
  paymentScheduleSlots?: number
  toleranceMinutes?: number
  extraGuestPrice?: number
  overtimePenaltyPercent?: number
  clauses: string[]
  operationalNotes?: string[]
  excludedItems?: string[]
  deliveryInstructions?: string[]
  contacts?: MaterialContact[]
  socials?: string[]
  website?: string
  paymentData?: MaterialPaymentData
  sourceText?: string
}

export interface Signature {
  signerName: string
  signerDocument: string
  signerEmail?: string
  emailCode?: string
  clientTimezone?: string
  emailVerification?: { verified: boolean; method: string; verifiedAt?: string | null }
  documentHash?: string
  signatureImageHash?: string
  verificationCode?: string
  auditSeal?: string
  auditAlgorithm?: string
  receipt?: Record<string, unknown>
  dataUrl?: string
  signedAt: string
  auditHash?: string
  ip?: string
  ipSource?: string
  userAgent?: string
  acceptLanguage?: string
  termsVersion?: string
  signatureType?: string
  evidenceVersion?: number
  method?: string
  accepted?: boolean
}

export type AddendumStatus = 'Rascunho' | 'Enviado' | 'Assinado'

export interface ContractAddendum {
  id: string
  number: string
  title: string
  html: string
  status: AddendumStatus
  createdAt: string
  updatedAt: string
  shareToken?: string
  shareUrl?: string
  sharedAt?: string
  signedAt?: string
  signature?: Signature
  originalContractNumber: string
  originalContractToken?: string
  originalDocumentHash?: string
  originalVerificationCode?: string
}

export interface BuffetEvent {
  id: string
  contractNumber: string
  clientId?: string
  clientName: string
  clientDocument: string
  clientRg?: string
  clientAddress?: string
  clientEmail: string
  clientPhone: string
  clientPhoneSecondary?: string
  venueMode?: 'buffet' | 'offsite' | 'other'
  venueAddress?: string
  eventType: string
  eventDate: string
  startTime: string
  endTime: string
  venue: string
  guests: number
  celebrantName?: string
  celebrantAge?: string
  theme?: string
  fatherName?: string
  motherName?: string
  siblings?: string
  menuId: string
  basePrice?: number
  menuPricePerPerson?: number
  /** Valor congelado no evento para acréscimo de convidados com antecedência. */
  extraGuestAdvancePrice?: number
  /** Valor congelado no evento para convidado excedente no dia da festa. */
  extraGuestEventDayPrice?: number
  /** Prazo, em dias, para usar o valor antecipado. Padrão operacional: 7 dias. */
  extraGuestAdvanceDeadlineDays?: number
  /** Marca que dados operacionais foram alterados depois da assinatura, sem alterar o snapshot assinado. */
  updatedAfterSignatureAt?: string
  menuSelections?: Record<string, string | string[]>
  cakeDescription?: string
  contractTemplateId?: string
  customContractFullHtml?: string
  customContractHtml?: string
  customContractUpdatedAt?: string
  paymentMethod?: string
  paymentSchedule?: PaymentEntry[]
  receivedPayments?: ReceivedPayment[]
  signedEventSnapshot?: Partial<BuffetEvent>
  signedTotal?: number
  signedServices?: ServiceItem[]
  signedMenu?: MenuItem | null
  signedSettings?: BusinessSettings
  signedContractTemplate?: ContractTemplate
  serviceItems?: EventServiceItem[]
  serviceIds: string[]
  notes: string
  discount: number
  deposit: number
  status: EventStatus
  contractStatus: ContractStatus
  createdAt: string
  signature?: Signature
  shareToken?: string
  shareUrl?: string
  sharedAt?: string
  sharedRevision?: string
  quoteToken?: string
  quoteUrl?: string
  quoteSharedAt?: string
  contractArchivedAt?: string
  contractArchivedBy?: string
  contractArchivedReason?: string
  addenda?: ContractAddendum[]
}

export interface BusinessSettings {
  businessName: string
  legalName: string
  document: string
  phone: string
  secondaryPhone?: string
  email: string
  financeEmail?: string
  address: string
  city: string
  website?: string
  instagram?: string
  paymentTerms: string
  cancellationTerms: string
}

export type Section = 'dashboard' | 'events' | 'clients' | 'menus' | 'contracts' | 'receipts' | 'agenda' | 'settings' | 'users' | 'profile' | 'logs'
