import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  CalendarDays, Check, ChevronLeft, ChevronRight, ClipboardSignature, FileSignature,
  LayoutDashboard, Menu as MenuIcon, Plus, Search, Settings, Sparkles, Users,
  UtensilsCrossed, X, Printer, Send, PenLine, Trash2, MoreHorizontal, MapPin,
  Clock3, CalendarCheck, WalletCards, ArrowUpRight, CheckCircle2, CircleDollarSign,
  UserRound, Building2, Phone, Mail, FileText, ChevronDown, Pencil, Bold, Italic,
  Underline, AlignLeft, AlignCenter, AlignRight, List, ListOrdered, Undo2, Redo2, RemoveFormatting, ShieldCheck, LogOut, CloudOff, Cloud, RefreshCw, Eye, FilePlus2
} from 'lucide-react'
import { contractTemplates, getContractTemplate } from './materials'
import { getSourceMaterialText } from './sourceMaterials'
import { uid } from './storage'
import { WorkspaceGate } from './components/WorkspaceGate'
import { UsersView } from './components/UsersView'
import { ProfileView } from './components/ProfileView'
import { LogsView, recordSection } from './components/LogsView'
import { AddendumManager } from './components/AddendumManager'
import { AddendumDocument } from './components/AddendumDocument'
import { sanitizeAddendumHtml } from './addenda'
import { ClientsView } from './components/ClientsView'
import type { AccountUser } from './auth'
import { downloadWorkspace, type WorkspaceData } from './workspace'
import type { BuffetEvent, BusinessSettings, Client, ContractTemplate, EventServiceItem, MenuItem, ReceivedPayment, Section, ServiceItem } from './types'
import { ensureClientForEvent, eventFromClient } from './clients'
import { contractSequence, dateBR, eventServices, eventServiceItems, eventTotal, initialReceivedPayments, money, phoneDigits, receivedTotal, shortDate, statusClass } from './utils'
import { brandMark } from './brand'
import { PaymentsModal } from './components/PaymentsModal'
import { ReceiptPreview } from './components/ReceiptPreview'
import { ReceiptEditor } from './components/ReceiptEditor'
import { ReceiptsView } from './components/ReceiptsView'
import { createReceipt, receiptMatchesPayment, reviseReceipt, archiveReceipt, type ReceiptChanges, type PaymentReceipt } from './receipts'
import { ServiceEditor } from './components/ServiceEditor'
import { VerificationPage } from './components/VerificationPage'
import { hydrateFullContractHtml, prepareFullContractEditorHtml, sanitizeFullContractHtml, validateFullContractHtml } from './fullContract'
import './styles.css'
import './contract.css'

const navItems: { id: Section; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'dashboard', label: 'Visão geral', icon: LayoutDashboard },
  { id: 'events', label: 'Eventos', icon: Sparkles },
  { id: 'clients', label: 'Clientes', icon: UserRound },
  { id: 'menus', label: 'Cardápios', icon: UtensilsCrossed },
  { id: 'contracts', label: 'Contratos', icon: FileSignature },
  { id: 'receipts', label: 'Recibos', icon: FileText },
  { id: 'agenda', label: 'Agenda', icon: CalendarDays },
  { id: 'settings', label: 'Configurações', icon: Settings },
  { id: 'users', label: 'Usuários', icon: Users },
  { id: 'logs', label: 'Registros de acesso', icon: ShieldCheck },
  { id: 'profile', label: 'Minha conta', icon: UserRound }
]

const eventTypes = ['Casamento', 'Aniversário', 'Corporativo', 'Confraternização', 'Formatura', 'Outro']

interface RemoteContract {
  token: string
  status: 'pending' | 'signed'
  createdAt: string
  signedAt?: string
  updatedAt?: string
  event: BuffetEvent
  menu: MenuItem | null
  services: ServiceItem[]
  settings: BusinessSettings
  total: number
  contractTemplate?: ContractTemplate
  signature?: NonNullable<BuffetEvent['signature']> | null
  document?: { event: BuffetEvent; menu: MenuItem | null; services: ServiceItem[]; settings: BusinessSettings; total: number; contractTemplate: ContractTemplate | null }
  documentHash?: string
  invitation?: { createdAt: string; destinationEmail: string }
}

interface RemoteQuote {
  token: string
  createdAt: string
  expiresAt: string
  event: BuffetEvent
  menu: MenuItem | null
  services: ServiceItem[]
  settings: BusinessSettings
  total: number
  contractTemplate?: ContractTemplate
}

interface RemoteAddendum {
  token: string
  status: 'pending' | 'signed'
  createdAt: string
  signedAt?: string
  document: {
    kind: 'contract-addendum'
    number: string
    title: string
    html: string
    originalContract: {
      number: string
      documentHash?: string | null
      verificationCode?: string | null
      signedAt?: string | null
    }
    client: { name: string; document: string; email: string; address?: string }
    settings: {
      businessName: string; legalName: string; document: string
      address: string; city: string; email: string; phone: string
    }
    eventReference: { id: string; type: string; date: string }
  }
  documentHash: string
  signature?: NonNullable<BuffetEvent['signature']> | null
}


function defaultContractEditorHtml(template: ContractTemplate) {
  const clauses = template.clauses.map((clause, index) => '<p><strong>' + (index + 1) + '.</strong> ' + clause + '</p>').join('')
  const operational = template.operationalNotes?.length
    ? '<h3>Orientações operacionais</h3><ul>' + template.operationalNotes.map((item) => '<li>' + item + '</li>').join('') + '</ul>'
    : ''
  return '<h2>' + template.name + '</h2><p><em>Edite abaixo o conteúdo contratual antes do envio ao cliente.</em></p>' + clauses + operational
}

function extraGuestPricing(event: BuffetEvent, menu: MenuItem | undefined, template: ContractTemplate) {
  const advance = Math.max(0, Number(event.extraGuestAdvancePrice ??
    menu?.extraGuestAdvancePrice ?? event.menuPricePerPerson ?? menu?.pricePerPerson ?? 0))
  const eventDay = Math.max(0, Number(event.extraGuestEventDayPrice ??
    menu?.extraGuestEventDayPrice ?? template.extraGuestPrice ?? advance))
  const deadlineDays = Math.max(1, Math.floor(Number(event.extraGuestAdvanceDeadlineDays ?? 7)))
  return { advance, eventDay, deadlineDays }
}

function AdminApp({ initialWorkspace, initialRevision, currentUser, onLogout }: {
  initialWorkspace: WorkspaceData; initialRevision: number; currentUser: AccountUser; onLogout: () => void
}) {
  const [section, setSection] = useState<Section>('dashboard')
  useEffect(()=>{recordSection(section)},[section])
  const [events, setEvents] = useState<BuffetEvent[]>(initialWorkspace.events)
  const [clients, setClients] = useState<Client[]>(initialWorkspace.clients)
  const [menus, setMenus] = useState<MenuItem[]>(initialWorkspace.menus)
  const [services, setServices] = useState<ServiceItem[]>(initialWorkspace.services)
  const [settings, setSettings] = useState<BusinessSettings>(initialWorkspace.settings)
  const [wizardOpen, setWizardOpen] = useState(false)
  const [newEventClientId, setNewEventClientId] = useState<string | null>(null)
  const [editingEventId, setEditingEventId] = useState<string | null>(null)
  const [activeEventViewId, setActiveEventViewId] = useState<string | null>(null)
  const [menuEditorOpen, setMenuEditorOpen] = useState(false)
  const [activeContractId, setActiveContractId] = useState<string | null>(null)
  const [activeQuoteId, setActiveQuoteId] = useState<string | null>(null)
  const [activePaymentsId, setActivePaymentsId] = useState<string | null>(null)
  const [activeReceiptId, setActiveReceiptId] = useState<string | null>(null)
  const [editingReceiptId, setEditingReceiptId] = useState<string | null>(null)
  const [receipts, setReceipts] = useState<PaymentReceipt[]>(initialWorkspace.receipts)
  const [toast, setToast] = useState('')
  const toastTimer = useRef<number>()

  const activeContract = events.find((item) => item.id === activeContractId)
  const activeQuote = events.find((item) => item.id === activeQuoteId)
  const activePayments = events.find((item) => item.id === activePaymentsId)
  const activeReceipt = receipts.find((item) => item.id === activeReceiptId)
  const editingReceipt = receipts.find((item) => item.id === editingReceiptId)
  const activeEventView = events.find((item) => item.id === activeEventViewId)
  const editingEvent = events.find((item) => item.id === editingEventId)
  const revisionRef = useRef(initialRevision)
  const latestRef = useRef<WorkspaceData>(initialWorkspace)
  const dirtyRef = useRef(false)
  const savingRef = useRef(false)
  const conflictRef = useRef(false)
  const previousWorkspaceRef = useRef<WorkspaceData>(initialWorkspace)
  const [syncState, setSyncState] = useState<'saved' | 'pending' | 'saving' | 'error' | 'conflict'>('saved')
  const [syncMessage, setSyncMessage] = useState('')

  const persistWorkspace = useCallback(async () => {
    if (savingRef.current || !dirtyRef.current || conflictRef.current) return
    savingRef.current = true
    let succeeded = false
    dirtyRef.current = false
    setSyncState('saving')
    try {
      const response = await fetch('/api/workspace', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: latestRef.current, revision: revisionRef.current })
      })
      const result = await response.json()
      if (response.status === 409) {
        conflictRef.current = true
        setSyncState('conflict')
        setSyncMessage(result.error || 'Outra sessão atualizou os dados.')
        return
      }
      if (!response.ok) throw new Error(result.error || 'Erro ao sincronizar com o banco.')
      revisionRef.current = result.revision
      succeeded = true
      setSyncState(dirtyRef.current ? 'pending' : 'saved')
      setSyncMessage('')
    } catch (error) {
      dirtyRef.current = true
      setSyncState('error')
      setSyncMessage(error instanceof Error ? error.message : 'Conexão indisponível.')
    } finally {
      savingRef.current = false
      if (succeeded && dirtyRef.current && !conflictRef.current) window.setTimeout(() => void persistWorkspace(), 650)
    }
  }, [])

  useEffect(() => {
    const previous = previousWorkspaceRef.current
    if (previous.events === events && previous.clients === clients && previous.menus === menus && previous.services === services &&
        previous.settings === settings && previous.receipts === receipts) return
    latestRef.current = { events, clients, menus, services, settings, receipts }
    previousWorkspaceRef.current = latestRef.current
    dirtyRef.current = true
    setSyncState('pending')
    const timer = window.setTimeout(() => void persistWorkspace(), 650)
    return () => window.clearTimeout(timer)
  }, [events, clients, menus, services, settings, receipts, persistWorkspace])


  useEffect(() => {
    const syncPendingContracts = async () => {
      const pending = events.filter((item) => item.shareToken && item.contractStatus !== 'Assinado')
      if (!pending.length) return

      const results = await Promise.all(pending.map(async (item) => {
        try {
          const response = await fetch('/api/contracts?statusOnly=1&token=' + encodeURIComponent(item.shareToken!), { cache: 'no-store' })
          if (!response.ok) return null
          const data = await response.json()
          return data.contract?.status === 'signed' ? { id: item.id, shareToken: item.shareToken, signature: data.contract.signature, signedEventSnapshot: data.contract.event, signedTotal: data.contract.total, signedServices: data.contract.services, signedMenu: data.contract.menu, signedSettings: data.contract.settings, signedContractTemplate: data.contract.contractTemplate } : null
        } catch {
          return null
        }
      }))

      const signed = results.filter(Boolean) as { id: string; shareToken: string; signature: NonNullable<BuffetEvent['signature']>; signedEventSnapshot: BuffetEvent; signedTotal: number; signedServices: ServiceItem[]; signedMenu: MenuItem | null; signedSettings: BusinessSettings; signedContractTemplate: ContractTemplate }[]
      if (!signed.length) return

      setEvents((current) => current.map((item) => {
        const remote = signed.find((result) => result.id === item.id && result.shareToken === item.shareToken)
        return remote ? { ...item, signature: remote.signature, signedEventSnapshot: remote.signedEventSnapshot, signedTotal: remote.signedTotal, signedServices: remote.signedServices, signedMenu: remote.signedMenu, signedSettings: remote.signedSettings, signedContractTemplate: remote.signedContractTemplate, contractStatus: 'Assinado' as const, status: 'Confirmado' as const } : item
      }))
    }

    void syncPendingContracts()
    const timer = window.setInterval(() => void syncPendingContracts(), 30000)
    return () => window.clearInterval(timer)
  }, [events, setEvents])

  const notify = (message: string) => {
    setToast(message)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 5000)
  }

  const createEvent = (event: BuffetEvent) => {
    const synced = ensureClientForEvent(event, clients)
    setClients(synced.clients)
    setEvents((current) => [synced.event, ...current])
    setWizardOpen(false)
    setNewEventClientId(null)
    notify('Evento criado e cliente salvo no cadastro.')
    setSection('events')
  }

  const revokeSharedSnapshots = async (event: BuffetEvent) => {
    const requests: Promise<Response>[] = []
    if (event.shareToken && event.contractStatus !== 'Assinado') {
      requests.push(fetch('/api/contracts?token=' + encodeURIComponent(event.shareToken), { method: 'DELETE' }))
    }
    if (event.quoteToken) {
      requests.push(fetch('/api/quotes?token=' + encodeURIComponent(event.quoteToken), { method: 'DELETE' }))
    }
    if (requests.length) {
      const results = await Promise.all(requests)
      if (results.some((response) => ![204, 404].includes(response.status)))
        throw new Error('Um dos links antigos não pôde ser revogado. Verifique se o contrato já foi assinado.')
    }
  }

  const openEditEvent = (id: string) => {
    const event = events.find((item) => item.id === id)
    if (!event) return
    if (event.contractStatus === 'Assinado')
      notify('Editando dados operacionais. A versão do contrato já assinada continuará congelada e inalterada.')
    setActiveEventViewId(null)
    setEditingEventId(id)
  }

  const saveEditedEvent = async (event: BuffetEvent) => {
    const previous = events.find((item) => item.id === event.id)
    if (!previous) return
    if (previous.shareToken && previous.contractStatus !== 'Assinado' &&
        !window.confirm('Salvar os dados do evento desativa o link enviado. Você poderá gerar outro em seguida. Para registrar apenas um pagamento, cancele e use Recebimentos. Deseja continuar?')) return
    try { await revokeSharedSnapshots(previous) }
    catch (error) {
      notify(error instanceof Error ? error.message : 'Não foi possível editar este documento.')
      return
    }

    const synced = ensureClientForEvent(event, clients)
    setClients(synced.clients)
    event = synced.event

    if (previous.contractStatus === 'Assinado') {
      const updated: BuffetEvent = {
        ...event,
        contractStatus: 'Assinado',
        signature: previous.signature,
        shareToken: previous.shareToken,
        shareUrl: previous.shareUrl,
        sharedAt: previous.sharedAt,
        signedEventSnapshot: previous.signedEventSnapshot,
        signedTotal: previous.signedTotal,
        signedServices: previous.signedServices,
        signedMenu: previous.signedMenu,
        signedSettings: previous.signedSettings,
        signedContractTemplate: previous.signedContractTemplate,
        quoteToken: undefined,
        quoteUrl: undefined,
        quoteSharedAt: undefined,
        updatedAfterSignatureAt: new Date().toISOString()
      }
      setEvents((current) => current.map((item) => item.id === event.id ? updated : item))
      setEditingEventId(null)
      notify('Evento atualizado. O contrato assinado e sua evidência permanecem exatamente na versão assinada.')
      return
    }

    const templateChanged = previous.contractTemplateId !== event.contractTemplateId
    const updated: BuffetEvent = {
      ...event,
      contractStatus: 'Rascunho',
      shareToken: undefined,
      shareUrl: undefined,
      sharedAt: undefined,
      quoteToken: undefined,
      quoteUrl: undefined,
      quoteSharedAt: undefined,
      ...(templateChanged ? { customContractHtml: undefined, customContractFullHtml: undefined, customContractUpdatedAt: undefined } : {})
    }
    setEvents((current) => current.map((item) => item.id === event.id ? updated : item))
    setEditingEventId(null)
    if (previous.shareToken && !previous.contractArchivedAt) setActiveContractId(event.id)
    notify(previous.shareToken ? 'Evento atualizado. Confira os dados e gere um novo link.' : 'Evento atualizado.')
  }

  const issueReceipt = (eventId: string, paymentId: string, description: string) => {
    const event = events.find((item) => item.id === eventId)
    const payment = event?.receivedPayments?.find((item) => item.id === paymentId)
    if (!event || !payment) throw new Error('Este pagamento ainda não foi salvo. Registre o recebimento antes de emitir.')
    const created = createReceipt(receipts, event, payment, settings, description)
    setReceipts((items) => [created, ...items])
    setActiveReceiptId(created.id)
    notify('Recibo ' + created.number + ' emitido. Você pode visualizar e salvar em PDF.')
  }

  const cancelReceipt = (receipt: PaymentReceipt) => {
    if (receipt.status !== 'issued') return
    const reason = window.prompt('Por que este recibo precisa ser cancelado? O registro será preservado no histórico.')
    if (!reason) return
    if (reason.trim().length < 5) { notify('Informe um motivo de cancelamento com pelo menos 5 caracteres.'); return }
    if (!window.confirm('Confirmar cancelamento do recibo ' + receipt.number + '? O pagamento continuará registrado.')) return
    setReceipts((items) => items.map((item) => item.id === receipt.id && item.status === 'issued'
      ? { ...item, status: 'cancelled' as const, cancelledAt: new Date().toISOString(), cancelReason: reason.trim().slice(0, 500) }
      : item))
    notify('Recibo cancelado. O registro original foi mantido e poderá ser consultado.')
  }

  const applyReceiptEdit = (receipt: PaymentReceipt, changes: ReceiptChanges, reason: string) => {
    const corrected = reviseReceipt(receipt, changes, reason, currentUser.name)
    const payment = receipt.payment
    const financeChanged = payment.amount !== changes.payment.amount ||
      payment.date !== changes.payment.date || payment.method !== changes.payment.method ||
      payment.reference !== changes.payment.reference || payment.notes !== changes.payment.notes
    if (financeChanged) {
      const sourceEvent = events.find((item) => item.id === receipt.eventId)
      const originalPayment = sourceEvent?.receivedPayments?.find((item) => item.id === receipt.paymentId)
      if (!sourceEvent || !originalPayment || !receiptMatchesPayment(receipt, originalPayment))
        throw new Error('Pagamento vinculado não encontrado ou divergente. Corrija apenas os dados descritivos ou revise o lançamento financeiro.')
      setEvents((items) => items.map((item) => item.id !== receipt.eventId ? item : ({
        ...item,
        sharedRevision: item.shareToken && item.contractStatus !== 'Assinado' ? new Date().toISOString() : item.sharedRevision,
        receivedPayments: (item.receivedPayments || []).map((entry) =>
          entry.id === receipt.paymentId ? { ...entry, ...changes.payment } : entry)
      })))
    }
    setReceipts((items) => items.map((item) => item.id === receipt.id ? corrected : item))
    setEditingReceiptId(null)
    setActiveReceiptId(receipt.id)
    notify('Recibo atualizado com registro da versão anterior no histórico.')
  }

  const deleteReceipt = (receipt: PaymentReceipt) => {
    if (receipt.status === 'deleted') return
    const reason = window.prompt('Informe o motivo da exclusão do recibo ' + receipt.number + '. O pagamento continuará no financeiro:')
    if (reason === null) return
    try {
      const archived = archiveReceipt(receipt, reason, currentUser.name)
      if (!window.confirm('Excluir da listagem ativa o recibo ' + receipt.number +
        '? O documento e suas alterações continuarão no histórico de excluídos.')) return
      setReceipts((items) => items.map((item) => item.id === receipt.id ? archived : item))
      setActiveReceiptId(null)
      setEditingReceiptId(null)
      notify('Recibo excluído da listagem ativa, com histórico preservado.')
    } catch (error) { notify(error instanceof Error ? error.message : 'Não foi possível excluir o recibo.') }
  }

  const archiveContract = async (id: string) => {
    const event = events.find((item) => item.id === id)
    if (!event || event.contractArchivedAt) return
    const reason = window.prompt('Informe o motivo da exclusão do contrato ' + event.contractNumber +
      '. Contratos assinados permanecerão guardados com suas evidências:')
    if (reason === null) return
    if (reason.trim().length < 5) { notify('Informe um motivo com pelo menos cinco caracteres.'); return }
    if (!window.confirm('Retirar o contrato ' + event.contractNumber +
      ' da listagem ativa? O cadastro do evento será mantido.')) return
    if (event.contractStatus !== 'Assinado' && event.shareToken) {
      try {
        const response = await fetch('/api/contracts?token=' + encodeURIComponent(event.shareToken),
          { method: 'DELETE' })
        if (![204, 404].includes(response.status))
          throw new Error('Falha ao revogar o link de assinatura. O contrato foi mantido.')
      } catch (error) {
        notify(error instanceof Error ? error.message : 'Erro ao revogar o contrato.')
        return
      }
    }
    setEvents((items) => items.map((item) => item.id === id ? {
      ...item,
      contractArchivedAt: new Date().toISOString(),
      contractArchivedBy: currentUser.name,
      contractArchivedReason: reason.trim().slice(0, 500),
      ...(item.contractStatus === 'Assinado' ? {} : {
        contractStatus: 'Rascunho' as const, shareToken: undefined, shareUrl: undefined, sharedAt: undefined
      })
    } : item))
    setActiveContractId(null)
    notify(event.contractStatus === 'Assinado'
      ? 'Contrato assinado retirado da listagem. A assinatura, o hash e o documento permanecem acessíveis no histórico.'
      : 'Contrato excluído da listagem e link anterior revogado.')
  }

  const restoreContract = (id: string) => {
    setEvents((items) => items.map((item) => item.id === id
      ? { ...item, contractArchivedAt: undefined, contractArchivedBy: undefined, contractArchivedReason: undefined }
      : item))
    notify('Contrato restaurado na listagem.')
  }

  const saveReceivedPayments = async (id: string, payments: ReceivedPayment[]) => {
    const current = events.find((item) => item.id === id)
    if (!current) return
    const issued = receipts.filter((receipt) => receipt.eventId === id && receipt.status === 'issued')
    for (const receipt of issued) {
      const changedPayment = payments.find((item) => item.id === receipt.paymentId)
      if (!receiptMatchesPayment(receipt, changedPayment) || receipt.payment.notes !== (changedPayment?.notes || ''))
        throw new Error('O recebimento do recibo ' + receipt.number + ' está protegido. Cancele o recibo antes de alterar ou excluir esse lançamento.')
    }
    if (payments.some((item) => (!item.date && !item.id.startsWith('legacy-')) || !Number.isFinite(item.amount) || item.amount <= 0)) {
      throw new Error('Informe data e valor positivo em todos os recebimentos.')
    }
    if (JSON.stringify(payments) === JSON.stringify(initialReceivedPayments(current))) {
      setActivePaymentsId(null)
      return
    }
    if (current.contractStatus !== 'Assinado' && current.quoteToken) {
      const response = await fetch('/api/quotes?token=' + encodeURIComponent(current.quoteToken), { method: 'DELETE' })
      if (![204, 404].includes(response.status)) throw new Error('Não foi possível atualizar o orçamento. Tente salvar novamente.')
    }
    const revision = new Date().toISOString()
    setEvents((items) => items.map((item) => item.id !== id ? item : ({
      ...item, receivedPayments: payments,
      ...(item.contractStatus === 'Assinado' ? {} : {
        sharedRevision: item.shareToken ? revision : undefined,
        quoteToken: undefined, quoteUrl: undefined, quoteSharedAt: undefined
      })
    })))
    notify(current.contractStatus === 'Assinado'
      ? 'Atualizando o extrato. O contrato assinado permanece igual.'
      : current.shareToken ? 'Atualizando os pagamentos no mesmo link. Não precisa reenviar.'
      : 'Atualizando os pagamentos. Para enviar o contrato, abra Contrato e toque em Gerar link.')
    setActivePaymentsId(null)
  }

  const deleteEvent = (id: string) => {
    const event = events.find((item) => item.id === id)
    if (!event) return
    if (event.contractStatus === 'Assinado' || event.addenda?.some((item) => item.status === 'Assinado') ||
        receipts.some((receipt) => receipt.eventId === id && receipt.status !== 'deleted')) {
      notify('Este evento possui assinatura ou recibos associados. Preserve o histórico: arquive o contrato ou exclua apenas os recibos permitidos.')
      return
    }
    if (!window.confirm('Excluir este evento sem assinatura e sem recibos ativos?')) return
    setEvents((current) => current.filter((item) => item.id !== id))
    notify('Evento removido.')
  }

  const updateEvent = (id: string, patch: Partial<BuffetEvent>) => {
    setEvents((current) => current.map((item) => item.id === id ? { ...item, ...patch } : item))
  }

  return (
    <div className="app-shell">
      <Sidebar section={section} onNavigate={setSection} onNewEvent={() => setWizardOpen(true)} settings={settings} currentUser={currentUser} />
      <main className="main">
        <Topbar section={section} currentUser={currentUser} onNavigate={setSection} onNewEvent={() => setWizardOpen(true)} onLogout={() => { if (syncState !== 'saved') { notify('Aguarde o fim do salvamento antes de sair.'); return }; onLogout() }} syncState={syncState} />
        {syncState === 'error' || syncState === 'conflict' ? <div className="workspace-sync-error" role="alert">
          <CloudOff size={18}/><div><strong>{syncState === 'conflict' ? 'Conflito entre dispositivos' : 'As alterações ainda não foram salvas'}</strong>
            <span>{syncMessage} Exporte o backup antes de recarregar, para não perder as alterações desta aba.</span></div>
          <button className="btn btn-quiet" onClick={() => downloadWorkspace(latestRef.current)}>Exportar backup</button>
          {syncState === 'error' ? <button className="btn btn-primary" onClick={() => void persistWorkspace()}><RefreshCw size={15}/> Tentar salvar</button>
            : <button className="btn btn-primary" onClick={() => window.location.reload()}>Carregar versão do banco</button>}
        </div> : null}
        <div className="page">
          {section === 'dashboard' && (
            <Dashboard events={events} menus={menus} services={services} onNavigate={setSection} onOpenContract={setActiveContractId} />
          )}
          {section === 'events' && (
            <EventsView events={events} menus={menus} services={services} onNew={() => { setNewEventClientId(null); setWizardOpen(true) }} onView={setActiveEventViewId} onEdit={openEditEvent} onPayments={setActivePaymentsId} onOpenContract={setActiveContractId} onOpenQuote={setActiveQuoteId} onDelete={deleteEvent} />
          )}
          {section === 'clients' && (
            <ClientsView clients={clients} events={events} onChange={setClients} notify={notify}
              onStartEvent={(clientId) => { setNewEventClientId(clientId); setWizardOpen(true) }} />
          )}
          {section === 'menus' && (
            <MenusView menus={menus} services={services} setMenus={setMenus} setServices={setServices} onNewMenu={() => setMenuEditorOpen(true)} notify={notify} />
          )}
          {section === 'contracts' && (
            <ContractsView events={events} menus={menus} services={services}
              onOpen={setActiveContractId} onArchive={(id) => void archiveContract(id)}
              onRestore={restoreContract} />
          )}
          {section === 'receipts' && <ReceiptsView receipts={receipts} events={events}
            onPreview={setActiveReceiptId} onOpenPayments={setActivePaymentsId}
            onGoEvents={() => setSection('events')} onDelete={deleteReceipt} />}
          {section === 'agenda' && <AgendaView events={events} />}
          {section === 'settings' && <SettingsView settings={settings} setSettings={setSettings} notify={notify} />}
          {section === 'users' && currentUser.role === 'admin' && <UsersView current={currentUser} notify={notify} />}
          {section === 'logs' && currentUser.role === 'admin' && <LogsView />}
          {section === 'profile' && <ProfileView user={currentUser} onPasswordChanged={onLogout} />}
        </div>
      </main>

      <MobileNav section={section} onNavigate={setSection} onNewEvent={() => setWizardOpen(true)} />

      {wizardOpen && (
        <EventWizard events={events} clients={clients} menus={menus} services={services} settings={settings}
          initialClientId={newEventClientId || undefined}
          onClose={() => { setWizardOpen(false); setNewEventClientId(null) }} onSave={createEvent} />
      )}
      {activeEventView && (
        <EventDetailsModal event={activeEventView} menus={menus} services={services}
          onClose={() => setActiveEventViewId(null)}
          onEdit={() => openEditEvent(activeEventView.id)}
          onPayments={() => { setActiveEventViewId(null); setActivePaymentsId(activeEventView.id) }}
          onContract={() => { setActiveEventViewId(null); setActiveContractId(activeEventView.id) }} />
      )}
      {editingEvent && (
        <EventWizard events={events} clients={clients} menus={menus} services={services} settings={settings} initial={editingEvent} onClose={() => setEditingEventId(null)} onSave={saveEditedEvent} />
      )}
      {menuEditorOpen && (
        <MenuEditor onClose={() => setMenuEditorOpen(false)} onSave={(menu) => {
          setMenus((current) => [...current, menu])
          setMenuEditorOpen(false)
          notify('Novo cardápio adicionado.')
        }} />
      )}
      {activeQuote && (
        <QuoteModal
          event={activeQuote}
          menus={menus}
          services={services}
          settings={settings}
          onClose={() => setActiveQuoteId(null)}
          onUpdate={(patch) => updateEvent(activeQuote.id, patch)}
          notify={notify}
        />
      )}
      {activePayments && (
        <PaymentsModal event={activePayments} total={eventTotal(activePayments, menus, services)}
          onClose={() => setActivePaymentsId(null)}
          onSave={saveReceivedPayments}
          receipts={receipts}
          onIssueReceipt={issueReceipt}
          onPreviewReceipt={setActiveReceiptId} />
      )}
      {activeContract && (
        <ContractModal syncState={syncState} key={activeContract.id}
          event={activeContract}
          menus={menus}
          services={services}
          settings={settings}
          onClose={() => setActiveContractId(null)}
          onUpdate={(patch) => updateEvent(activeContract.id, patch)}
          onEditEvent={() => { setActiveContractId(null); openEditEvent(activeContract.id) }}
          onPayments={() => setActivePaymentsId(activeContract.id)}
          notify={notify}
          onArchive={() => void archiveContract(activeContract.id)}
          onRestore={() => restoreContract(activeContract.id)}
        />
      )}

      {activeReceipt && <ReceiptPreview receipt={activeReceipt}
        onClose={() => setActiveReceiptId(null)} onCancel={cancelReceipt}
        onEdit={(receipt) => { setActiveReceiptId(null); setEditingReceiptId(receipt.id) }}
        onDelete={deleteReceipt} />}
      {editingReceipt && <ReceiptEditor receipt={editingReceipt} currentUser={currentUser.name}
        onClose={() => { setEditingReceiptId(null); setActiveReceiptId(editingReceipt.id) }}
        onSave={(changes, reason) => applyReceiptEdit(editingReceipt, changes, reason)} />}
      {toast && <div className="toast"><CheckCircle2 size={18} />{toast}</div>}
    </div>
  )
}

function Sidebar({ section, onNavigate, onNewEvent, settings, currentUser }: {
  section: Section
  onNavigate: (section: Section) => void
  onNewEvent: () => void
  settings: BusinessSettings
  currentUser: AccountUser
}) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <img className="brand-emblem" src={brandMark} alt="Buffet Akela" />
        <div><strong>{settings.businessName}</strong><span>Eventos & contratos</span></div>
      </div>
      <button className="new-event-button" onClick={onNewEvent}><Plus size={18} /> Novo evento</button>
      <nav className="side-nav">
        <span className="nav-label">ESPAÇO DE TRABALHO</span>
        {navItems.filter((item) => !['users','logs'].includes(item.id) || currentUser.role === 'admin').map(({ id, label, icon: Icon }) => (
          <button key={id} className={section === id ? 'nav-item active' : 'nav-item'} onClick={() => onNavigate(id)}>
            <Icon size={18} strokeWidth={1.8} /><span>{label}</span>
          </button>
        ))}
      </nav>
      <div className="sidebar-foot">
        <div className="avatar">MB</div>
        <div><strong>{currentUser.name}</strong><span>{currentUser.role === 'admin' ? 'Administrador' : 'Operador'} · Neon</span></div>
      </div>
    </aside>
  )
}

function MobileNav({ section, onNavigate, onNewEvent }: {
  section: Section
  onNavigate: (section: Section) => void
  onNewEvent: () => void
}) {
  const items = navItems.slice(0, 6)
  return (
    <nav className="mobile-nav">
      {items.map(({ id, label, icon: Icon }) => (
        <button key={id} className={section === id ? 'active' : ''} onClick={() => onNavigate(id)}>
          <Icon size={19} /><span>{label}</span>
        </button>
      ))}
      <button className="mobile-add" onClick={onNewEvent}><Plus size={22} /></button>
    </nav>
  )
}

function Topbar({ section, onNewEvent, onLogout, onNavigate, currentUser, syncState }: {
  section: Section; onNewEvent: () => void; onLogout: () => void
  onNavigate: (section: Section) => void; currentUser: AccountUser
  syncState: 'saved' | 'pending' | 'saving' | 'error' | 'conflict'
}) {
  const current = navItems.find((item) => item.id === section)
  return (
    <header className="topbar">
      <div>
        <span className="eyebrow">GESTÃO AKELA</span>
        <h1>{current?.label}</h1>
      </div>
      <div className="topbar-actions">
        <div className="global-search"><Search size={17} /><input placeholder="Buscar evento, cliente..." /></div>
        <span className={'workspace-sync-chip ' + (syncState === 'saved' ? 'ok' : syncState === 'error' || syncState === 'conflict' ? 'bad' : 'busy')}>
          {syncState === 'error' || syncState === 'conflict' ? <CloudOff size={14}/> : <Cloud size={14}/>}
          <span>{syncState === 'saved' ? 'Alterações salvas' : syncState === 'saving' ? 'Salvando...' : syncState === 'pending' ? 'Aguardando...' : 'Não sincronizado'}</span>
        </span>
        <button className="btn btn-primary desktop-only" onClick={onNewEvent}><Plus size={17} /> Novo evento</button>
        {currentUser.role === 'admin' && <button className="workspace-user-control" title="Gerenciar usuários" onClick={() => onNavigate('users')}><Users size={17}/><span>Usuários</span></button>}
        <button className="workspace-user-control" title="Minha conta" onClick={() => onNavigate('profile')}><UserRound size={17}/><span>{currentUser.name}</span></button>
        <button className="workspace-logout" title="Sair do painel" onClick={onLogout} aria-label="Sair do painel"><LogOut size={18}/></button>
      </div>
    </header>
  )
}

function Dashboard({ events, menus, services, onNavigate, onOpenContract }: {
  events: BuffetEvent[]
  menus: MenuItem[]
  services: ServiceItem[]
  onNavigate: (section: Section) => void
  onOpenContract: (id: string) => void
}) {
  const now = new Date()
  const upcoming = [...events].filter((item) => new Date(item.eventDate + 'T23:59:00') >= now).sort((a, b) => a.eventDate.localeCompare(b.eventDate))
  const confirmed = events.filter((item) => item.status === 'Confirmado')
  const signed = events.filter((item) => item.contractStatus === 'Assinado')
  const revenue = confirmed.reduce((sum, event) => sum + eventTotal(event, menus, services), 0)
  const proposals = events.filter((item) => item.status === 'Proposta')
  const proposalValue = proposals.reduce((sum, event) => sum + eventTotal(event, menus, services), 0)
  const pipelineValue = events.reduce((sum, event) => sum + eventTotal(event, menus, services), 0)
  const deposits = events.reduce((sum, event) => sum + receivedTotal(event), 0)
  const receivable = confirmed.reduce((sum, event) => sum + Math.max(0, eventTotal(event, menus, services) - receivedTotal(event)), 0)
  const averageTicket = confirmed.length ? revenue / confirmed.length : 0
  const conversion = events.length ? Math.round((signed.length / events.length) * 100) : 0
  const confirmedGuests = confirmed.reduce((sum, event) => sum + event.guests, 0)
  const averagePerGuest = confirmedGuests ? revenue / confirmedGuests : 0
  const guests = upcoming.reduce((sum, event) => sum + event.guests, 0)
  const bars = useMemo(() => {
    const values = Array.from({ length: 6 }, (_, offset) => {
      const d = new Date(now.getFullYear(), now.getMonth() + offset, 1)
      const total = events.filter((item) => {
        const eventDate = new Date(item.eventDate + 'T12:00:00')
        return eventDate.getMonth() === d.getMonth() && eventDate.getFullYear() === d.getFullYear()
      }).reduce((sum, item) => sum + eventTotal(item, menus, services), 0)
      return { label: d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', ''), total }
    })
    const max = Math.max(...values.map((item) => item.total), 1)
    return values.map((item) => ({ ...item, height: Math.max(8, (item.total / max) * 100) }))
  }, [events, menus, services])

  return (
    <>
      <section className="hero">
        <div>
          <span className="eyebrow">OPERAÇÃO DE EVENTOS</span>
          <h2>Seu próximo evento,<br /><em>sem improviso.</em></h2>
          <p>Orçamentos, cardápios, contratos e agenda conectados em um único fluxo de trabalho.</p>
        </div>
        <div className="hero-date">
          <CalendarCheck size={21} />
          <div><span>Próximo compromisso</span><strong>{upcoming[0] ? shortDate(upcoming[0].eventDate) + ' · ' + upcoming[0].startTime : 'Agenda livre'}</strong></div>
        </div>
      </section>

      <div className="metric-grid">
        <Metric icon={CircleDollarSign} label="Receita confirmada" value={money(revenue)} note={confirmed.length + ' eventos confirmados'} />
        <Metric icon={WalletCards} label="Pipeline de propostas" value={money(proposalValue)} note={proposals.length + ' propostas em aberto'} />
        <Metric icon={CheckCircle2} label="Sinais registrados" value={money(deposits)} note="valores já registrados" />
        <Metric icon={CircleDollarSign} label="Saldo a receber" value={money(receivable)} note="dos eventos confirmados" />
        <Metric icon={WalletCards} label="Ticket médio" value={money(averageTicket)} note="por evento confirmado" />
        <Metric icon={CalendarDays} label="Próximos eventos" value={String(upcoming.length).padStart(2, '0')} note="na agenda atual" />
        <Metric icon={ClipboardSignature} label="Conversão em assinatura" value={conversion + '%'} note={signed.length + ' contratos assinados'} />
        <Metric icon={Users} label="Convidados previstos" value={guests.toLocaleString('pt-BR')} note="nos próximos eventos" />
      </div>

      <div className="dashboard-grid">
        <section className="panel revenue-panel">
          <div className="panel-head"><div><span className="eyebrow">PREVISÃO</span><h3>Volume dos próximos meses</h3></div><span className="muted">Contratos em carteira</span></div>
          <div className="bar-chart">
            {bars.map((bar) => (
              <div className="bar-col" key={bar.label}>
                <div className="bar-track"><div className="bar-fill" style={{ height: bar.height + '%' }} /></div>
                <span>{bar.label}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="panel next-panel">
          <div className="panel-head"><div><span className="eyebrow">AGENDA</span><h3>Próximos eventos</h3></div><button className="link-btn" onClick={() => onNavigate('agenda')}>Ver agenda <ArrowUpRight size={15} /></button></div>
          <div className="next-list">
            {upcoming.slice(0, 4).map((event) => (
              <button className="next-event" key={event.id} onClick={() => onOpenContract(event.id)}>
                <div className="date-chip"><strong>{new Date(event.eventDate + 'T12:00:00').getDate()}</strong><span>{new Date(event.eventDate + 'T12:00:00').toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')}</span></div>
                <div className="next-copy"><strong>{event.clientName}</strong><span>{event.eventType} · {event.guests} pessoas</span></div>
                <span className={statusClass(event.contractStatus)}>{event.contractStatus}</span>
              </button>
            ))}
          </div>
        </section>
      </div>

      <div className="financial-grid">
        <section className="panel financial-panel">
          <div className="panel-head"><div><span className="eyebrow">FINANCEIRO</span><h3>Composição da carteira</h3></div><span className="muted">{money(pipelineValue)} em negócios</span></div>
          <div className="financial-lines">
            {[
              ['Confirmado', revenue, pipelineValue ? revenue / pipelineValue : 0],
              ['Em proposta', proposalValue, pipelineValue ? proposalValue / pipelineValue : 0],
              ['Sinais registrados', deposits, pipelineValue ? deposits / pipelineValue : 0],
              ['A receber', receivable, revenue ? receivable / revenue : 0]
            ].map(([label, value, ratio]) => (
              <div className="financial-line" key={String(label)}>
                <div><span>{label}</span><strong>{money(Number(value))}</strong></div>
                <div className="finance-track"><i style={{ width: Math.max(3, Math.min(100, Number(ratio) * 100)) + '%' }} /></div>
              </div>
            ))}
          </div>
        </section>
        <section className="panel commercial-health">
          <div className="panel-head"><div><span className="eyebrow">SAÚDE COMERCIAL</span><h3>Conversão e valor</h3></div></div>
          <div className="health-content">
            <div className="conversion-ring" style={{ background: 'conic-gradient(#9a7440 ' + conversion + '%, #e9e5dc ' + conversion + '%)' }}>
              <div><strong>{conversion}%</strong><span>assinados</span></div>
            </div>
            <div className="health-stats">
              <div><span>Ticket médio</span><strong>{money(averageTicket)}</strong></div>
              <div><span>Receita por convidado</span><strong>{money(averagePerGuest)}</strong></div>
              <div><span>Eventos em proposta</span><strong>{proposals.length}</strong></div>
            </div>
          </div>
        </section>
      </div>
    </>
  )
}

function Metric({ icon: Icon, label, value, note }: { icon: typeof Users; label: string; value: string; note: string }) {
  return (
    <div className="metric-card">
      <div className="metric-icon"><Icon size={19} /></div>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </div>
  )
}

function EventsView({ events, menus, services, onNew, onView, onEdit, onPayments, onOpenContract, onOpenQuote, onDelete }: {
  events: BuffetEvent[]
  menus: MenuItem[]
  services: ServiceItem[]
  onNew: () => void
  onView: (id: string) => void
  onEdit: (id: string) => void
  onPayments: (id: string) => void
  onOpenContract: (id: string) => void
  onOpenQuote: (id: string) => void
  onDelete: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const filtered = events.filter((item) => (item.clientName + item.eventType + item.venue).toLowerCase().includes(query.toLowerCase()))

  return (
    <section className="panel table-panel">
      <div className="panel-toolbar">
        <div>
          <span className="eyebrow">CARTEIRA</span>
          <h2>Eventos e propostas</h2>
          <p className="muted">Acompanhe cada negociação do primeiro contato à assinatura.</p>
        </div>
        <button className="btn btn-primary" onClick={onNew}><Plus size={17} /> Criar evento</button>
      </div>
      <div className="filters"><div className="filter-search"><Search size={17} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar cliente, tipo ou local" /></div><button className="btn btn-quiet">Todos <ChevronDown size={15} /></button></div>
      <div className="table-wrap desktop-event-table">
        <table>
          <thead><tr><th>Cliente / evento</th><th>Data</th><th>Convidados</th><th>Valor</th><th>Contrato</th><th></th></tr></thead>
          <tbody>
            {filtered.map((event) => (
              <tr key={event.id}>
                <td><div className="client-cell"><div className="event-dot" /><div><strong>{event.clientName}</strong><span>{event.eventType} · {event.venue}</span>{(event.clientPhone || event.clientPhoneSecondary) && <span>{[event.clientPhone, event.clientPhoneSecondary].filter(Boolean).join(' / ')}</span>}</div></div></td>
                <td><strong>{shortDate(event.eventDate)}</strong><span className="subcell">{event.startTime}</span></td>
                <td>{event.guests}</td>
                <td><strong>{money(eventTotal(event, menus, services))}</strong></td>
                <td><span className={statusClass(event.contractStatus)}>{event.contractStatus}</span></td>
                <td><div className="row-actions"><button title="Visualizar evento" onClick={() => onView(event.id)}><Eye size={17} /></button><button title="Editar evento" onClick={() => onEdit(event.id)}><Pencil size={17} /></button><button title="Lançar recebimentos" onClick={() => onPayments(event.id)}><CircleDollarSign size={17} /></button><button title="Criar orçamento" onClick={() => onOpenQuote(event.id)}><WalletCards size={17} /></button><button title="Abrir contrato" onClick={() => onOpenContract(event.id)}><FileText size={17} /></button><button title="Excluir" onClick={() => onDelete(event.id)}><Trash2 size={17} /></button></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mobile-event-list">
        {filtered.map((event) => (
          <article className="mobile-event-card" key={event.id}>
            <div className="mobile-event-head">
              <div><span className="eyebrow">{event.eventType}</span><strong>{event.clientName}</strong><small>{event.venue}</small>{(event.clientPhone || event.clientPhoneSecondary) && <small>{[event.clientPhone, event.clientPhoneSecondary].filter(Boolean).join(' / ')}</small>}</div>
              <span className={statusClass(event.contractStatus)}>{event.contractStatus}</span>
            </div>
            <div className="mobile-event-facts">
              <div><span>Data</span><strong>{shortDate(event.eventDate)} · {event.startTime}</strong></div>
              <div><span>Convidados</span><strong>{event.guests}</strong></div>
              <div><span>Valor</span><strong>{money(eventTotal(event, menus, services))}</strong></div>
            </div>
            <div className="mobile-event-actions">
              <button onClick={() => onView(event.id)}><Eye size={16} /> Visualizar</button>
              <button onClick={() => onEdit(event.id)}><Pencil size={16} /> Editar</button>
              <button onClick={() => onPayments(event.id)}><CircleDollarSign size={16} /> Recebimentos</button>
              <button onClick={() => onOpenQuote(event.id)}><WalletCards size={16} /> Orçamento</button>
              <button onClick={() => onOpenContract(event.id)}><FileText size={16} /> Contrato</button>
              <button className="danger" onClick={() => onDelete(event.id)}><Trash2 size={16} /> Excluir</button>
            </div>
          </article>
        ))}
      </div>
      {!filtered.length && <EmptyState title="Nenhum evento encontrado" subtitle="Ajuste a busca ou crie um novo evento." />}
    </section>
  )
}

function EventDetailsModal({ event, menus, services, onClose, onEdit, onPayments, onContract }: {
  event: BuffetEvent
  menus: MenuItem[]
  services: ServiceItem[]
  onClose: () => void
  onEdit: () => void
  onPayments: () => void
  onContract: () => void
}) {
  const menu = menus.find((item) => item.id === event.menuId)
  const template = getContractTemplate(event.contractTemplateId || menu?.contractTemplateId)
  const extra = extraGuestPricing(event, menu, template)
  const total = eventTotal(event, menus, services)
  return (
    <div className="modal-backdrop event-details-backdrop">
      <div className="event-details-modal">
        <button className="modal-close" onClick={onClose}><X size={20} /></button>
        <header className="event-details-head">
          <div><span className="eyebrow">VISUALIZAÇÃO DO EVENTO</span><h2>{event.clientName}</h2>
            <p>{event.contractNumber} · {event.eventType}</p></div>
          <span className={statusClass(event.contractStatus)}>{event.contractStatus}</span>
        </header>
        {event.contractStatus === 'Assinado' && (
          <div className="signed-event-preservation"><ShieldCheck size={19}/><div><strong>Contrato assinado preservado</strong>
            <span>Você pode editar o evento para a operação do buffet. Essas alterações não modificam a cópia contratual assinada, o hash nem a evidência da assinatura.</span></div></div>
        )}
        <div className="event-details-grid">
          <div><span>Data</span><strong>{dateBR(event.eventDate)}</strong></div>
          <div><span>Horário</span><strong>{event.startTime} — {event.endTime}</strong></div>
          <div><span>Convidados contratados</span><strong>{event.guests}</strong></div>
          <div><span>Valor atual do evento</span><strong>{money(total)}</strong></div>
          <div className="wide"><span>Local</span><strong>{event.venue}{event.venueAddress ? ' · ' + event.venueAddress : ''}</strong></div>
          <div><span>Cardápio</span><strong>{menu?.name || 'Locação / não informado'}</strong></div>
          <div><span>Contato</span><strong>{event.clientPhone || 'Não informado'}</strong></div>
        </div>
        {template.type === 'services' && (
          <section className="event-extra-summary">
            <div><span>Convidado adicional até {extra.deadlineDays} dias antes</span><strong>{money(extra.advance)} / pessoa</strong></div>
            <div className="day-price"><span>Excedente apurado no dia da festa</span><strong>{money(extra.eventDay)} / pessoa</strong></div>
            <p>O valor do dia pode ser maior para funcionar como cobrança por excedente de última hora. Os valores são congelados no evento quando ele é salvo.</p>
          </section>
        )}
        {event.updatedAfterSignatureAt && <p className="event-post-sign-note">Dados operacionais atualizados após a assinatura em {new Date(event.updatedAfterSignatureAt).toLocaleString('pt-BR')}.</p>}
        <footer className="event-details-actions">
          <button className="btn btn-quiet" onClick={onPayments}><CircleDollarSign size={16}/> Recebimentos</button>
          <button className="btn btn-quiet" onClick={onContract}><FileText size={16}/> Ver contrato</button>
          <button className="btn btn-primary" onClick={onEdit}><Pencil size={16}/> Editar evento</button>
        </footer>
      </div>
    </div>
  )
}

function MenusView({ menus, services, setMenus, setServices, onNewMenu, notify }: {
  menus: MenuItem[]
  services: ServiceItem[]
  setMenus: React.Dispatch<React.SetStateAction<MenuItem[]>>
  setServices: React.Dispatch<React.SetStateAction<ServiceItem[]>>
  onNewMenu: () => void
  notify: (message: string) => void
}) {
  const [tab, setTab] = useState<'menus' | 'services'>('menus')
  const [editingMenu, setEditingMenu] = useState<MenuItem | null>(null)
  const [editingService, setEditingService] = useState<ServiceItem | 'new' | null>(null)
  const activeCount = menus.filter((menu) => menu.active !== false).length

  const deleteMenu = (id: string) => {
    if (!window.confirm('Excluir este cardápio permanentemente?')) return
    setMenus((current) => current.filter((item) => item.id !== id))
    notify('Cardápio removido.')
  }

  const toggleMenu = (menu: MenuItem) => {
    const active = menu.active !== false
    setMenus((current) => current.map((item) => item.id === menu.id ? { ...item, active: !active } : item))
    notify(active ? 'Cardápio desativado.' : 'Cardápio ativado.')
  }

  return (
    <>
      <div className="section-intro">
        <div><span className="eyebrow">CATÁLOGO</span><h2>Sua oferta, organizada.</h2><p>{activeCount} cardápios ativos para novas propostas. Edite preços e itens sem perder o histórico dos eventos.</p></div>
        {tab === 'menus' ? <button className="btn btn-primary" onClick={onNewMenu}><Plus size={17} /> Novo cardápio</button> : <button className="btn btn-primary" onClick={() => setEditingService('new')}><Plus size={17} /> Cadastrar serviço</button>}
      </div>
      <div className="tabs"><button className={tab === 'menus' ? 'active' : ''} onClick={() => setTab('menus')}>Cardápios <span>{menus.length}</span></button><button className={tab === 'services' ? 'active' : ''} onClick={() => setTab('services')}>Serviços adicionais <span>{services.length}</span></button></div>
      {tab === 'menus' ? (
        <div className="menu-grid">
          {menus.map((menu, index) => {
            const active = menu.active !== false
            return (
              <article className={active ? 'menu-card' : 'menu-card inactive'} key={menu.id}>
                <div className="menu-card-top">
                  <span className="menu-number">{String(index + 1).padStart(2, '0')}</span>
                  <div className="menu-card-badges"><span className={active ? 'status status--success' : 'status status--neutral'}>{active ? 'Ativo' : 'Inativo'}</span><span className="pill">{menu.category}</span></div>
                </div>
                <h3>{menu.name}</h3><p>{menu.description}</p>
                {menu.unitRestriction && <div className="menu-source-note"><MapPin size={13} /> {menu.unitRestriction}</div>}
                <div className="menu-items">{menu.items.slice(0, 6).map((item) => <span key={item}><Check size={13} />{item}</span>)}</div>
                {menu.sourceLabel && <small className="menu-source">Fonte: {menu.sourceLabel}</small>}
                <div className="menu-card-foot">
                  <div><span>Valor por pessoa</span><strong>{menu.pricePerPerson > 0 ? money(menu.pricePerPerson) : 'Definir no evento'} <small>{menu.pricePerPerson > 0 ? '/ pessoa' : ''}</small></strong></div>
                  <div className="menu-actions">
                    <button title="Editar" onClick={() => setEditingMenu(menu)}><PenLine size={16} /></button>
                    <button title={active ? 'Desativar' : 'Ativar'} onClick={() => toggleMenu(menu)}>{active ? <X size={16} /> : <CheckCircle2 size={16} />}</button>
                    <button className="danger" title="Remover" onClick={() => deleteMenu(menu.id)}><Trash2 size={16} /></button>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      ) : (
        <div className="service-list">
          {services.map((service) => (
            <div className="service-row" key={service.id}>
              <div className="service-icon"><Sparkles size={18} /></div>
              <div className="service-copy"><strong>{service.name}</strong><span>{service.description}</span></div>
              <div className="service-price"><strong>{service.price > 0 ? money(service.price) : 'A definir'}</strong><span>{service.pricing === 'person' ? 'por pessoa' : 'valor fixo'}</span></div>
              <button className="icon-button" title="Editar serviço" onClick={() => setEditingService(service)}><Pencil size={17} /></button>
              <button className="icon-button danger" onClick={() => setServices((current) => current.filter((item) => item.id !== service.id))}><Trash2 size={17} /></button>
            </div>
          ))}
        </div>
      )}
      {editingService && <ServiceEditor initial={editingService === 'new' ? undefined : editingService}
        onClose={() => setEditingService(null)} onSave={(updated) => {
          setServices((current) => current.some((item) => item.id === updated.id)
            ? current.map((item) => item.id === updated.id ? updated : item)
            : [...current, updated])
          setEditingService(null); notify('Serviço salvo no catálogo.')
        }} />}
      {editingMenu && (
        <MenuEditor
          initial={editingMenu}
          onClose={() => setEditingMenu(null)}
          onSave={(updated) => {
            setMenus((current) => current.map((item) => item.id === updated.id ? updated : item))
            setEditingMenu(null)
            notify('Cardápio atualizado.')
          }}
        />
      )}
    </>
  )
}

function ContractsView({ events, menus, services, onOpen, onArchive, onRestore }: {
  events: BuffetEvent[]
  menus: MenuItem[]
  services: ServiceItem[]
  onOpen: (id: string) => void
  onArchive: (id: string) => void
  onRestore: (id: string) => void
}) {
  const [showArchived, setShowArchived] = useState(false)
  const visible = events.filter((event) => Boolean(event.contractArchivedAt) === showArchived)
  return (
    <section className="panel table-panel">
      <div className="panel-toolbar"><div><span className="eyebrow">DOCUMENTOS</span><h2>Contratos</h2>
        <p className="muted">Exclua rascunhos ou arquive documentos assinados sem perder os registros.</p></div>
        <div className="contract-list-tabs">
          <button className={!showArchived ? 'active' : ''} onClick={() => setShowArchived(false)}>
            Ativos ({events.filter((event) => !event.contractArchivedAt).length})</button>
          <button className={showArchived ? 'active' : ''} onClick={() => setShowArchived(true)}>
            Excluídos / Arquivados ({events.filter((event) => event.contractArchivedAt).length})</button>
        </div>
      </div>
      <div className="contract-cards">
        {visible.map((event) => (
          <div className="contract-list-item" key={event.id}>
            <button className="contract-card" onClick={() => onOpen(event.id)}>
              <div className="contract-icon"><FileSignature size={22} /></div>
              <div className="contract-main"><span>{event.contractNumber}</span><strong>{event.clientName}</strong>
                <small>{dateBR(event.eventDate)} · {event.eventType}</small>
                {event.contractArchivedAt && <small>Motivo: {event.contractArchivedReason || 'Não informado'}</small>}</div>
              <div className="contract-value"><strong>{money(eventTotal(event, menus, services))}</strong>
                <span className={statusClass(event.contractStatus)}>{event.contractArchivedAt ? 'Arquivado · ' : ''}{event.contractStatus}</span></div>
              <ArrowUpRight size={18} className="contract-arrow" />
            </button>
            <div className="contract-list-controls">{showArchived ?
              <button className="btn btn-quiet" onClick={() => onRestore(event.id)}><Check size={15}/> Restaurar</button> :
              <button className="contract-list-delete" onClick={() => onArchive(event.id)}>
                <Trash2 size={16}/> {event.contractStatus === 'Assinado' ? 'Arquivar' : 'Excluir'}</button>}
            </div>
          </div>
        ))}
        {!visible.length && <p className="contract-empty">{showArchived ? 'Nenhum contrato arquivado.' : 'Nenhum contrato ativo.'}</p>}
      </div>
    </section>
  )
}

function AgendaView({ events }: { events: BuffetEvent[] }) {
  const [cursor, setCursor] = useState(() => new Date())
  const year = cursor.getFullYear()
  const month = cursor.getMonth()
  const firstDay = new Date(year, month, 1).getDay()
  const days = new Date(year, month + 1, 0).getDate()
  const cells = Array.from({ length: firstDay + days }, (_, index) => index < firstDay ? null : index - firstDay + 1)
  while (cells.length % 7) cells.push(null)

  const moveMonth = (amount: number) => setCursor(new Date(year, month + amount, 1))
  const monthLabel = cursor.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
  const monthEvents = events
    .filter((event) => {
      const date = new Date(event.eventDate + 'T12:00:00')
      return date.getMonth() === month && date.getFullYear() === year
    })
    .sort((a, b) => (a.eventDate + a.startTime).localeCompare(b.eventDate + b.startTime))

  return (
    <section className="panel calendar-panel">
      <div className="calendar-head">
        <div><span className="eyebrow">PLANEJAMENTO</span><h2>{monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1)}</h2></div>
        <div className="calendar-controls"><button onClick={() => moveMonth(-1)}><ChevronLeft size={18} /></button><button onClick={() => setCursor(new Date())}>Hoje</button><button onClick={() => moveMonth(1)}><ChevronRight size={18} /></button></div>
      </div>
      <div className="calendar-grid weekdays desktop-calendar">{['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((day) => <span key={day}>{day}</span>)}</div>
      <div className="calendar-grid desktop-calendar">
        {cells.map((day, index) => {
          const dayEvents = day ? events.filter((event) => {
            const date = new Date(event.eventDate + 'T12:00:00')
            return date.getDate() === day && date.getMonth() === month && date.getFullYear() === year
          }) : []
          return (
            <div className={day ? 'calendar-day' : 'calendar-day empty'} key={index}>
              {day && <span className="day-number">{day}</span>}
              {dayEvents.map((event) => <div className="calendar-event" key={event.id}><strong>{event.startTime}</strong><span>{event.clientName}</span></div>)}
            </div>
          )
        })}
      </div>
      <div className="mobile-agenda-list">
        {monthEvents.length ? monthEvents.map((event) => (
          <article className="mobile-agenda-item" key={event.id}>
            <div className="mobile-agenda-date">
              <strong>{new Date(event.eventDate + 'T12:00:00').getDate()}</strong>
              <span>{new Date(event.eventDate + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')}</span>
            </div>
            <div className="mobile-agenda-copy">
              <strong>{event.clientName}</strong>
              <span>{event.startTime} · {event.eventType}</span>
              <small>{event.venue}</small>
            </div>
            <span className={statusClass(event.contractStatus)}>{event.contractStatus}</span>
          </article>
        )) : <div className="mobile-agenda-empty">Nenhum evento neste mês.</div>}
      </div>
    </section>
  )
}

function SettingsView({ settings, setSettings, notify }: {
  settings: BusinessSettings
  setSettings: React.Dispatch<React.SetStateAction<BusinessSettings>>
  notify: (message: string) => void
}) {
  const [draft, setDraft] = useState(settings)
  const field = (key: keyof BusinessSettings, value: string) => setDraft((current) => ({ ...current, [key]: value }))
  return (
    <section className="settings-layout">
      <div className="section-intro"><div><span className="eyebrow">PERSONALIZAÇÃO</span><h2>Dados da empresa</h2><p>Estas informações aparecem automaticamente nos contratos gerados.</p></div></div>
      <div className="panel form-panel">
        <div className="form-section-title"><Building2 size={18} /><div><strong>Identificação</strong><span>Dados jurídicos e comerciais do buffet.</span></div></div>
        <div className="form-grid two">
          <Field label="Nome da marca" value={draft.businessName} onChange={(v) => field('businessName', v)} />
          <Field label="Razão social" value={draft.legalName} onChange={(v) => field('legalName', v)} />
          <Field label="CNPJ / CPF" value={draft.document} onChange={(v) => field('document', v)} />
          <Field label="Telefone principal" value={draft.phone} onChange={(v) => field('phone', v)} />
          <Field label="Telefone secundário" value={draft.secondaryPhone || ''} onChange={(v) => field('secondaryPhone', v)} />
          <Field label="E-mail" value={draft.email} onChange={(v) => field('email', v)} />
          <Field label="E-mail financeiro" value={draft.financeEmail || ''} onChange={(v) => field('financeEmail', v)} />
          <Field label="Cidade" value={draft.city} onChange={(v) => field('city', v)} />
          <Field label="Site" value={draft.website || ''} onChange={(v) => field('website', v)} />
          <Field label="Instagram" value={draft.instagram || ''} onChange={(v) => field('instagram', v)} />
          <div className="field span-2"><label>Endereço</label><input value={draft.address} onChange={(e) => field('address', e.target.value)} /></div>
        </div>
        <div className="form-section-title spaced"><FileText size={18} /><div><strong>Cláusulas padrão</strong><span>Textos utilizados em todos os novos contratos.</span></div></div>
        <div className="field"><label>Condições de pagamento</label><textarea value={draft.paymentTerms} onChange={(e) => field('paymentTerms', e.target.value)} /></div>
        <div className="field"><label>Cancelamento</label><textarea value={draft.cancellationTerms} onChange={(e) => field('cancellationTerms', e.target.value)} /></div>
        <div className="form-actions"><button className="btn btn-primary" onClick={() => { setSettings(draft); notify('Configurações salvas.') }}><Check size={17} /> Salvar alterações</button></div>
      </div>

      <div className="section-intro materials-heading"><div><span className="eyebrow">MATERIAIS OFICIAIS</span><h2>Modelos contratuais 2027</h2><p>Conteúdo estruturado a partir dos documentos operacionais enviados para a plataforma.</p></div></div>
      <div className="contract-template-grid">
        {contractTemplates.map((template) => (
          <article className="contract-template-card" key={template.id}>
            <div className="contract-template-card-head"><FileText size={20} /><span className="pill">{template.type === 'space-rental' ? 'Locação' : 'Serviços'}</span></div>
            <h3>{template.name}</h3>
            <p>{template.description}</p>
            <div className="template-facts">
              <span><strong>{template.clauses.length}</strong> cláusulas estruturadas</span>
              {template.extraGuestPrice && <span><strong>{money(template.extraGuestPrice)}</strong> convidado excedente</span>}
              {template.toleranceMinutes && <span><strong>{template.toleranceMinutes} min</strong> tolerância</span>}
              {template.overtimePenaltyPercent && <span><strong>{template.overtimePenaltyPercent}%</strong> multa por excedente</span>}
              {template.paymentScheduleSlots && <span><strong>{template.paymentScheduleSlots}</strong> linhas de parcelas/cheques</span>}
            </div>
            <details className="template-details">
              <summary>Ver conteúdo completo</summary>
              <div className="template-details-body">
                <p><strong>Financeiro:</strong> {template.financialEmail}</p>
                <p><strong>Formas de pagamento:</strong> {template.paymentMethods.join(', ')}</p>
                <p><strong>Cancelamento:</strong> {template.cancellationSummary}</p>
                {template.paymentData?.pixLabel && <p><strong>PIX:</strong> {template.paymentData.pixLabel}{template.paymentData.pixKey ? ' · ' + template.paymentData.pixKey : ' · chave não informada no documento'}</p>}
                <h4>Cláusulas</h4>
                <ol>{template.clauses.map((clause) => <li key={clause}>{clause}</li>)}</ol>
                {template.operationalNotes?.length ? <><h4>Orientações</h4><ul>{template.operationalNotes.map((item) => <li key={item}>{item}</li>)}</ul></> : null}
                {template.excludedItems?.length ? <><h4>Não inclusos</h4><ul>{template.excludedItems.map((item) => <li key={item}>{item}</li>)}</ul></> : null}
                {template.deliveryInstructions?.length ? <><h4>Entrega / atenção</h4><ul>{template.deliveryInstructions.map((item) => <li key={item}>{item}</li>)}</ul></> : null}
                {template.contacts?.length ? <><h4>Contatos do documento</h4><ul>{template.contacts.map((contact, index) => <li key={index}>{[contact.name, contact.phone, contact.note].filter(Boolean).join(' — ')}</li>)}</ul></> : null}
                {template.website && <p><strong>Site:</strong> {template.website}</p>}
                {template.socials?.length ? <p><strong>Redes:</strong> {template.socials.join(' · ')}</p> : null}
              </div>
            </details>
            {getSourceMaterialText(template.id) && (
              <details className="source-verbatim">
                <summary>Transcrição integral do DOCX</summary>
                <div className="source-verbatim-head"><FileText size={14} /><span>{getSourceMaterialText(template.id)?.fileName}</span></div>
                <pre>{getSourceMaterialText(template.id)?.text}</pre>
              </details>
            )}
            <small>Fonte: {template.sourceLabel}</small>
          </article>
        ))}
      </div>
    </section>
  )
}

function EventWizard({ events, clients, menus, services, settings, onClose, onSave, initial, initialClientId }: {
  events: BuffetEvent[]
  clients: Client[]
  menus: MenuItem[]
  services: ServiceItem[]
  settings: BusinessSettings
  onClose: () => void
  onSave: (event: BuffetEvent) => void | Promise<void>
  initial?: BuffetEvent
  initialClientId?: string
}) {
  const editing = Boolean(initial)
  const preselectedClient = clients.find((client) => client.id === (initial?.clientId || initialClientId))
  const [clientMode, setClientMode] = useState<'existing' | 'new'>(preselectedClient ? 'existing' : 'new')
  const [selectedClientId, setSelectedClientId] = useState(preselectedClient?.id || '')
  const [step, setStep] = useState(1)
  const [customServiceName, setCustomServiceName] = useState('')
  const [customServicePrice, setCustomServicePrice] = useState(0)
  const [customServiceQty, setCustomServiceQty] = useState(1)
  const [initialDepositDate, setInitialDepositDate] = useState(new Date().toISOString().slice(0, 10))
  const [form, setForm] = useState<BuffetEvent>(() => initial ? {
    ...initial,
    menuSelections: { ...(initial.menuSelections || {}) },
    serviceIds: [...initial.serviceIds],
    serviceItems: initial.serviceItems?.map((item) => ({ ...item })) ?? initial.serviceIds.flatMap((id) => {
      const service = services.find((item) => item.id === id)
      return service ? [{ ...service, serviceId: id, quantity: 1 }] : []
    }),
    paymentSchedule: initial.paymentSchedule?.map((entry) => ({ ...entry })) || Array.from({ length: 5 }, () => ({ date: '', checkNumber: '', amount: 0 }))
  } : ({
    id: uid('event'),
    contractNumber: contractSequence(events),
    clientId: preselectedClient?.id,
    clientName: preselectedClient?.name || '',
    clientDocument: preselectedClient?.document || '',
    clientRg: preselectedClient?.rg || '',
    clientAddress: preselectedClient?.address || '',
    clientEmail: preselectedClient?.email || '',
    clientPhone: preselectedClient?.phone || '',
    clientPhoneSecondary: preselectedClient?.phoneSecondary || '',
    venueMode: 'buffet',
    venueAddress: [settings.address, settings.city].filter(Boolean).join(', '),
    eventType: 'Casamento',
    eventDate: '',
    startTime: '18:00',
    endTime: '23:00',
    venue: settings.businessName,
    guests: 50,
    menuId: menus.find((menu) => menu.active !== false)?.id || menus[0]?.id || '',
    basePrice: 0,
    menuPricePerPerson: menus.find((menu) => menu.active !== false)?.pricePerPerson || 0,
    extraGuestAdvancePrice: menus.find((menu) => menu.active !== false)?.extraGuestAdvancePrice ??
      menus.find((menu) => menu.active !== false)?.pricePerPerson ?? 0,
    extraGuestEventDayPrice: menus.find((menu) => menu.active !== false)?.extraGuestEventDayPrice ??
      getContractTemplate(menus.find((menu) => menu.active !== false)?.contractTemplateId).extraGuestPrice ?? 0,
    extraGuestAdvanceDeadlineDays: 7,
    menuSelections: {},
    cakeDescription: '',
    contractTemplateId: menus.find((menu) => menu.active !== false)?.contractTemplateId || contractTemplates[0]?.id,
    paymentMethod: '',
    paymentSchedule: Array.from({ length: 5 }, () => ({ date: '', checkNumber: '', amount: 0 })),
    serviceItems: [],
    receivedPayments: [],
    serviceIds: [],
    notes: '',
    discount: 0,
    deposit: 0,
    status: 'Proposta',
    contractStatus: 'Rascunho',
    createdAt: new Date().toISOString()
  }))
  const set = <K extends keyof BuffetEvent>(key: K, value: BuffetEvent[K]) => setForm((current) => ({ ...current, [key]: value }))
  const total = eventTotal(form, menus, services)
  const selectedMenu = menus.find((menu) => menu.id === form.menuId)
  const selectedTemplate = getContractTemplate(form.contractTemplateId)
  const extraGuest = extraGuestPricing(form, selectedMenu, selectedTemplate)
  const normalizedForm: BuffetEvent = {
    ...form,
    extraGuestAdvancePrice: extraGuest.advance,
    extraGuestEventDayPrice: extraGuest.eventDay,
    extraGuestAdvanceDeadlineDays: extraGuest.deadlineDays
  }
  const compatibleContractTemplates = contractTemplates.filter((template) => form.menuId ? template.type === 'services' : template.type === 'space-rental')
  const isRental = selectedTemplate.type === 'space-rental'
  const venueRestricted = (isRental || Boolean(selectedMenu?.unitRestriction)) && form.venueMode !== undefined && form.venueMode !== 'buffet'
  const requiredChoicesComplete = (selectedMenu?.choiceGroups || []).filter((group) => group.required).every((group) => {
    const value = form.menuSelections?.[group.id]
    return Array.isArray(value) ? value.length > 0 : Boolean(value)
  })
  const canContinue = step === 1
    ? Boolean(form.clientName && form.eventDate && form.venue && form.guests)
    : step === 2
      ? (!venueRestricted && (isRental ? (form.basePrice ?? 0) > 0 : Boolean(form.menuId && (form.menuPricePerPerson ?? 0) > 0 && requiredChoicesComplete)))
      : true
  const toggleService = (service: ServiceItem) => {
    setForm((current) => {
      const selected = current.serviceItems || []
      const exists = selected.some((item) => item.serviceId === service.id)
      const next = exists ? selected.filter((item) => item.serviceId !== service.id)
        : [...selected, { ...service, serviceId: service.id, quantity: 1 }]
      return { ...current, serviceItems: next, serviceIds: next.map((item) => item.serviceId).filter((id): id is string => Boolean(id)) }
    })
  }
  const updateService = (id: string, patch: Partial<EventServiceItem>) =>
    set('serviceItems', (form.serviceItems || []).map((item) => item.id === id ? { ...item, ...patch } : item))
  const addCustomService = () => {
    if (!customServiceName.trim()) return
    set('serviceItems', [...(form.serviceItems || []), {
      id: uid('extra'), name: customServiceName.trim(), serviceId: undefined,
      description: 'Serviço contratado adicionalmente',
      price: Math.max(0, customServicePrice), quantity: Math.max(1, customServiceQty),
      pricing: 'fixed'
    }])
    setCustomServiceName(''); setCustomServicePrice(0); setCustomServiceQty(1)
  }
  const updatePaymentEntry = (index: number, key: 'date' | 'checkNumber' | 'amount', value: string | number) => {
    const current = form.paymentSchedule || Array.from({ length: 5 }, () => ({ date: '', checkNumber: '', amount: 0 }))
    const next = current.map((entry, entryIndex) => entryIndex === index ? { ...entry, [key]: value } : entry)
    set('paymentSchedule', next)
  }

  return (
    <div className="modal-backdrop">
      <div className="wizard">
        <div className="wizard-side">
          <div className="brand mini"><img className="brand-emblem" src={brandMark} alt="Buffet Akela" /><div><strong>{editing ? 'Editar evento' : 'Novo evento'}</strong><span>{form.contractNumber}</span></div></div>
          <div className="step-list">
            {[['01', 'Cliente & data'], ['02', 'Cardápio'], ['03', 'Serviços & valores']].map((item, index) => (
              <div className={step === index + 1 ? 'step active' : step > index + 1 ? 'step done' : 'step'} key={item[0]}>
                <span>{step > index + 1 ? <Check size={14} /> : item[0]}</span><strong>{item[1]}</strong>
              </div>
            ))}
          </div>
          <div className="wizard-total"><span>Valor estimado</span><strong>{money(total)}</strong><small>{form.guests} convidados</small></div>
        </div>
        <div className="wizard-main">
          <button className="modal-close" onClick={onClose}><X size={20} /></button>
          {editing && initial?.contractStatus === 'Assinado' && (
            <div className="signed-event-edit-warning"><ShieldCheck size={18}/><div><strong>Evento com contrato assinado</strong>
              <span>Você pode alterar data operacional, convidados, cardápio, serviços e demais dados do evento. A cópia contratual já assinada permanece congelada e não será reescrita.</span></div></div>
          )}
          {step === 1 && (
            <div className="wizard-content">
              <span className="eyebrow">PASSO 1 DE 3</span><h2>Comece pelo essencial.</h2><p className="lead">Selecione um cliente já cadastrado ou crie um novo e reserve a data do evento.</p>
              <div className="event-client-mode">
                <button className={clientMode === 'existing' ? 'active' : ''} type="button" disabled={!clients.length}
                  onClick={() => {
                    setClientMode('existing')
                    const client = clients.find((item) => item.id === selectedClientId) || clients[0]
                    if (client) { setSelectedClientId(client.id); setForm((current) => eventFromClient(current, client)) }
                  }}><Users size={16}/> Cliente existente</button>
                <button className={clientMode === 'new' ? 'active' : ''} type="button"
                  onClick={() => {
                    setClientMode('new'); setSelectedClientId('')
                    setForm((current) => ({ ...current, clientId: undefined, clientName: '', clientDocument: '',
                      clientRg: '', clientAddress: '', clientEmail: '', clientPhone: '', clientPhoneSecondary: '' }))
                  }}><Plus size={16}/> Novo cliente</button>
              </div>
              {clientMode === 'existing' && clients.length > 0 && <div className="client-existing-picker">
                <label>Cliente cadastrado</label>
                <select value={selectedClientId} onChange={(e) => {
                  const client = clients.find((item) => item.id === e.target.value)
                  setSelectedClientId(e.target.value)
                  if (client) setForm((current) => eventFromClient(current, client))
                }}>
                  <option value="">Selecione um cliente</option>
                  {clients.slice().sort((a,b) => a.name.localeCompare(b.name, 'pt-BR')).map((client) =>
                    <option key={client.id} value={client.id}>{client.name}{client.document ? ' · ' + client.document : ''}</option>)}
                </select>
                <small>Os dados abaixo são preenchidos automaticamente. Se você alterá-los e salvar o evento, o cadastro do cliente também será atualizado.</small>
              </div>}
              {!clients.length && clientMode === 'new' && <p className="client-picker-empty">Nenhum cliente cadastrado ainda. Preencha os dados abaixo; ele será salvo automaticamente ao criar o evento.</p>}
              <div className="form-grid two">
                <Field label="Nome do cliente *" value={form.clientName} onChange={(v) => set('clientName', v)} placeholder="Nome do contratante" />
                <Field label="CPF / CNPJ" value={form.clientDocument} onChange={(v) => set('clientDocument', v)} placeholder="Documento" />
                <Field label="RG" value={form.clientRg || ''} onChange={(v) => set('clientRg', v)} placeholder="RG do contratante" />
                <Field label="E-mail" value={form.clientEmail} onChange={(v) => set('clientEmail', v)} type="email" />
                <Field label="WhatsApp principal" value={form.clientPhone} onChange={(v) => set('clientPhone', v)} placeholder="(11) 99999-9999" />
                <Field label="Telefone adicional / WhatsApp de reserva" value={form.clientPhoneSecondary || ''} onChange={(v) => set('clientPhoneSecondary', v)} placeholder="(11) 98888-8888" />
                <div className="field"><label>Endereço do contratante</label><input value={form.clientAddress || ''} onChange={(e) => set('clientAddress', e.target.value)} placeholder="Rua, número, bairro e cidade" /></div>
                <div className="field"><label>Tipo de evento</label><select value={form.eventType} onChange={(e) => set('eventType', e.target.value)}>{eventTypes.map((type) => <option key={type}>{type}</option>)}</select></div>
                <Field label="Data *" value={form.eventDate} onChange={(v) => set('eventDate', v)} type="date" />
                <Field label="Horário inicial" value={form.startTime} onChange={(v) => set('startTime', v)} type="time" />
                <Field label="Horário final" value={form.endTime} onChange={(v) => set('endTime', v)} type="time" />
                <div className="field span-2"><label>Local do evento *</label><select value={form.venueMode || 'other'} onChange={(e) => {
                  const mode = e.target.value as NonNullable<BuffetEvent['venueMode']>
                  setForm((prev) => ({ ...prev, venueMode: mode,
                    venue: mode === 'buffet' ? settings.businessName : mode === 'offsite' ? 'Atendimento a domicílio' : '',
                    venueAddress: mode === 'buffet' ? [settings.address, settings.city].filter(Boolean).join(', ') : '' }))
                }}><option value="buffet">{settings.businessName} — sede</option><option value="offsite">A domicílio</option><option value="other">Outro espaço / endereço personalizado</option></select></div>
                <Field label="Local / nome do espaço" value={form.venue} onChange={(v) => set('venue', v)} placeholder="Buffet Akela ou domicílio" />
                <div className="field span-2"><label>Endereço do evento</label><input value={form.venueAddress || ''} onChange={(e) => set('venueAddress', e.target.value)} placeholder="Rua, número, bairro, cidade" /></div>
                <Field label="Número de convidados *" value={String(form.guests)} onChange={(v) => set('guests', Math.max(1, Number(v)))} type="number" />
              </div>
              {form.eventType === 'Aniversário' && (
                <>
                  <div className="form-section-title spaced"><Users size={18} /><div><strong>Dados do aniversariante</strong><span>Campos presentes nos materiais oficiais do Buffet Akela.</span></div></div>
                  <div className="form-grid two compact">
                    <Field label="Aniversariante" value={form.celebrantName || ''} onChange={(v) => set('celebrantName', v)} />
                    <Field label="Idade" value={form.celebrantAge || ''} onChange={(v) => set('celebrantAge', v)} />
                    <Field label="Tema" value={form.theme || ''} onChange={(v) => set('theme', v)} />
                    <Field label="Pai" value={form.fatherName || ''} onChange={(v) => set('fatherName', v)} />
                    <Field label="Mãe" value={form.motherName || ''} onChange={(v) => set('motherName', v)} />
                    <Field label="Irmãos" value={form.siblings || ''} onChange={(v) => set('siblings', v)} />
                  </div>
                </>
              )}
            </div>
          )}
          {step === 2 && (
            <div className="wizard-content">
              <span className="eyebrow">PASSO 2 DE 3</span><h2>Escolha a experiência.</h2><p className="lead">Selecione um cardápio ou utilize o modelo oficial de locação do espaço.</p>
              <div className="wizard-menu-grid">
                <button className={isRental && !form.menuId ? 'select-menu active rental-option' : 'select-menu rental-option'} onClick={() => setForm((current) => ({
                  ...current,
                  menuId: '',
                  basePrice: current.basePrice || 0,
                  menuPricePerPerson: 0,
                  menuSelections: {},
                  contractTemplateId: 'akela-space-rental-2027'
                }))}>
                  <div className="select-check">{isRental && !form.menuId && <Check size={14} />}</div>
                  <span>LOCAÇÃO · 2027</span><h3>Locação do Espaço</h3><p>Reserva da sede com regras próprias para montagem, desmontagem e tempo excedente.</p>
                  <small className="menu-unit-note">Jardim Marisa · SP</small>
                  <div className="select-price"><strong>Definir valor</strong><span>fixo</span></div>
                </button>
                {menus.filter((menu) => menu.active !== false).map((menu) => (
                  <button className={form.menuId === menu.id ? 'select-menu active' : 'select-menu'} key={menu.id} onClick={() => setForm((current) => ({
                    ...current,
                    menuId: menu.id,
                    basePrice: 0,
                    menuPricePerPerson: menu.pricePerPerson,
                    extraGuestAdvancePrice: menu.extraGuestAdvancePrice ?? menu.pricePerPerson,
                    extraGuestEventDayPrice: menu.extraGuestEventDayPrice ??
                      getContractTemplate(menu.contractTemplateId || current.contractTemplateId).extraGuestPrice ??
                      menu.pricePerPerson,
                    extraGuestAdvanceDeadlineDays: 7,
                    menuSelections: {},
                    contractTemplateId: menu.contractTemplateId || current.contractTemplateId
                  }))}>
                    <div className="select-check">{form.menuId === menu.id && <Check size={14} />}</div>
                    <span>{menu.category}</span><h3>{menu.name}</h3><p>{menu.description}</p>
                    {menu.unitRestriction && <small className="menu-unit-note">{menu.unitRestriction}</small>}
                    <div className="select-price"><strong>{menu.pricePerPerson > 0 ? money(menu.pricePerPerson) : 'Definir valor'}</strong><span>/ pessoa</span></div>
                  </button>
                ))}
              </div>
              {venueRestricted && <p className="finance-notice">Este pacote ou locação exige a sede indicada no material original. Selecione Buffet Akela como local ou utilize outro cardápio compatível com atendimento externo.</p>}
              {form.venueMode === 'offsite' && !venueRestricted && <p className="finance-notice">Atendimento a domicílio: revise as cláusulas do contrato sobre uso da sede no editor antes de enviá-lo ao cliente.</p>}
              {isRental && !form.menuId && (
                <div className="material-config rental-config">
                  <div className="form-section-title spaced"><FileText size={18} /><div><strong>Configurar locação do espaço</strong><span>Baseado no contrato oficial de locação 2027.</span></div></div>
                  <div className="form-grid two compact">
                    <Field label="Valor fixo da locação *" value={String(form.basePrice || 0)} onChange={(v) => set('basePrice', Math.max(0, Number(v)))} type="number" prefix="R$" />
                    <div className="field"><label>Modelo contratual</label><input value="Locação do Espaço 2027" disabled /></div>
                  </div>
                  <div className="rental-rules">
                    <span><strong>Montagem e desmontagem</strong> dentro do intervalo contratado.</span>
                    <span><strong>Tempo excedente</strong> acréscimo proporcional + multa de 10%.</span>
                    <span><strong>Cancelamento</strong> retenção de 50% até 90 dias; após, retenção integral.</span>
                  </div>
                </div>
              )}
              {selectedMenu && !isRental && (
                <div className="material-config">
                  <div className="form-section-title spaced"><UtensilsCrossed size={18} /><div><strong>Configurar {selectedMenu.name}</strong><span>{selectedMenu.sourceLabel || 'Cardápio cadastrado'}</span></div></div>
                  <div className="form-grid two compact">
                    <Field label="Valor por pessoa *" value={String(form.menuPricePerPerson ?? selectedMenu.pricePerPerson ?? 0)} onChange={(v) => set('menuPricePerPerson', Math.max(0, Number(v)))} type="number" prefix="R$" />
                    <div className="field"><label>Modelo contratual vinculado</label><select value={form.contractTemplateId || ''} onChange={(e) => set('contractTemplateId', e.target.value)}>{compatibleContractTemplates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}</select></div>
                    <div className="extra-guest-config span-2">
                      <div className="form-section-title"><Users size={17}/><div><strong>Convidados excedentes</strong><span>Valores puxados automaticamente para o evento e para as condições comerciais do contrato.</span></div></div>
                      <div className="form-grid two compact">
                        <Field label={'Adicional por pessoa até ' + extraGuest.deadlineDays + ' dias antes'} value={String(extraGuest.advance)}
                          onChange={(v) => set('extraGuestAdvancePrice', Math.max(0, Number(v)))} type="number" prefix="R$" />
                        <Field label="Excedente por pessoa no dia da festa" value={String(extraGuest.eventDay)}
                          onChange={(v) => set('extraGuestEventDayPrice', Math.max(0, Number(v)))} type="number" prefix="R$" />
                        <Field label="Prazo do valor antecipado (dias)" value={String(extraGuest.deadlineDays)}
                          onChange={(v) => set('extraGuestAdvanceDeadlineDays', Math.max(1, Math.floor(Number(v) || 7)))} type="number" />
                      </div>
                      <p>Até o prazo acima, o acréscimo usa o primeiro valor. Excedentes identificados no dia da festa usam o segundo valor, que pode ser mais alto.</p>
                    </div>
                    {selectedMenu.choiceGroups?.map((group) => {
                      const currentValue = form.menuSelections?.[group.id]
                      if (group.id === 'pasta' || group.id === 'sauce') {
                        const chosen = Array.isArray(currentValue) ? currentValue : currentValue ? [String(currentValue)] : []
                        return <div className="field span-2" key={group.id}>
                          <label>{group.label}</label>
                          <div className="dual-choice">
                            {[0, 1].map((slot) => <div className="field" key={slot}>
                              <label>{group.id === 'pasta' ? 'Massa' : 'Molho'} {slot + 1}{slot === 0 ? ' *' : ' (opcional)'}</label>
                              <select value={chosen[slot] || ''} onChange={(e) => {
                                const changed = [...chosen]; changed[slot] = e.target.value
                                set('menuSelections', { ...(form.menuSelections || {}), [group.id]: changed.filter(Boolean) })
                              }}>
                                <option value="">Selecionar</option>
                                {group.options.filter((option) => !chosen.includes(option) || chosen[slot] === option)
                                  .map((option) => <option key={option} value={option}>{option}</option>)}
                              </select>
                            </div>)}
                          </div>
                          {group.note && <small className="field-note">{group.note}</small>}
                        </div>
                      }
                      if (group.multiple) {
                        const selectedValues = Array.isArray(currentValue) ? currentValue : currentValue ? [String(currentValue)] : []
                        return (
                          <div className="field span-2 material-multi-field" key={group.id}>
                            <label>{group.label}{group.required ? ' *' : ''}</label>
                            <div className="material-check-grid">
                              {group.options.map((option) => {
                                const checked = selectedValues.includes(option)
                                return (
                                  <label className={checked ? 'material-check active' : 'material-check'} key={option}>
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      disabled={!checked && Boolean(group.maxSelections && selectedValues.length >= group.maxSelections)}
                                      onChange={() => set('menuSelections', {
                                        ...(form.menuSelections || {}),
                                        [group.id]: checked ? selectedValues.filter((value) => value !== option) : [...selectedValues, option].slice(0, group.maxSelections ?? 99)
                                      })}
                                    />
                                    <span>{option}</span>
                                  </label>
                                )
                              })}
                            </div>
                            {group.note && <small className="field-note">{group.note}</small>}
                          </div>
                        )
                      }
                      return (
                        <div className="field" key={group.id}>
                          <label>{group.label}{group.required ? ' *' : ''}</label>
                          <select value={typeof currentValue === 'string' ? currentValue : ''} onChange={(e) => set('menuSelections', { ...(form.menuSelections || {}), [group.id]: e.target.value })}>
                            <option value="">Selecionar</option>
                            {group.options.map((option) => <option key={option} value={option}>{option}</option>)}
                          </select>
                          {group.note && <small className="field-note">{group.note}</small>}
                        </div>
                      )
                    })}
                    {selectedMenu.cakeFieldLabel && <Field label={selectedMenu.cakeFieldLabel} value={form.cakeDescription || ''} onChange={(v) => set('cakeDescription', v)} placeholder="Descreva sabor, acabamento ou observação conforme combinado" />}
                  </div>
                  <div className="material-summary">
                    {selectedMenu.sections?.map((section) => <div key={section.title}><strong>{section.title}</strong><span>{section.items.join(' · ')}</span></div>)}
                  </div>
                </div>
              )}
            </div>
          )}
          {step === 3 && (
            <div className="wizard-content">
              <span className="eyebrow">PASSO 3 DE 3</span><h2>Feche os detalhes.</h2><p className="lead">Inclua opcionais, sinal e confirme o padrão contratual antes de gerar os documentos.</p>
              <div className="contract-template-preview">
                <div><FileText size={18} /><span><strong>{selectedTemplate.name}</strong><small>{selectedTemplate.description}</small></span></div>
                <span className="pill">{selectedTemplate.type === 'space-rental' ? 'Locação' : 'Prestação de serviços'}</span>
                <p>{selectedTemplate.cancellationSummary}</p>
                <div className="field span-2 contract-template-picker">
                  <label>Contrato a utilizar *</label>
                  <select value={form.contractTemplateId || ''} onChange={(e) => set('contractTemplateId', e.target.value)}>
                    {compatibleContractTemplates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
                  </select>
                  <small>Você pode escolher o padrão contratual antes de salvar o evento. O texto poderá ser personalizado depois no editor do contrato.</small>
                </div>
              </div>
              <div className="service-select-list">
                <div className="form-section-title"><Sparkles size={18} /><div><strong>Serviços terceirizados e opcionais</strong><span>Selecione item a item; o valor e quantidade podem ser ajustados neste evento.</span></div></div>
                {services.map((service) => {
                  const selected = (form.serviceItems || []).find((item) => item.serviceId === service.id)
                  return <div className="service-edit-card" key={service.id}>
                    <button className={selected ? 'service-select active' : 'service-select'} onClick={() => toggleService(service)}>
                      <div className="checkbox">{selected && <Check size={14} />}</div>
                      <div><strong>{service.name}</strong><span>{service.description}</span></div>
                      <strong>{money(selected?.price ?? service.price)} <small>{service.pricing === 'person' ? '/pessoa' : ''}</small></strong>
                    </button>
                    {selected && <div className="service-edit-fields">
                      <div className="field"><label>Valor {selected.pricing === 'person' ? 'por pessoa' : 'unitário'} (R$)</label>
                        <input type="number" min="0" step="0.01" value={selected.price} onChange={(e) => updateService(selected.id, { price: Math.max(0, Number(e.target.value)) })} />
                      </div>
                      <div className="field"><label>Quantidade</label>
                        <input type="number" min="1" step="1" value={selected.quantity} onChange={(e) => updateService(selected.id, { quantity: Math.max(1, Math.floor(Number(e.target.value))) })} />
                      </div>
                    </div>}
                  </div>
                })}
                {(form.serviceItems || []).filter((item) => !item.serviceId).map((item) => (
                  <div className="service-edit-card" key={item.id}>
                    <div className="service-custom-heading"><strong>{item.name}</strong>
                      <button className="icon-button danger" aria-label={'Excluir ' + item.name} onClick={() => set('serviceItems', (form.serviceItems || []).filter((current) => current.id !== item.id))}><Trash2 size={17} /></button>
                    </div>
                    <div className="service-edit-fields">
                      <Field label="Valor unitário (R$)" type="number" value={String(item.price)} onChange={(v) => updateService(item.id, { price: Math.max(0, Number(v)) })} />
                      <Field label="Quantidade" type="number" value={String(item.quantity)} onChange={(v) => updateService(item.id, { quantity: Math.max(1, Math.floor(Number(v))) })} />
                    </div>
                  </div>
                ))}
                <div className="service-custom-add">
                  <strong>Outro serviço personalizado</strong>
                  <div className="form-grid two">
                    <Field label="Nome do serviço" value={customServiceName} onChange={setCustomServiceName} placeholder="Ex.: banda, decoração extra" />
                    <Field label="Valor unitário (R$)" type="number" value={String(customServicePrice)} onChange={(v) => setCustomServicePrice(Math.max(0, Number(v)))} />
                    <Field label="Quantidade" type="number" value={String(customServiceQty)} onChange={(v) => setCustomServiceQty(Math.max(1, Math.floor(Number(v))))} />
                  </div>
                  <button className="btn btn-quiet" onClick={addCustomService} disabled={!customServiceName.trim()}><Plus size={16} /> Adicionar serviço</button>
                </div>
              </div>
              <div className="payment-config">
                <div className="form-section-title spaced"><CircleDollarSign size={18} /><div><strong>Pagamento conforme documento</strong><span>{selectedTemplate.sourceLabel}</span></div></div>
                <div className="form-grid two compact">
                  <div className="field">
                    <label>Forma de pagamento</label>
                    <select value={form.paymentMethod || ''} onChange={(e) => setForm((current) => ({ ...current, paymentMethod: e.target.value,
                        receivedPayments: current.receivedPayments?.map((item) => item.id === 'initial-' + current.id ? { ...item, method: e.target.value } : item) }))}>
                      <option value="">Selecionar / definir depois</option>
                      {selectedTemplate.paymentMethods.map((method) => <option key={method} value={method}>{method}</option>)}
                    </select>
                  </div>
                  <div className="field"><label>E-mail financeiro do modelo</label><input value={selectedTemplate.financialEmail} disabled /></div>
                </div>
                {selectedTemplate.paymentScheduleSlots ? (
                  <details className="payment-schedule-optional"><summary>Planejar parcelas ou cheques (opcional)</summary>
                  <div className="payment-schedule">
                    <div className="payment-schedule-head"><span>Parcela</span><span>Data</span><span>Nº do cheque</span><span>Valor</span></div>
                    {Array.from({ length: selectedTemplate.paymentScheduleSlots }).map((_, index) => {
                      const entry = form.paymentSchedule?.[index] || { date: '', checkNumber: '', amount: 0 }
                      return (
                        <div className="payment-schedule-row" key={index}>
                          <strong>{index + 1}</strong>
                          <input type="date" value={entry.date} onChange={(e) => updatePaymentEntry(index, 'date', e.target.value)} />
                          <input value={entry.checkNumber} onChange={(e) => updatePaymentEntry(index, 'checkNumber', e.target.value)} placeholder="Número" />
                          <input type="number" min="0" step="0.01" value={entry.amount || ''} onChange={(e) => updatePaymentEntry(index, 'amount', Number(e.target.value))} placeholder="R$ 0,00" />
                        </div>
                      )
                    })}
                    <small>O documento original prevê até cinco parcelas. Somente os pagamentos lançados em Recebimentos serão marcados como pagos.</small>
                  </div></details>
                ) : null}
                {selectedTemplate.paymentData?.pixLabel && (
                  <div className="payment-material-note"><strong>PIX / Dados do documento</strong><span>{selectedTemplate.paymentData.pixLabel}{selectedTemplate.paymentData.pixKey ? ' · ' + selectedTemplate.paymentData.pixKey : ' · chave não informada no documento'}</span></div>
                )}
                {selectedTemplate.paymentData?.proofInstructions?.map((instruction) => <p className="payment-instruction" key={instruction}>{instruction}</p>)}
              </div>
              <div className="form-grid two compact">
                <Field label="Desconto" value={String(form.discount)} onChange={(v) => set('discount', Number(v))} type="number" prefix="R$" />
                {!editing ? <>
                  <Field label="Sinal inicial recebido (R$)" value={String(form.deposit)} type="number" prefix="R$"
                    onChange={(v) => setForm((current) => ({ ...current, deposit: Math.max(0, Number(v)),
                      receivedPayments: Number(v) > 0 ? [{ id: 'initial-' + current.id, date: initialDepositDate,
                        amount: Math.max(0, Number(v)), method: current.paymentMethod || 'A confirmar', notes: 'Sinal inicial' }] : [] }))} />
                  <Field label="Data do sinal inicial" value={initialDepositDate} type="date" onChange={(v) => {
                    setInitialDepositDate(v)
                    setForm((current) => ({ ...current, receivedPayments: current.receivedPayments?.map((item) =>
                      item.id === 'initial-' + current.id ? { ...item, date: v } : item) }))
                  }} />
                </> : <div className="field"><label>Recebimentos</label><p className="field-note">Para adicionar, alterar ou excluir pagamentos, salve o evento e utilize o botão Recebimentos.</p></div>}
                <div className="field span-2"><label>Observações do evento</label><textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Restrições alimentares, detalhes de montagem, horários..." /></div>
              </div>
            </div>
          )}
          <div className="wizard-actions">
            <button className="btn btn-quiet" onClick={() => step === 1 ? onClose() : setStep(step - 1)}>{step === 1 ? 'Cancelar' : 'Voltar'}</button>
            {step < 3 ? <button className="btn btn-primary" disabled={!canContinue} onClick={() => setStep(step + 1)}>Continuar <ChevronRight size={17} /></button> : <button className="btn btn-primary" onClick={() => onSave(normalizedForm)}><FileSignature size={17} /> {editing ? 'Salvar alterações' : 'Gerar evento e contrato'}</button>}
          </div>
        </div>
      </div>
    </div>
  )
}

function MenuEditor({ onClose, onSave, initial }: { onClose: () => void; onSave: (menu: MenuItem) => void; initial?: MenuItem }) {
  const [name, setName] = useState(initial?.name || '')
  const [category, setCategory] = useState(initial?.category || 'Personalizado')
  const [description, setDescription] = useState(initial?.description || '')
  const [price, setPrice] = useState(initial?.pricePerPerson || 0)
  const [extraAdvancePrice, setExtraAdvancePrice] = useState(initial?.extraGuestAdvancePrice ?? initial?.pricePerPerson ?? 0)
  const [extraEventDayPrice, setExtraEventDayPrice] = useState(initial?.extraGuestEventDayPrice ??
    getContractTemplate(initial?.contractTemplateId).extraGuestPrice ?? 0)
  const [items, setItems] = useState(initial?.items.join(', ') || '')
  const [cakeFieldLabel, setCakeFieldLabel] = useState(initial?.cakeFieldLabel || '')
  const [unitRestriction, setUnitRestriction] = useState(initial?.unitRestriction || '')
  const [sectionsText, setSectionsText] = useState((initial?.sections || []).map((section) => section.title + ' | ' + section.items.join('; ')).join('\n'))
  const [choicesText, setChoicesText] = useState((initial?.choiceGroups || []).map((group) => {
    const flags = [group.required ? '[obrigatória]' : '', group.multiple ? '[múltipla]' : ''].filter(Boolean).join(' ')
    return group.label + (flags ? ' ' + flags : '') + ' | ' + group.options.join('; ')
  }).join('\n'))
  const [includedText, setIncludedText] = useState((initial?.includedServices || []).join('\n'))
  const [includedNotesText, setIncludedNotesText] = useState((initial?.includedNotes || []).join('\n'))
  const [excludedText, setExcludedText] = useState((initial?.excludedItems || []).join('\n'))
  const [deliveryText, setDeliveryText] = useState((initial?.deliveryInstructions || []).join('\n'))
  const [contactsText, setContactsText] = useState((initial?.contacts || []).map((contact) => [contact.name || '', contact.phone, contact.note || ''].join(' | ')).join('\n'))
  const [socialsText, setSocialsText] = useState((initial?.socials || []).join('\n'))
  const [website, setWebsite] = useState(initial?.website || '')

  const lines = (value: string) => value.split('\n').map((item) => item.trim()).filter(Boolean)

  const save = () => {
    const sections = lines(sectionsText).map((line) => {
      const [title, ...rest] = line.split('|')
      return { title: title.trim(), items: rest.join('|').split(';').map((item) => item.trim()).filter(Boolean) }
    })
    const choiceGroups = lines(choicesText).map((line, index) => {
      const [rawLabel, ...rest] = line.split('|')
      const existing = initial?.choiceGroups?.[index]
      const required = rawLabel.includes('[obrigatória]')
      const multiple = rawLabel.includes('[múltipla]')
      const label = rawLabel.replace('[obrigatória]', '').replace('[múltipla]', '').trim()
      return {
        id: existing?.id || 'choice-' + (index + 1),
        label,
        options: rest.join('|').split(';').map((item) => item.trim()).filter(Boolean),
        required,
        multiple,
        maxSelections: existing?.maxSelections,
        note: existing?.note
      }
    })
    const contacts = lines(contactsText).map((line) => {
      const [namePart = '', phone = '', note = ''] = line.split('|').map((item) => item.trim())
      return { name: namePart || undefined, phone, note: note || undefined }
    }).filter((contact) => contact.phone)

    onSave({
      ...(initial || {}),
      id: initial?.id || uid('menu'),
      name,
      category,
      description,
      pricePerPerson: price,
      extraGuestAdvancePrice: Math.max(0, extraAdvancePrice),
      extraGuestEventDayPrice: Math.max(0, extraEventDayPrice),
      items: items.split(',').map((item) => item.trim()).filter(Boolean),
      cakeFieldLabel: cakeFieldLabel || undefined,
      unitRestriction: unitRestriction || undefined,
      sections,
      choiceGroups,
      includedServices: lines(includedText),
      includedNotes: lines(includedNotesText),
      excludedItems: lines(excludedText),
      deliveryInstructions: lines(deliveryText),
      contacts,
      socials: lines(socialsText),
      website: website || undefined,
      active: initial?.active ?? true
    })
  }

  return (
    <div className="modal-backdrop">
      <div className="simple-modal material-editor-modal">
        <button className="modal-close" onClick={onClose}><X size={20} /></button>
        <span className="eyebrow">{initial ? 'EDITAR CARDÁPIO' : 'NOVO ITEM DE CATÁLOGO'}</span>
        <h2>{initial ? 'Editar cardápio completo' : 'Criar cardápio'}</h2>
        <p className="lead">{initial ? 'Todos os campos estruturados do material podem ser alterados. Eventos e documentos já compartilhados continuam preservados.' : 'Cadastre uma opção para reutilizar em qualquer evento.'}</p>

        <div className="material-editor-section">
          <strong>Informações principais</strong>
          <div className="form-grid two">
            <Field label="Nome" value={name} onChange={setName} />
            <Field label="Categoria" value={category} onChange={setCategory} />
            <Field label="Valor por pessoa" value={String(price)} onChange={(v) => setPrice(Number(v))} type="number" />
            <Field label="Adicional por pessoa até 7 dias antes" value={String(extraAdvancePrice)}
              onChange={(v) => setExtraAdvancePrice(Math.max(0, Number(v)))} type="number" />
            <Field label="Excedente por pessoa no dia da festa" value={String(extraEventDayPrice)}
              onChange={(v) => setExtraEventDayPrice(Math.max(0, Number(v)))} type="number" />
            <Field label="Restrição de unidade" value={unitRestriction} onChange={setUnitRestriction} />
            <Field label="Campo de bolo" value={cakeFieldLabel} onChange={setCakeFieldLabel} />
            <Field label="Website do material" value={website} onChange={setWebsite} />
            <div className="field span-2"><label>Descrição</label><textarea value={description} onChange={(e) => setDescription(e.target.value)} /></div>
            <div className="field span-2"><label>Resumo de itens <span>— separe por vírgulas</span></label><textarea value={items} onChange={(e) => setItems(e.target.value)} /></div>
          </div>
        </div>

        <div className="material-editor-section">
          <strong>Composição e escolhas</strong>
          <div className="field"><label>Seções do cardápio <span>— uma por linha: Título | item 1; item 2</span></label><textarea className="tall-textarea" value={sectionsText} onChange={(e) => setSectionsText(e.target.value)} /></div>
          <div className="field"><label>Escolhas configuráveis <span>— Label [obrigatória] [múltipla] | opção 1; opção 2</span></label><textarea className="tall-textarea" value={choicesText} onChange={(e) => setChoicesText(e.target.value)} /></div>
        </div>

        <div className="material-editor-section">
          <strong>Inclusos, exclusões e operação</strong>
          <div className="form-grid two">
            <div className="field"><label>Itens incluídos <span>— um por linha</span></label><textarea className="tall-textarea" value={includedText} onChange={(e) => setIncludedText(e.target.value)} /></div>
            <div className="field"><label>Itens não incluídos <span>— um por linha</span></label><textarea className="tall-textarea" value={excludedText} onChange={(e) => setExcludedText(e.target.value)} /></div>
            <div className="field"><label>Notas e alertas <span>— um por linha</span></label><textarea className="tall-textarea" value={includedNotesText} onChange={(e) => setIncludedNotesText(e.target.value)} /></div>
            <div className="field"><label>Entrega / instruções <span>— uma por linha</span></label><textarea className="tall-textarea" value={deliveryText} onChange={(e) => setDeliveryText(e.target.value)} /></div>
            <div className="field"><label>Contatos <span>— Nome | Telefone | Observação</span></label><textarea value={contactsText} onChange={(e) => setContactsText(e.target.value)} /></div>
            <div className="field"><label>Redes sociais <span>— uma por linha</span></label><textarea value={socialsText} onChange={(e) => setSocialsText(e.target.value)} /></div>
          </div>
        </div>

        {initial?.sourceLabel && <div className="material-source-lock"><FileText size={16} /><span><strong>Fonte documental</strong><small>{initial.sourceLabel}. A referência de origem é preservada mesmo após edição.</small></span></div>}
        <div className="form-actions"><button className="btn btn-quiet" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={!name} onClick={save}>Salvar cardápio completo</button></div>
      </div>
    </div>
  )
}

function QuoteModal({ event, menus, services, settings, onClose, onUpdate, notify }: {
  event: BuffetEvent
  menus: MenuItem[]
  services: ServiceItem[]
  settings: BusinessSettings
  onClose: () => void
  onUpdate: (patch: Partial<BuffetEvent>) => void
  notify: (message: string) => void
}) {
  const [sharing, setSharing] = useState(false)
  const [contactPhone, setContactPhone] = useState(event.clientPhone || event.clientPhoneSecondary || '')
  const menu = menus.find((item) => item.id === event.menuId)
  const selectedServices = eventServices(event, services)
  const baseContractTemplate = getContractTemplate(event.contractTemplateId || menu?.contractTemplateId)
  const contractTemplate: ContractTemplate = {
    ...baseContractTemplate,
    sourceText: getSourceMaterialText(baseContractTemplate.id)?.text || baseContractTemplate.sourceText
  }
  const total = eventTotal(event, menus, services)

  const createQuoteLink = async () => {
    if (event.quoteUrl && event.quoteToken) return event.quoteUrl
    setSharing(true)
    try {
      const response = await fetch('/api/quotes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event, menu, services: selectedServices, settings, total, contractTemplate })
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Não foi possível gerar o orçamento.')
      onUpdate({ quoteToken: data.token, quoteUrl: data.url, quoteSharedAt: new Date().toISOString() })
      notify('Orçamento online criado.')
      return data.url as string
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Falha ao gerar orçamento.')
      return ''
    } finally {
      setSharing(false)
    }
  }

  const copyLink = async () => {
    const url = await createQuoteLink()
    if (!url) return
    await navigator.clipboard.writeText(url)
    notify('Link do orçamento copiado.')
  }

  const openQuote = async () => {
    const popup = window.open('about:blank', '_blank')
    const url = await createQuoteLink()
    if (!url) {
      popup?.close()
      return
    }
    if (popup) {
      popup.opener = null
      popup.location.replace(url)
    } else {
      await navigator.clipboard.writeText(url)
      notify('Link copiado. O navegador bloqueou a nova aba.')
    }
  }

  const sendWhatsApp = async () => {
    const popup = window.open('about:blank', '_blank')
    const url = await createQuoteLink()
    if (!url) {
      popup?.close()
      return
    }
    const text = 'Olá, ' + event.clientName + '! Preparamos seu orçamento para ' + event.eventType + '. Confira todos os detalhes aqui: ' + url
    const phone = phoneDigits(contactPhone)
    const target = phone
      ? 'https://wa.me/' + (phone.startsWith('55') ? phone : '55' + phone) + '?text=' + encodeURIComponent(text)
      : 'https://wa.me/?text=' + encodeURIComponent(text)
    if (popup) {
      popup.opener = null
      popup.location.replace(target)
    } else {
      await navigator.clipboard.writeText(text)
      notify('Mensagem copiada. O navegador bloqueou a nova aba.')
    }
  }

  return (
    <div className="quote-overlay">
      <div className="contract-shell">
        <div className="contract-toolbar no-print">
          <div><button className="back-button" onClick={onClose}><ChevronLeft size={18} /> Voltar</button><div><strong>ORÇAMENTO</strong><span>{event.clientName}</span></div></div>
          <div className="contract-actions">
            {event.clientPhoneSecondary && <label className="contract-contact-choice">Enviar WhatsApp para
              <select value={contactPhone} onChange={(e) => setContactPhone(e.target.value)}>
                {event.clientPhone && <option value={event.clientPhone}>Principal: {event.clientPhone}</option>}
                <option value={event.clientPhoneSecondary}>Reserva: {event.clientPhoneSecondary}</option>
              </select></label>}
            <button className="btn btn-quiet" onClick={() => window.print()}><Printer size={17} /> Imprimir / PDF</button>
            {event.quoteUrl && <button className="btn btn-quiet" onClick={copyLink}><FileText size={17} /> Copiar link</button>}
            <button className="btn btn-quiet" onClick={sendWhatsApp} disabled={sharing}><Send size={17} /> WhatsApp</button>
            <button className="btn btn-primary" onClick={openQuote} disabled={sharing}><ArrowUpRight size={17} /> {event.quoteUrl ? 'Abrir orçamento' : 'Gerar link'}</button>
          </div>
        </div>
        {event.quoteUrl && (
          <div className="share-banner no-print">
            <div><CheckCircle2 size={17} /><span><strong>Orçamento online disponível</strong><small>O cliente pode abrir pelo celular, imprimir ou salvar em PDF.</small></span></div>
            <button onClick={copyLink}>Copiar link</button>
          </div>
        )}
        <QuoteDocument event={event} menu={menu} services={selectedServices} settings={settings} total={total} templateOverride={contractTemplate} />
      </div>
    </div>
  )
}

function MenuMaterialDetails({ menu, event }: { menu?: MenuItem; event: BuffetEvent }) {
  if (!menu) return null
  const choices = (menu.choiceGroups || [])
    .map((group) => ({ label: group.label, value: event.menuSelections?.[group.id] }))
    .filter((item) => Array.isArray(item.value) ? item.value.length > 0 : Boolean(item.value))

  return (
    <>
      {(choices.length > 0 || event.cakeDescription) && (
        <div className="doc-choice-grid">
          {choices.map((choice) => <div key={choice.label}><span>{choice.label}</span><strong>{Array.isArray(choice.value) ? choice.value.join(' · ') : choice.value}</strong></div>)}
          {event.cakeDescription && <div><span>{menu.cakeFieldLabel || 'Bolo'}</span><strong>{event.cakeDescription}</strong></div>}
        </div>
      )}
      {menu.sections && menu.sections.length > 0 && (
        <div className="doc-menu-sections">
          {menu.sections.map((section) => (
            <div key={section.title}><strong>{section.title}</strong><p>{section.items.join(' · ')}</p>{section.note && <small>{section.note}</small>}</div>
          ))}
        </div>
      )}
      {menu.includedServices && menu.includedServices.length > 0 && (
        <div className="doc-package-included">
          <span>INCLUSO NO PACOTE</span>
          <div>{menu.includedServices.map((item) => <p key={item}><Check size={12} />{item}</p>)}</div>
        </div>
      )}
      {menu.excludedItems && menu.excludedItems.length > 0 && (
        <div className="doc-package-excluded">
          <span>ITENS NÃO INCLUSOS — CONFORME DOCUMENTO</span>
          <div>{menu.excludedItems.map((item) => <p key={item}><X size={12} />{item}</p>)}</div>
        </div>
      )}
      {menu.deliveryInstructions && menu.deliveryInstructions.length > 0 && (
        <div className="doc-material-ops">
          <span>ORIENTAÇÕES DO MATERIAL</span>
          {menu.deliveryInstructions.map((item) => <p key={item}><CheckCircle2 size={12} />{item}</p>)}
        </div>
      )}
      {menu.contacts && menu.contacts.length > 0 && (
        <div className="doc-material-contacts">
          <span>CONTATOS DO DOCUMENTO</span>
          <p>{menu.contacts.map((contact) => [contact.name, contact.phone, contact.note].filter(Boolean).join(' — ')).join(' · ')}</p>
          {menu.website && <p>{menu.website}</p>}
          {menu.socials?.length ? <p>{menu.socials.join(' · ')}</p> : null}
        </div>
      )}
      {menu.includedNotes?.map((note) => <p className="doc-material-note" key={note}>{note}</p>)}
    </>
  )
}

function PaymentDocumentDetails({ event, template }: { event: BuffetEvent; template: ContractTemplate }) {
  const payments = initialReceivedPayments(event)
  const planned = (event.paymentSchedule || []).filter((item) => Boolean(item.date || item.checkNumber || item.amount > 0))
  return (
    <div className="doc-payment-details" data-contract-live="payments">
      <div className="doc-payment-summary">
        <div><span>Forma de pagamento combinada</span><strong>{event.paymentMethod || 'A definir'}</strong></div>
        <div><span>Financeiro do documento</span><strong>{template.financialEmail}</strong></div>
      </div>
      <div className="doc-payment-ledger">
        <strong>HISTÓRICO DE PAGAMENTOS RECEBIDOS</strong>
        {payments.length ? payments.map((payment) => (
          <p key={payment.id}><span>{payment.date ? dateBR(payment.date) : 'Data a confirmar'} · {payment.method || 'Forma não informada'}{payment.reference ? ' · ' + payment.reference : ''}</span>
            <b>{money(payment.amount)}</b></p>
        )) : <p><span>Nenhum pagamento recebido até a emissão deste documento.</span></p>}
        <p className="doc-payment-ledger-total"><span>Total recebido</span><b>{money(receivedTotal(event))}</b></p>
      </div>
      {planned.length > 0 && <div className="doc-payment-planned">
        <strong>PARCELAS PREVISTAS (NÃO CONFUNDIR COM RECEBIMENTOS)</strong>
        {planned.map((entry, index) => <p key={index}><span>{entry.date ? dateBR(entry.date) : 'Data a definir'}{entry.checkNumber ? ' · Cheque nº ' + entry.checkNumber : ''}</span><b>{money(entry.amount)}</b></p>)}
      </div>}
      {template.paymentData?.pixLabel && (
        <div className="doc-payment-note"><strong>DADOS PARA PAGAMENTO / PIX</strong><span>{template.paymentData.pixLabel}{template.paymentData.pixKey ? ' · ' + template.paymentData.pixKey : ' · chave PIX não informada no documento de origem'}</span></div>
      )}
      {template.paymentData?.proofInstructions?.map((instruction) => <p className="doc-clause" key={instruction}><strong>Comprovante.</strong> {instruction}</p>)}
    </div>
  )
}

function TemplateOperationalDetails({ template }: { template: ContractTemplate }) {
  const hasContent = Boolean(
    template.operationalNotes?.length ||
    template.excludedItems?.length ||
    template.deliveryInstructions?.length ||
    template.contacts?.length ||
    template.socials?.length ||
    template.website
  )
  if (!hasContent) return null
  return (
    <div className="template-document-details">
      {template.operationalNotes?.length ? (
        <div className="doc-material-ops">
          <span>ORIENTAÇÕES OPERACIONAIS DO DOCUMENTO</span>
          {template.operationalNotes.map((note) => <p key={note}><CheckCircle2 size={12} />{note}</p>)}
        </div>
      ) : null}
      {template.excludedItems?.length ? (
        <div className="doc-package-excluded">
          <span>ITENS NÃO INCLUSOS — TEXTO DO MATERIAL</span>
          <div>{template.excludedItems.map((item) => <p key={item}><X size={12} />{item}</p>)}</div>
        </div>
      ) : null}
      {template.deliveryInstructions?.length ? (
        <div className="doc-material-ops warning">
          <span>REGRAS DE ENTREGA / ATENÇÃO</span>
          {template.deliveryInstructions.map((item) => <p key={item}><CheckCircle2 size={12} />{item}</p>)}
        </div>
      ) : null}
      {template.contacts?.length || template.website || template.socials?.length ? (
        <div className="doc-material-contacts">
          <span>CONTATOS E CANAIS DO DOCUMENTO</span>
          {template.contacts?.length ? <p>{template.contacts.map((contact) => [contact.name, contact.phone, contact.note].filter(Boolean).join(' — ')).join(' · ')}</p> : null}
          {template.website && <p>{template.website}</p>}
          {template.socials?.length ? <p>{template.socials.join(' · ')}</p> : null}
          {template.paymentData?.proofWhatsapp && <p>WhatsApp indicado no material: {template.paymentData.proofWhatsapp}</p>}
        </div>
      ) : null}
    </div>
  )
}

function QuoteDocument({ event, menu, services, settings, total, expiresAt, templateOverride }: {
  event: BuffetEvent
  menu?: MenuItem
  services: ServiceItem[]
  settings: BusinessSettings
  total: number
  expiresAt?: string
  templateOverride?: ContractTemplate
}) {
  const template = templateOverride || getContractTemplate(event.contractTemplateId || menu?.contractTemplateId)
  const isRental = template.type === 'space-rental'
  const menuPrice = event.menuPricePerPerson ?? menu?.pricePerPerson ?? 0
  const menuSubtotal = isRental ? (event.basePrice || 0) : menuPrice * event.guests
  const servicesSubtotal = services.reduce((sum, service) => sum + (service.pricing === 'person' ? service.price * event.guests * (service.quantity || 1) : service.price * (service.quantity || 1)), 0)
  const extraGuest = extraGuestPricing(event, menu, template)
  const hasConfiguredExtraGuestPricing = event.extraGuestAdvancePrice !== undefined || event.extraGuestEventDayPrice !== undefined
  const quoteNumber = event.contractNumber.replace('CTR-', 'ORC-')
  const expiry = expiresAt
    ? new Date(expiresAt)
    : (() => { const date = new Date(); date.setDate(date.getDate() + 7); return date })()

  return (
    <article className="quote-document">
      <header className="quote-header">
        <div className="doc-brand"><img className="brand-emblem brand-emblem--doc" src={brandMark} alt="Buffet Akela" /><div><strong>{settings.businessName}</strong><span>Eventos & buffet</span></div></div>
        <div className="doc-number"><span>ORÇAMENTO</span><strong>{quoteNumber}</strong></div>
      </header>

      <section className="quote-hero">
        <div><span className="eyebrow">PROPOSTA PERSONALIZADA</span><h1>Uma experiência pensada<br />para o seu evento.</h1><p>Olá, <strong>{event.clientName}</strong>. Reunimos abaixo a composição, serviços e investimento para {event.eventType.toLowerCase()}.</p></div>
        <div className="quote-total-highlight"><span>Investimento</span><strong>{money(total)}</strong><small>{isRental ? 'valor da locação' : money(total / Math.max(1, event.guests)) + ' por convidado'}</small></div>
      </section>

      <section className="quote-section">
        <div className="doc-section-head"><span>01</span><h2>Informações do evento</h2></div>
        <div className="doc-data-grid">
          <div><span>Evento</span><strong>{event.eventType}</strong></div>
          <div><span>Data</span><strong>{dateBR(event.eventDate)}</strong></div>
          <div><span>Horário</span><strong>{event.startTime} — {event.endTime}</strong></div>
          <div><span>Convidados</span><strong>{event.guests} pessoas</strong></div>
          <div className="wide"><span>Local</span><strong>{event.venue}{event.venueAddress ? ' · ' + event.venueAddress : ''}</strong></div>
        </div>
      </section>

      {!isRental ? (
        <section className="quote-section">
          <div className="doc-section-head"><span>02</span><h2>Experiência gastronômica</h2></div>
          <div className="quote-menu">
            <div><span>{menu?.category || 'Cardápio'}</span><h3>{menu?.name || 'Cardápio a definir'}</h3><p>{menu?.description}</p></div>
            <div><strong>{money(menuPrice)}</strong><span>por pessoa</span></div>
          </div>
          <div className="doc-tags">{menu?.items.map((item) => <span key={item}>{item}</span>)}</div>
          <MenuMaterialDetails menu={menu} event={event} />
        </section>
      ) : (
        <section className="quote-section">
          <div className="doc-section-head"><span>02</span><h2>Locação do espaço</h2></div>
          <div className="quote-menu"><div><span>LOCAÇÃO · 2027</span><h3>Reserva do espaço Buffet Akela</h3><p>Montagem e desmontagem dentro do período contratado, conforme modelo oficial de locação.</p></div><div><strong>{money(event.basePrice || 0)}</strong><span>valor fixo</span></div></div>
        </section>
      )}

      <section className="quote-section">
        <div className="doc-section-head"><span>03</span><h2>Serviços e estrutura</h2></div>
        {services.length ? <div className="doc-service-list">{services.map((service) => <div key={service.id}><CheckCircle2 size={16} /><span><strong>{service.name}</strong>{service.description}{(service.quantity || 1) > 1 ? ' · ' + service.quantity + ' unidades' : ''}</span><b>{money(service.pricing === 'person' ? service.price * event.guests * (service.quantity || 1) : service.price * (service.quantity || 1))}</b></div>)}</div> : <p className="doc-muted">Nenhum serviço adicional incluído nesta proposta.</p>}
      </section>

      <section className="quote-section quote-finance-section">
        <div className="doc-section-head"><span>04</span><h2>Resumo financeiro</h2></div>
        <div className="quote-breakdown">
          <div><span>{isRental ? 'Locação do espaço' : 'Cardápio × ' + event.guests + ' convidados'}</span><strong>{money(menuSubtotal)}</strong></div>
          <div><span>Serviços adicionais</span><strong>{money(servicesSubtotal)}</strong></div>
          {event.discount > 0 && <div className="discount"><span>Desconto comercial</span><strong>− {money(event.discount)}</strong></div>}
          <div className="quote-grand-total"><span>Valor total da proposta</span><strong>{money(total)}</strong></div>
        </div>
        <p className="doc-clause"><strong>Condições de pagamento.</strong> {settings.paymentTerms}</p>
        <p className="doc-clause"><strong>Formas previstas no documento.</strong> {template.paymentMethods.join(', ')}.</p>
        <PaymentDocumentDetails event={event} template={template} />
        {hasConfiguredExtraGuestPricing && <div className="quote-extra-guest">
          <span><strong>Adicional até {extraGuest.deadlineDays} dias antes:</strong> {money(extraGuest.advance)} / pessoa</span>
          <span><strong>Excedente no dia da festa:</strong> {money(extraGuest.eventDay)} / pessoa</span>
        </div>}
        {event.notes && <p className="doc-clause"><strong>Observações.</strong> {event.notes}</p>}
      </section>

      <section className="quote-validity">
        <CalendarCheck size={18} /><div><span>VALIDADE DA PROPOSTA</span><strong>Até {expiry.toLocaleDateString('pt-BR')}</strong></div>
        <p>Valores e disponibilidade de agenda estão sujeitos à confirmação após esta data.</p>
      </section>

      <footer className="doc-footer"><span>{settings.businessName} · {settings.phone}{settings.secondaryPhone ? ' · ' + settings.secondaryPhone : ''} · {settings.email}</span><span>{quoteNumber}</span></footer>
    </article>
  )
}

function ContractRichEditor({ template, documentHtml, resetHtml, onClose, onSave }: {
  template: ContractTemplate
  documentHtml: string
  resetHtml: string
  onClose: () => void
  onSave: (html: string) => void | Promise<void>
}) {
  const editorRef = useRef<HTMLDivElement>(null)
  const logoInput = useRef<HTMLInputElement>(null)
  const originalValues = useRef(new WeakMap<Element, string>())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const load = (html: string) => {
    if (!editorRef.current) return
    editorRef.current.innerHTML = prepareFullContractEditorHtml(html)
    originalValues.current = new WeakMap<Element, string>()
    editorRef.current.querySelectorAll('[data-contract-bind]').forEach((el) =>
      originalValues.current.set(el, el.textContent || ''))
    editorRef.current.querySelectorAll('[data-contract-live], [data-contract-signature-slot], [data-contract-bind="total"], [data-contract-bind="received"], [data-contract-bind="balance"]').forEach((el) =>
      el.setAttribute('contenteditable', 'false'))
  }
  useEffect(() => { load(documentHtml) }, [documentHtml, template.id])

  const command = (name: string, value?: string) => {
    editorRef.current?.focus()
    document.execCommand(name, false, value)
  }

  const save = async () => {
    if (!editorRef.current) return
    setError('')
    // Valores digitados diretamente no documento deixam de ser sincronizados
    // com o evento. Valores não alterados continuam sempre atualizados.
    editorRef.current.querySelectorAll('[data-contract-bind]').forEach((node) => {
      const original = originalValues.current.get(node)
      if (original !== undefined && node.textContent !== original)
        node.removeAttribute('data-contract-bind')
    })
    const html = sanitizeFullContractHtml(editorRef.current.innerHTML)
    const validation = validateFullContractHtml(html)
    if (validation) { setError(validation); return }
    setSaving(true)
    try { await onSave(html) }
    catch (err) { setError(err instanceof Error ? err.message : 'Não foi possível salvar o documento.') }
    finally { setSaving(false) }
  }

  const restore = () => {
    if (!window.confirm('Restaurar todo o documento, inclusive cabeçalho, para o modelo original?')) return
    load(resetHtml)
    setError('')
  }

  const changeLogo = (file?: File) => {
    if (!file) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 1_000_000) {
      setError('Use uma imagem PNG, JPG ou WEBP de até 1 MB.')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const image = editorRef.current?.querySelector<HTMLImageElement>('.doc-akela-identity img')
      if (image && typeof reader.result === 'string') image.src = reader.result
    }
    reader.readAsDataURL(file)
  }
  const resizeLogo = (width: number) => {
    const image = editorRef.current?.querySelector<HTMLImageElement>('.doc-akela-identity img')
    if (image) image.style.width = width + 'px'
  }

  const tools = [
    { title: 'Negrito', icon: Bold, command: 'bold' },
    { title: 'Itálico', icon: Italic, command: 'italic' },
    { title: 'Sublinhado', icon: Underline, command: 'underline' },
    { title: 'Alinhar à esquerda', icon: AlignLeft, command: 'justifyLeft' },
    { title: 'Centralizar', icon: AlignCenter, command: 'justifyCenter' },
    { title: 'Alinhar à direita', icon: AlignRight, command: 'justifyRight' },
    { title: 'Lista com marcadores', icon: List, command: 'insertUnorderedList' },
    { title: 'Lista numerada', icon: ListOrdered, command: 'insertOrderedList' },
    { title: 'Desfazer', icon: Undo2, command: 'undo' },
    { title: 'Refazer', icon: Redo2, command: 'redo' },
    { title: 'Limpar formatação', icon: RemoveFormatting, command: 'removeFormat' }
  ]

  return (
    <div className="contract-editor-overlay">
      <div className="contract-editor-shell">
        <header className="contract-editor-header">
          <div>
            <button className="back-button" onClick={onClose}><ChevronLeft size={18} /> Voltar ao contrato</button>
            <div><span className="eyebrow">EDITOR DO DOCUMENTO COMPLETO</span><h2>{template.name}</h2><p>Clique diretamente em qualquer texto, inclusive cabeçalho, dados iniciais, títulos, seções, cláusulas e rodapé. Pagamentos e assinaturas permanecem automáticos.</p></div>
          </div>
          <div className="contract-editor-actions">
            <button className="btn btn-quiet" onClick={restore}><FileText size={16} /> Restaurar documento original</button>
            <button className="btn btn-primary" onClick={save} disabled={saving}><Check size={16} /> {saving ? 'Salvando...' : 'Salvar contrato'}</button>
          </div>
        </header>
        <div className="word-toolbar">
          <select aria-label="Estilo do texto" defaultValue="P" onChange={(e) => command('formatBlock', e.target.value)}>
            <option value="P">Texto normal</option>
            <option value="H1">Título 1</option>
            <option value="H2">Título 2</option>
            <option value="H3">Título 3</option>
          </select>
          <div className="word-tool-group">
            {tools.map(({ title, icon: Icon, command: action }) => (
              <button key={title} title={title} onMouseDown={(e) => { e.preventDefault(); command(action) }}><Icon size={16} /></button>
            ))}
          </div>
        </div>
        <div className="full-editor-tools">
          <input ref={logoInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => changeLogo(e.target.files?.[0])} />
          <button className="btn btn-quiet" onClick={() => logoInput.current?.click()}>Trocar imagem do cabeçalho</button>
          <label>Logo <select defaultValue="150" onChange={(e) => resizeLogo(Number(e.target.value))}>
            <option value="95">Pequena</option><option value="150">Média</option><option value="200">Grande</option><option value="250">Extra grande</option>
          </select></label>
          <button className="btn btn-quiet" onClick={() => { editorRef.current?.focus(); document.execCommand('insertHTML', false, defaultContractEditorHtml(template)) }}>
            Inserir cláusulas originais
          </button>
          <span>Os pagamentos e as assinaturas são protegidos para manter seus dados corretos.</span>
        </div>
        {error && <p className="full-editor-error" role="alert">{error}</p>}
        <div className="contract-editor-canvas">
          <div
            ref={editorRef}
            className="contract-editor-page contract-document full-contract-edit"
            contentEditable
            suppressContentEditableWarning
            spellCheck
          />
        </div>
      </div>
    </div>
  )
}

function ContractModal({ syncState, event, menus, services, settings, onClose, onUpdate, onEditEvent, onPayments, onArchive, onRestore, notify }: {
  event: BuffetEvent
  menus: MenuItem[]
  services: ServiceItem[]
  settings: BusinessSettings
  onClose: () => void
  onUpdate: (patch: Partial<BuffetEvent>) => void
  onEditEvent: () => void
  onPayments: () => void
  syncState: 'saved' | 'pending' | 'saving' | 'error' | 'conflict'
  onArchive: () => void
  onRestore: () => void
  notify: (message: string) => void
}) {
  const [sharing, setSharing] = useState(false)
  const sharingRef = useRef(false)
  const linkInput = useRef<HTMLInputElement>(null)
  const [shareError, setShareError] = useState<{ message: string; editEvent?: boolean } | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [editingContract, setEditingContract] = useState(false)
  const [managingAddenda, setManagingAddenda] = useState(false)
  const [contactPhone, setContactPhone] = useState(event.clientPhone || event.clientPhoneSecondary || '')
  const [missingToken,setMissingToken] = useState('')
  const missing = !!event.shareToken && event.shareToken === missingToken
  const signingUrl = !missing && event.shareToken && /^[A-Za-z0-9_-]{24,64}$/.test(event.shareToken)
    ? new URL('/assinar/' + event.shareToken, window.location.origin).href : ''
  const phone = phoneDigits(contactPhone)
  const whatsappUrl = signingUrl ? 'https://wa.me/' + (phone && !phone.startsWith('55') ? '55' + phone : phone) +
    '?text=' + encodeURIComponent('Olá, ' + event.clientName + '! Seu contrato ' + event.contractNumber +
      ' está disponível para leitura e assinatura eletrônica: ' + signingUrl) : ''
  const menu = menus.find((item) => item.id === event.menuId)
  const selectedServices = eventServices(event, services)
  const baseContractTemplate = getContractTemplate(event.contractTemplateId || menu?.contractTemplateId)
  const contractTemplate: ContractTemplate = {
    ...baseContractTemplate,
    sourceText: getSourceMaterialText(baseContractTemplate.id)?.text || baseContractTemplate.sourceText
  }
  const total = eventTotal(event, menus, services)
  const compatibleTemplates = contractTemplates.filter((template) => menu ? template.type === 'services' : template.type === 'space-rental')
  const printEvent: BuffetEvent = event.contractStatus === 'Assinado'
    ? { ...event, ...(event.signedEventSnapshot || {}), receivedPayments: event.signedEventSnapshot?.receivedPayments,
        deposit: event.signedEventSnapshot?.deposit ?? event.deposit, signature: event.signature }
    : event
  const printMenu = event.contractStatus === 'Assinado' ? (event.signedMenu || menu) : menu
  const printServices = event.contractStatus === 'Assinado' ? (event.signedServices || selectedServices) : selectedServices
  const printTotal = event.contractStatus === 'Assinado' ? (event.signedTotal ?? total) : total
  const printTemplate = event.contractStatus === 'Assinado' ? (event.signedContractTemplate || contractTemplate) : contractTemplate
  const printSettings = event.contractStatus === 'Assinado' ? (event.signedSettings || settings) : settings

  const revokeGeneratedLinks = async (keepContract = false) => {
    const requests: Promise<Response>[] = []
    if (!keepContract && event.shareToken && event.contractStatus !== 'Assinado') requests.push(fetch('/api/contracts?token=' + encodeURIComponent(event.shareToken), { method: 'DELETE' }))
    if (event.quoteToken) requests.push(fetch('/api/quotes?token=' + encodeURIComponent(event.quoteToken), { method: 'DELETE' }))
    if (requests.length) {
      const results = await Promise.all(requests)
      if (results.some((response) => ![204, 404].includes(response.status)))
        throw new Error('Não foi possível revogar um link. Confirme antes se o cliente já assinou.')
    }
  }

  const changeContractTemplate = async (templateId: string) => {
    if (event.contractStatus === 'Assinado') return
    if (signingUrl && !window.confirm('Trocar o modelo desativa o link anterior. Depois de conferir o novo modelo, gere outro link e envie ao cliente. Continuar?')) return
    try { await revokeGeneratedLinks() }
    catch (error) {
      notify(error instanceof Error ? error.message : 'Não foi possível trocar o modelo.')
      return
    }
    onUpdate({
      contractTemplateId: templateId,
      customContractHtml: undefined,
      customContractFullHtml: undefined,
      customContractUpdatedAt: undefined,
      contractStatus: 'Rascunho',
      shareToken: undefined,
      shareUrl: undefined,
      sharedAt: undefined,
      quoteToken: undefined,
      quoteUrl: undefined,
      quoteSharedAt: undefined
    })
    notify('Modelo de contrato alterado. Links anteriores foram invalidados.')
  }

  const saveCustomContract = async (html: string) => {
    if (event.contractStatus === 'Assinado') return
    if (signingUrl && !window.confirm('Ao salvar, o cliente verá as alterações no mesmo link e precisará revisar o contrato antes de assinar. Publicar as mudanças?')) return
    if (signingUrl) {
      const response = await fetch('/api/contracts?statusOnly=1&token=' + encodeURIComponent(event.shareToken!), { cache:'no-store' })
      if (!response.ok || (await response.json()).contract?.status !== 'pending')
        throw new Error('O contrato mudou. Feche o editor e use Verificar antes de editar novamente.')
    }
    await revokeGeneratedLinks(true)
    const now = new Date().toISOString()
    onUpdate({
      customContractFullHtml: html,
      customContractUpdatedAt: now,
      sharedRevision: signingUrl ? now : undefined,
      quoteToken: undefined, quoteUrl: undefined, quoteSharedAt: undefined
    })
    setEditingContract(false)
    notify(signingUrl ? 'Atualizando o contrato no mesmo link.' : 'Após conferir o contrato, toque em Gerar link.')
  }

  const syncRemote = async (silent = false) => {
    if (!event.shareToken) return
    if (!silent) setSyncing(true)
    try {
      const response = await fetch('/api/contracts?statusOnly=1&token=' + encodeURIComponent(event.shareToken), { cache: 'no-store' })
      if (response.status === 404) {
        setMissingToken(event.shareToken)
        return
      }
      if (response.ok) setMissingToken('')
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Não foi possível consultar a assinatura.')
      const remote = data.contract
      if (remote?.status === 'signed' && remote.signature) {
        onUpdate({ signature: remote.signature, signedEventSnapshot: remote.event, signedTotal: remote.total, signedServices: remote.services, signedMenu: remote.menu, signedSettings: remote.settings, signedContractTemplate: remote.contractTemplate, contractStatus: 'Assinado', status: 'Confirmado' })
        if (!silent) notify('Assinatura do cliente sincronizada.')
      } else if (!silent) notify('O contrato continua aguardando a assinatura do cliente.')
    } catch (error) {
      if (!silent) notify(error instanceof Error ? error.message : 'Falha ao consultar a assinatura. Tente novamente.')
    } finally {
      if (!silent) setSyncing(false)
    }
  }

  useEffect(() => {
    if (!event.shareToken || event.contractStatus === 'Assinado') return
    void syncRemote(true)
    const timer = window.setInterval(() => void syncRemote(true), 10000)
    return () => window.clearInterval(timer)
  }, [event.shareToken, event.contractStatus])

  const createSigningLink = async () => {
    if (sharingRef.current || signingUrl || event.contractStatus === 'Assinado' || event.contractArchivedAt) return
    setShareError(null)
    if (event.venueMode === 'offsite' && !event.customContractHtml && !event.customContractFullHtml) {
      setShareError({ message: 'Evento a domicílio. Use “Editar contrato inteiro” para ajustar as cláusulas sobre o local antes de gerar o link.' })
      return
    }
    sharingRef.current = true
    setSharing(true)
    try {
      const response = await fetch('/api/contracts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event, menu, services: selectedServices, settings, total, contractTemplate })
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) {
        setShareError({ message: data?.error || 'Não foi possível gerar o link agora. Tente novamente.',
          editEvent: data?.code === 'invalid_client_email' })
        return
      }
      if (typeof data?.token !== 'string' || !/^[A-Za-z0-9_-]{24,64}$/.test(data.token)) {
        setShareError({ message: 'O servidor não confirmou o link do contrato. Tente novamente.' })
        return
      }
      onUpdate({
        contractStatus: 'Enviado' as const,
        shareToken: data.token,
        shareUrl: new URL('/assinar/' + data.token, window.location.origin).href,
        sharedRevision: undefined, sharedAt: new Date().toISOString()
      })
    } catch {
      setShareError({ message: 'Não foi possível conectar para gerar o link. Tente novamente.' })
    } finally {
      sharingRef.current = false
      setSharing(false)
    }
  }

  const copySigningLink = async () => {
    try {
      await navigator.clipboard.writeText(signingUrl)
      notify('Link de assinatura copiado.')
    } catch {
      linkInput.current?.focus()
      linkInput.current?.select()
      notify('Copie o endereço no campo Link do contrato.')
    }
  }

  return (
    <div className="contract-overlay">
      <div className="contract-shell">
        <div className="contract-toolbar no-print">
          <div><button className="back-button" onClick={onClose}><ChevronLeft size={18} /> Voltar</button><div><strong>{event.contractNumber}</strong><span>{event.clientName}</span></div></div>
          <div className="contract-actions">
            {event.clientPhoneSecondary && <label className="contract-contact-choice">Enviar WhatsApp para
              <select value={contactPhone} onChange={(e) => setContactPhone(e.target.value)}>
                {event.clientPhone && <option value={event.clientPhone}>Principal: {event.clientPhone}</option>}
                <option value={event.clientPhoneSecondary}>Reserva: {event.clientPhoneSecondary}</option>
              </select></label>}
            <button className="btn btn-quiet" title="Editar cabeçalho, início, cláusulas e todo o documento" onClick={() => setEditingContract(true)} disabled={event.contractStatus === 'Assinado' || Boolean(event.contractArchivedAt)}><Pencil size={17} /> Editar contrato inteiro</button>
            {event.contractStatus === 'Assinado' && <button className="btn btn-quiet addendum-launch" onClick={() => setManagingAddenda(true)} disabled={Boolean(event.contractArchivedAt)}>
              <FilePlus2 size={17}/> Adendos {(event.addenda?.length || 0) > 0 ? '(' + event.addenda!.length + ')' : ''}
            </button>}
            {event.contractArchivedAt
              ? <button className="btn btn-quiet" onClick={onRestore}><Check size={16}/> Restaurar contrato</button>
              : <button className="btn btn-quiet contract-toolbar-delete" onClick={onArchive}><Trash2 size={16}/>
                {event.contractStatus === 'Assinado' ? 'Arquivar contrato' : 'Excluir contrato'}</button>}
            <button className="btn btn-quiet" onClick={onPayments}><CircleDollarSign size={17} /> Recebimentos / Recibos</button>
            <button className="btn btn-quiet" onClick={() => window.print()}><Printer size={17} /> Imprimir / PDF</button>
            {whatsappUrl && event.contractStatus !== 'Assinado' && !event.contractArchivedAt && (
              <a className="btn btn-quiet" href={whatsappUrl} target="_blank" rel="noreferrer"><Send size={17} /> WhatsApp</a>
            )}
            {event.shareToken && event.contractStatus !== 'Assinado' && <button className="btn btn-quiet" onClick={() => syncRemote(false)} disabled={syncing}><CheckCircle2 size={17} /> {syncing ? 'Verificando...' : 'Verificar'}</button>}
            {signingUrl && !event.contractArchivedAt
              ? <a className="btn btn-primary" href={signingUrl} target="_blank" rel="noreferrer"><PenLine size={17} /> {event.contractStatus === 'Assinado' ? 'Abrir contrato assinado' : 'Abrir assinatura'}</a>
              : event.contractStatus !== 'Assinado' && !event.contractArchivedAt &&
                <button className="btn btn-primary" onClick={() => void createSigningLink()} disabled={sharing}><PenLine size={17} /> {sharing ? 'Gerando...' : missing ? 'Gerar novo link' : 'Gerar link'}</button>}
          </div>
        </div>
        <div className="contract-model-bar no-print">
          <div><FileText size={17} /><span><strong>Modelo do contrato</strong><small>Escolha o padrão que será usado neste evento.</small></span></div>
          <select value={event.contractStatus === 'Assinado' ? printTemplate.id : (event.contractTemplateId || contractTemplate.id)} onChange={(e) => void changeContractTemplate(e.target.value)} disabled={event.contractStatus === 'Assinado' || Boolean(event.contractArchivedAt)}>
            {compatibleTemplates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
          </select>
          {(event.customContractHtml || event.customContractFullHtml) && <span className="contract-custom-badge"><Pencil size={13} /> Personalizado</span>}
        </div>
        {event.contractStatus === 'Assinado' && event.updatedAfterSignatureAt && (
          <div className="signed-preserved-banner no-print"><ShieldCheck size={17}/><div><strong>Visualizando a versão assinada</strong>
            <span>O evento teve alterações operacionais depois da assinatura. Este documento continua exibindo o snapshot congelado no momento da assinatura.</span></div></div>
        )}
        {event.contractStatus !== 'Assinado' && !event.contractArchivedAt && !signingUrl && <div className="contract-link-panel no-print" role="status">
          <span>{missing ? 'O link anterior não está mais disponível. Gere um novo link e envie ao cliente.' :
            'Este contrato está em rascunho. Confira os dados e toque em Gerar link para enviar ao cliente.'}</span>
        </div>}
        {shareError && <div className="contract-link-error no-print" role="alert">
          <span>{shareError.message}</span>
          {shareError.editEvent && <button className="btn btn-quiet" onClick={onEditEvent}>Editar dados do evento</button>}
        </div>}
        {signingUrl && (
          <div className="contract-link-panel no-print">
            {event.contractStatus !== 'Assinado' && <span role="status" className="contract-link-note">
              {syncState === 'error' || syncState === 'conflict' ? 'A atualização não foi confirmada. Volte ao painel para concluir o salvamento antes de enviar.' :
                syncState !== 'saved' ? 'Salvando o contrato…' : event.sharedRevision ?
                'Contrato atualizado no mesmo link. Quem já abriu deve atualizar a página e revisar a nova versão.' :
                'Link pronto para enviar. Recebimentos e edições do texto serão atualizados neste endereço.'}
            </span>}
            <label>Link do contrato<input ref={linkInput} value={signingUrl} readOnly onFocus={(e) => e.currentTarget.select()} /></label>
            <button className="btn btn-quiet" onClick={copySigningLink}>Copiar link</button>
          </div>
        )}
        <ContractDocument event={printEvent} menu={printMenu} services={printServices} settings={printSettings} total={printTotal} templateOverride={printTemplate} />
        {event.contractStatus === 'Assinado' && <div className="signed-ledger-box no-print"><strong>Extrato financeiro atual (separado do documento assinado)</strong><p>Total recebido até agora: {money(receivedTotal(event))} · Saldo: {money(Math.max(0, total - receivedTotal(event)))}</p><button className="btn btn-quiet" onClick={onPayments}>Lançar ou conferir pagamentos</button></div>}
      </div>
      {editingContract && <ContractRichEditor template={contractTemplate}
        documentHtml={document.querySelector('.contract-overlay .contract-shell .contract-document')?.outerHTML || ''}
        resetHtml={renderToStaticMarkup(<ContractDocument event={{ ...event, customContractHtml: undefined, customContractFullHtml: undefined }} menu={menu} services={selectedServices} settings={settings} total={total} templateOverride={contractTemplate} />)}
        onClose={() => setEditingContract(false)} onSave={saveCustomContract} />}
      {managingAddenda && <AddendumManager event={event} settings={settings}
        onClose={() => setManagingAddenda(false)} onChange={(addenda) => onUpdate({ addenda })} notify={notify} />}
    </div>
  )
}

function AuditStamp({ signature }: { signature?: BuffetEvent['signature'] }) {
  if (!signature?.auditHash) return null
  const verified = Boolean(signature.verificationCode && signature.documentHash)
  return (
    <section className="audit-evidence audit-stamp">
      <header><ShieldCheck size={19} /><div><strong>Registro técnico da assinatura eletrônica</strong>
        <small>{verified ? 'Documento e evidências vinculados por hashes criptográficos' : 'Registro de assinatura em formato anterior'}</small></div></header>
      <div className="audit-meta-grid">
        <div><span>Signatário declarado</span><strong>{signature.signerName}</strong></div>
        <div><span>Horário registrado (servidor)</span><strong>{new Date(signature.signedAt).toLocaleString('pt-BR')}</strong></div>
        {signature.signerEmail && <div><span>E-mail registrado</span><strong>{signature.signerEmail}</strong></div>}
        {verified && <div><span>Confirmação de e-mail</span><strong>{signature.emailVerification?.verified ? 'Confirmado por código' : 'Não confirmado independentemente'}</strong></div>}
      </div>
      {signature.documentHash && <div className="audit-hash-line"><span>SHA-256 do documento</span><code>{signature.documentHash}</code></div>}
      <div className="audit-hash-line"><span>SHA-256 do recibo técnico</span><code>{signature.auditHash}</code></div>
      {signature.verificationCode && <div className="audit-verify-line">
        <div><strong>Código de conferência</strong><code>{signature.verificationCode}</code></div>
        <small>Conferir em {window.location.origin}/verificar/{signature.verificationCode}</small>
      </div>}
    </section>
  )
}

function ContractDocument({ event, menu, services, settings, total, templateOverride }: {
  event: BuffetEvent
  menu?: MenuItem
  services: ServiceItem[]
  settings: BusinessSettings
  total: number
  templateOverride?: ContractTemplate
}) {
  const template = templateOverride || getContractTemplate(event.contractTemplateId || menu?.contractTemplateId)
  const menuPrice = event.menuPricePerPerson ?? menu?.pricePerPerson ?? 0
  const extraGuest = extraGuestPricing(event, menu, template)
  const hasConfiguredExtraGuestPricing = event.extraGuestAdvancePrice !== undefined || event.extraGuestEventDayPrice !== undefined
  const contractClauses = hasConfiguredExtraGuestPricing ? template.clauses.map((clause) => {
    if (/custos extras decorrentes de número excedente de convidados/i.test(clause))
      return clause.replace(/R\$\s*\d[\d.]*,\d{2}/, money(extraGuest.eventDay).replace(/\u00a0/g, ' '))
    if (/aumentar o pacote até 1 semana antes/i.test(clause))
      return clause + ' Para este evento, o valor do acréscimo antecipado é de ' +
        money(extraGuest.advance).replace(/\u00a0/g, ' ') + ' por pessoa.'
    return clause
  }) : template.clauses
  const title = template.type === 'space-rental' ? 'Contrato de Locação do Espaço' : 'Contrato de Prestação de Serviços'
  const subtitle = template.type === 'space-rental' ? 'LOCAÇÃO DO ESPAÇO' : 'PRESTAÇÃO DE SERVIÇOS'
  const signatureDate = event.signature
    ? new Date(event.signature.signedAt).toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })
    : '_____ de __________________ de 20_____'

  const fullDocument = event.customContractFullHtml ? hydrateFullContractHtml(
    event.customContractFullHtml,
    {
      headerPerson: event.eventType === 'Aniversário' ? (event.celebrantName || event.clientName) : event.clientName,
      clientName: event.clientName,
      age: event.celebrantAge || ' ',
      date: dateBR(event.eventDate),
      start: event.startTime, end: event.endTime,
      theme: event.theme || ' ', guests: String(event.guests),
      father: event.fatherName || ' ', mother: event.motherName || ' ',
      siblings: event.siblings || ' ', phone: event.clientPhone || ' ',
      phone2: event.clientPhoneSecondary || ' ', email: event.clientEmail || ' ',
      number: 'CONTRATO ' + event.contractNumber,
      subtitle, title, total: money(total),
      received: money(receivedTotal(event)),
      balance: money(Math.max(0, total - receivedTotal(event))),
      signatureDate: 'São Paulo, ' + signatureDate
    },
    renderToStaticMarkup(<PaymentDocumentDetails event={event} template={template} />)
  ) : null

  if (fullDocument) return (
    <article className="contract-document contract-document-custom">
      <div data-full-contract-fragment="1" className="full-contract-fragment"
        dangerouslySetInnerHTML={{ __html: fullDocument.before }} />
      <section className="doc-signatures">
        <div className="signature-box"><span>CONTRATADA</span><div className="signature-line" /><strong>{settings.legalName}</strong><small>{settings.document}</small></div>
        <div className="signature-box"><span>CONTRATANTE</span>{event.signature?.dataUrl ? <img src={event.signature.dataUrl} alt="Assinatura do contratante" /> : <div className="signature-line" />}<strong>{event.signature?.signerName || event.clientName}</strong><small>{event.signature ? 'Assinado eletronicamente em ' + new Date(event.signature.signedAt).toLocaleString('pt-BR') : event.clientEmail || event.clientDocument}</small></div>
      </section>
      <AuditStamp signature={event.signature} />
      <div data-full-contract-fragment="1" className="full-contract-fragment"
        dangerouslySetInnerHTML={{ __html: fullDocument.after }} />
    </article>
  )

  return (
    <article className="contract-document">
      <header className="doc-akela-header">
        <div className="doc-akela-fields">
          <div className="doc-akela-line"><div className="grow"><span>{event.eventType === 'Aniversário' ? 'Aniversariante:' : 'Contratante:'}</span><strong data-contract-bind="headerPerson">{event.eventType === 'Aniversário' ? (event.celebrantName || event.clientName) : event.clientName}</strong></div></div>
          <div className="doc-akela-line doc-akela-time-row">
            <div><span>Idade:</span><strong data-contract-bind="age">{event.celebrantAge || ' '}</strong></div>
            <div className="grow"><span>Data:</span><strong data-contract-bind="date">{dateBR(event.eventDate)}</strong></div>
            <div><span>Das:</span><strong data-contract-bind="start">{event.startTime}</strong><span>às:</span><strong data-contract-bind="end">{event.endTime}</strong></div>
          </div>
          <div className="doc-akela-line"><div className="grow"><span>Tema:</span><strong data-contract-bind="theme">{event.theme || ' '}</strong></div><div><span>Nº de convidados:</span><strong data-contract-bind="guests">{event.guests}</strong></div></div>
          <div className="doc-akela-line"><div className="grow"><span>Pai:</span><strong data-contract-bind="father">{event.fatherName || ' '}</strong></div><div className="grow"><span>Mãe:</span><strong data-contract-bind="mother">{event.motherName || ' '}</strong></div></div>
          <div className="doc-akela-line"><div className="grow"><span>Irmãos:</span><strong data-contract-bind="siblings">{event.siblings || ' '}</strong></div></div>
          <div className="doc-akela-line"><div className="grow"><span>Telefone:</span><strong data-contract-bind="phone">{event.clientPhone || ' '}</strong></div></div>
          <div className="doc-akela-line"><div className="grow"><span>Telefone adicional:</span><strong data-contract-bind="phone2">{event.clientPhoneSecondary || ' '}</strong></div></div>
          <div className="doc-akela-line"><div className="grow"><span>E-mail:</span><strong data-contract-bind="email">{event.clientEmail || ' '}</strong></div></div>
        </div>
        <div className="doc-akela-identity">
          <img src={brandMark} alt={'Logo original ' + settings.businessName} />
          <span data-contract-bind="number">CONTRATO {event.contractNumber}</span>
        </div>
      </header>
      <div className="doc-title"><span data-contract-bind="subtitle">{subtitle}</span><h1 data-contract-bind="title">{title}</h1><p>Modelo: {template.name} · documento gerado em {new Date(event.createdAt).toLocaleDateString('pt-BR')}.</p></div>

      <section className="doc-party-grid">
        <div><span>CONTRATADA</span><strong>{settings.legalName}</strong><p>{settings.document}<br />{settings.address}<br />{settings.city}<br />{settings.financeEmail || settings.email}</p></div>
        <div><span>CONTRATANTE</span><strong data-contract-bind="clientName">{event.clientName}</strong><p>CPF/CNPJ: {event.clientDocument || 'Não informado'}{event.clientRg ? <><br />RG: {event.clientRg}</> : null}{event.clientAddress ? <><br />{event.clientAddress}</> : null}<br />{event.clientEmail || 'E-mail não informado'}<br />{event.clientPhone || 'Telefone não informado'}{event.clientPhoneSecondary ? <><br />Contato adicional: {event.clientPhoneSecondary}</> : null}</p></div>
      </section>

      <section className="doc-section">
        <div className="doc-section-head"><span>01</span><h2>Dados do evento</h2></div>
        <div className="doc-data-grid">
          <div><span>Tipo</span><strong>{event.eventType}</strong></div>
          <div><span>Data</span><strong>{dateBR(event.eventDate)}</strong></div>
          <div><span>Horário</span><strong>{event.startTime} — {event.endTime}</strong></div>
          <div><span>Convidados</span><strong>{event.guests} pessoas</strong></div>
          <div className="wide"><span>Local</span><strong>{event.venue}{event.venueAddress ? ' · ' + event.venueAddress : ''}</strong></div>
        </div>

      </section>

      {template.type === 'services' && (
        <section className="doc-section">
          <div className="doc-section-head"><span>02</span><h2>Cardápio contratado</h2></div>
          <div className="doc-menu">
            <div><span>{menu?.category || 'Cardápio'}</span><h3>{menu?.name || 'Não selecionado'}</h3><p>{menu?.description}</p>{menu?.unitRestriction && <small>{menu.unitRestriction}</small>}</div>
            <strong>{money(menuPrice)} <small>/ pessoa</small></strong>
          </div>
          <div className="doc-tags">{menu?.items.map((item) => <span key={item}>{item}</span>)}</div>
          <MenuMaterialDetails menu={menu} event={event} />
        </section>
      )}

      <section className="doc-section">
        <div className="doc-section-head"><span>{template.type === 'services' ? '03' : '02'}</span><h2>{template.type === 'services' ? 'Opcionais e serviços adicionais' : 'Condições da locação'}</h2></div>
        {services.length ? <div className="doc-service-list">{services.map((service) => <div key={service.id}><CheckCircle2 size={16} /><span><strong>{service.name}</strong>{service.description}{(service.quantity || 1) > 1 ? ' · ' + service.quantity + ' unidades' : ''}</span><b>{money(service.pricing === 'person' ? service.price * event.guests * (service.quantity || 1) : service.price * (service.quantity || 1))}</b></div>)}</div> : <p className="doc-muted">Nenhum opcional adicional selecionado.</p>}
      </section>

      <section className="doc-section">
        <div className="doc-section-head"><span>{template.type === 'services' ? '04' : '03'}</span><h2>Condições comerciais</h2></div>
        <div className="doc-financial">
          <div><span>Valor por pessoa</span><strong>{template.type === 'services' ? money(menuPrice) : '—'}</strong></div>
          <div><span>Valor total</span><strong data-contract-bind="total">{money(total)}</strong></div>
          <div><span>Total recebido</span><strong data-contract-bind="received">{money(receivedTotal(event))}</strong></div>
          <div><span>Saldo a receber</span><strong data-contract-bind="balance">{money(Math.max(0, total - receivedTotal(event)))}</strong></div>
        </div>
        <p className="doc-clause"><strong>Pagamento.</strong> {settings.paymentTerms}</p>
        <p className="doc-clause"><strong>Cancelamento.</strong> {template.cancellationSummary}</p>
        <p className="doc-clause"><strong>Formas de pagamento previstas.</strong> {template.paymentMethods.join(', ')}.</p>
        <PaymentDocumentDetails event={event} template={template} />
        {hasConfiguredExtraGuestPricing ? (
          <div className="doc-extra-guest-rule">
            <strong>Convidados adicionais e excedentes.</strong>
            <span>Até {extraGuest.deadlineDays} dias antes do evento, mediante comunicação e pagamento prévio: <b>{money(extraGuest.advance)} por pessoa</b>.</span>
            <span>Convidado excedente apurado no dia da festa: <b>{money(extraGuest.eventDay)} por pessoa</b>, em dinheiro ou cartão, sem alterar a quantidade originalmente contratada.</span>
            <small>Regra operacional vinculada a este evento. As cláusulas transcritas do documento de origem permanecem preservadas abaixo.</small>
          </div>
        ) : template.extraGuestPrice ? <p className="doc-clause"><strong>Convidado excedente.</strong> {money(template.extraGuestPrice)} por pessoa, conforme o documento selecionado. Pagantes a partir de 6 anos e 12 meses quando assim previsto no material.</p> : null}
        {template.overtimePenaltyPercent && <p className="doc-clause"><strong>Tempo excedente.</strong> Acréscimo proporcional mais multa de {template.overtimePenaltyPercent}% conforme o modelo de locação.</p>}
        {event.notes && <p className="doc-clause"><strong>Observações específicas.</strong> {event.notes}</p>}
      </section>

      <section className="doc-section contract-clauses">
        <div className="doc-section-head"><span>{template.type === 'services' ? '05' : '04'}</span><h2>{event.customContractHtml ? 'Conteúdo contratual personalizado' : 'Cláusulas do modelo ' + template.name}</h2></div>
        {event.customContractHtml
          ? <div className="custom-contract-rich" dangerouslySetInnerHTML={{ __html: sanitizeAddendumHtml(event.customContractHtml) }} />
          : <div className="clause-list">{contractClauses.map((clause, index) => <p key={index}><strong>{index + 1}.</strong> {clause}</p>)}</div>}
        {(!menu || menu.sourceLabel !== template.sourceLabel) && <TemplateOperationalDetails template={template} />}
      </section>

      <div className="contract-location-date" data-contract-bind="signatureDate">São Paulo, {signatureDate}</div>
      <section className="doc-signatures">
        <div className="signature-box"><span>CONTRATADA</span><div className="signature-line" /><strong>{settings.legalName}</strong><small>{settings.document}</small></div>
        <div className="signature-box"><span>CONTRATANTE</span>{event.signature?.dataUrl ? <img src={event.signature.dataUrl} alt="Assinatura do contratante" /> : <div className="signature-line" />}<strong>{event.signature?.signerName || event.clientName}</strong><small>{event.signature ? 'Assinado eletronicamente em ' + new Date(event.signature.signedAt).toLocaleString('pt-BR') : event.clientEmail || event.clientDocument}</small></div>
      </section>

      <AuditStamp signature={event.signature} />
      <footer className="doc-footer"><span>{settings.businessName} · {settings.phone}{settings.secondaryPhone ? ' · ' + settings.secondaryPhone : ''} · {settings.email}{settings.website ? ' · ' + settings.website : ''}</span><span>{event.contractNumber}</span></footer>
    </article>
  )
}

function SignatureModal({ event, onClose, onSign, token, documentHash, onReview, emailVerificationRequired, documentLabel = 'contrato' }: {
  event: BuffetEvent
  onClose: () => void
  onSign: (signature: NonNullable<BuffetEvent['signature']>) => Promise<void> | void
  token: string
  emailVerificationRequired: boolean
  documentLabel?: 'contrato' | 'adendo'
  documentHash?: string
  onReview?: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [name, setName] = useState(event.clientName || '')
  const [document, setDocument] = useState(event.clientDocument || '')
  const [email, setEmail] = useState(event.clientEmail || '')
  const [emailCode, setEmailCode] = useState('')
  const [reviewRequired, setReviewRequired] = useState(false)
  const [sendingCode, setSendingCode] = useState(false)
  const [codeSent, setCodeSent] = useState(false)
  const [resendSeconds, setResendSeconds] = useState(0)
  const [resendAt, setResendAt] = useState(0)
  useEffect(() => {
    if (!resendAt) return
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000))
      setResendSeconds(remaining)
      if (!remaining) setResendAt(0)
    }
    tick()
    const timer = window.setInterval(tick,1000)
    window.document.addEventListener('visibilitychange',tick)
    return () => { window.clearInterval(timer); window.document.removeEventListener('visibilitychange',tick) }
  }, [resendAt])
  const [accepted, setAccepted] = useState(false)
  const [hasDrawn, setHasDrawn] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const drawing = useRef(false)

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    return { x: (e.clientX - rect.left) * (canvas.width / rect.width), y: (e.clientY - rect.top) * (canvas.height / rect.height) }
  }
  const start = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = point(e)
    const ctx = canvasRef.current?.getContext('2d')
    if (!p || !ctx) return
    drawing.current = true
    ctx.beginPath()
    ctx.moveTo(p.x, p.y)
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return
    const p = point(e)
    const ctx = canvasRef.current?.getContext('2d')
    if (!p || !ctx) return
    ctx.lineWidth = 2.2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = '#17211b'
    ctx.lineTo(p.x, p.y)
    ctx.stroke()
    setHasDrawn(true)
  }
  const stop = () => { drawing.current = false }
  const requestEmailCode = async () => {
    if (sendingCode || resendSeconds > 0) return
    setSendingCode(true)
    setError('')
    try {
      if (email.trim().toLowerCase() !== (event.clientEmail || '').trim().toLowerCase())
        throw new Error('Informe o mesmo e-mail que consta no ' + documentLabel + '.')
      const response = await fetch('/api/otp', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, documentHash })
      })
      const result = await response.json()
      if (result.code === 'review_required') setReviewRequired(true)
      if (response.status === 429 && result.retryAfter > 0) setResendAt(Date.now() + result.retryAfter * 1000)
      if (!response.ok) throw new Error(result.error || 'Falha ao enviar o código.')
      setEmailCode('')
      setCodeSent(true)
      setResendAt(Date.now() + 60_000)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao enviar o código.')
    } finally { setSendingCode(false) }
  }
  const clear = () => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
    setHasDrawn(false)
    setError('')
  }
  const submit = async () => {
    if (!accepted || !name.trim() || !document.trim() || !email.trim() || (emailVerificationRequired && !/^\d{6}$/.test(emailCode)) || !hasDrawn || !canvasRef.current) return
    setSubmitting(true)
    setError('')
    try {
      await onSign({
        signerName: name.trim(),
        signerDocument: document.trim(),
        signerEmail: email.trim(),
        emailCode: emailCode.trim(),
        clientTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        dataUrl: canvasRef.current.toDataURL('image/png'),
        signedAt: new Date().toISOString(),
        accepted: true
      })
    } catch (err) {
      if (err instanceof Error && err.name === 'review_required') setReviewRequired(true)
      setError(err instanceof Error ? err.message : 'Não foi possível concluir a assinatura.')
    } finally {
      setSubmitting(false)
    }
  }

  if (reviewRequired && onReview) return <div className="signature-backdrop">
    <div className="signature-modal" role="alertdialog" aria-label="Contrato atualizado">
      <h2>O contrato mudou</h2>
      <p className="lead">O buffet salvou uma nova versão. Confira as mudanças e peça um novo código antes de assinar.</p>
      <button className="btn btn-primary full" onClick={onReview}>Ver contrato atualizado</button>
    </div>
  </div>

  return (
    <div className="signature-backdrop">
      <div className="signature-modal" role="dialog" aria-modal="true" aria-labelledby="signature-title">
        <button className="modal-close" aria-label="Fechar assinatura" onClick={onClose} disabled={submitting}><X size={20} /></button>
        <div className="signature-icon"><PenLine size={22} /></div>
        <h2 id="signature-title">Confirme o aceite.</h2>
        <p className="lead">Confira seus dados e leia o {documentLabel} antes de assinar. O sistema registra a versão do documento e as evidências técnicas do aceite.</p>
        <div className="form-grid two signature-identity-grid">
          <Field label="Nome completo *" value={name} onChange={setName} />
          <Field label="CPF / CNPJ *" value={document} onChange={setDocument} />
          <div className="field span-2"><label htmlFor="signature-email">E-mail do signatário *</label>
            <input id="signature-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="nome@email.com" autoComplete="email" />
            <small>O endereço deve corresponder ao informado no {documentLabel}.</small>
          </div>
        </div>
        {emailVerificationRequired ? (
          <div className="signature-otp">
            <div><strong>Confirmação de e-mail</strong><span>Enviaremos um código único para o endereço cadastrado.</span></div>
            <button className="btn btn-quiet" type="button" onClick={requestEmailCode} disabled={sendingCode || submitting || resendSeconds > 0 || !email.includes('@')}>
              {sendingCode ? 'Enviando...' : resendSeconds > 0 ? 'Reenviar em ' + resendSeconds + 's' : codeSent ? 'Reenviar código' : 'Enviar código'}
            </button>
            <div className="field"><label htmlFor="signature-code">Código recebido *</label>
              <input id="signature-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" value={emailCode} onChange={(e) => setEmailCode(e.target.value.replace(/[\s-]/g, ''))} placeholder="6 dígitos" />
              <small>{codeSent ? 'Código enviado. Use o e-mail mais recente de confirmação da assinatura e confira o spam.' : 'Se já recebeu um código, pode digitá-lo aqui.'} Ele vale por 10 minutos.</small>
            </div>
          </div>
        ) : (
          <div className="signature-identity-note">A confirmação independente de e-mail ainda não está habilitada. Nome, documento e e-mail são declarados pelo signatário, e a assinatura registra evidências técnicas; este fluxo não constitui assinatura qualificada ICP-Brasil.</div>
        )}
        <div className="signature-pad-head"><label>Assinatura *</label><button onClick={clear} disabled={submitting}>Limpar</button></div>
        <canvas aria-label="Desenhe sua assinatura" ref={canvasRef} width={800} height={220} className="signature-pad" onPointerDown={start} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} onPointerLeave={stop} />
        <label className="accept-row"><input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} disabled={submitting} /><span>Confirmo que li integralmente esta versão do {documentLabel}, concordo com seus termos e autorizo o registro das evidências técnicas da assinatura (data e hora do servidor, IP informado pela infraestrutura, navegador, e-mail declarado ou confirmado e hashes de integridade).</span></label>
        {error && <div className="signature-error" role="alert">{error}</div>}
        <button className="btn btn-primary full" disabled={!accepted || name.trim().length < 4 || ![11, 14].includes(document.replace(/\D/g, '').length) || !email.includes('@') || (emailVerificationRequired && !/^\d{6}$/.test(emailCode)) || !hasDrawn || submitting} onClick={submit}><ClipboardSignature size={17} /> {submitting ? 'Registrando assinatura...' : 'Assinar e concluir ' + documentLabel}</button>
        <small className="legal-note">Ao concluir, você recebe um código de verificação e o registro técnico da assinatura, incluindo os hashes de integridade do documento e do comprovante.</small>
      </div>
    </div>
  )
}

function PublicSigningPage({ token }: { token: string }) {
  const [contract, setContract] = useState<RemoteContract | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [signing, setSigning] = useState(false)
  const [emailVerificationRequired, setEmailVerificationRequired] = useState(false)

  const loadContract = async () => {
    setLoading(true)
    setError('')
    try {
      const response = await fetch('/api/contracts?token=' + encodeURIComponent(token), { cache: 'no-store' })
      const data = await response.json()
      if (response.status === 404 || response.status === 400) throw new Error('Confira se o endereço está completo. Se o buffet alterou os dados do evento, peça o novo link de assinatura.')
      if (!response.ok) throw new Error(data.error || 'Contrato não encontrado.')
      setContract(data.contract)
      setEmailVerificationRequired(Boolean(data.emailVerificationRequired))
    } catch (err) {
      setError(err instanceof TypeError || err instanceof SyntaxError ? 'Verifique sua conexão e toque em Tentar novamente.' : err instanceof Error ? err.message : 'Não foi possível carregar o contrato.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadContract()
  }, [token])

  const signContract = async (signature: NonNullable<BuffetEvent['signature']>) => {
    const response = await fetch('/api/sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token,
        documentHash: contract?.documentHash,
        signerName: signature.signerName,
        signerDocument: signature.signerDocument,
        signerEmail: signature.signerEmail,
        emailCode: signature.emailCode,
        clientTimezone: signature.clientTimezone,
        dataUrl: signature.dataUrl,
        accepted: true
      })
    })
    const data = await response.json()
    if (data.code === 'review_required') throw Object.assign(new Error(data.error),{name:data.code})
    if (!response.ok) throw new Error(data.error || 'Não foi possível registrar a assinatura.')
    setContract(data.contract)
    setSigning(false)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  if (loading) {
    return <div className="public-state"><div className="public-state-card"><img className="brand-emblem brand-emblem--state" src={brandMark} alt="Buffet Akela" /><strong>Carregando contrato...</strong><span>Estamos buscando a versão segura do documento.</span></div></div>
  }

  if (error || !contract) {
    return <div className="public-state"><div className="public-state-card"><FileSignature size={34} /><strong>Não foi possível abrir este contrato</strong><span>{error || 'O link pode ter expirado ou estar incorreto.'}</span><button className="btn btn-quiet" onClick={loadContract}>Tentar novamente</button></div></div>
  }

  const signedEvent: BuffetEvent = {
    ...(contract.status === 'signed' && contract.document ? contract.document.event : contract.event),
    signature: contract.signature || contract.event.signature
  }
  const isSigned = contract.status === 'signed' && Boolean(contract.signature)
  const reportLink = '/api/evidence?token=' + encodeURIComponent(token)
  const verificationLink = contract.signature?.verificationCode ? '/verificar/' + encodeURIComponent(contract.signature.verificationCode) : ''

  return (
    <div className="public-contract-page">
      <header className="public-contract-header no-print">
        <div className="public-brand">
          <img className="brand-emblem" src={brandMark} alt="Buffet Akela" />
          <div><strong>{contract.settings.businessName}</strong><span>Documento para assinatura</span></div>
        </div>
        <div className="public-header-actions">
          <span className={isSigned ? 'status status--success' : 'status status--info'}>{isSigned ? 'Assinado' : 'Aguardando assinatura'}</span>
          <button className="btn btn-quiet" onClick={() => window.print()}><Printer size={16} /> Imprimir / PDF</button>
        </div>
      </header>

      {isSigned ? (
        <div className="signed-success no-print">
          <CheckCircle2 size={22} />
          <div><strong>Contrato assinado e registrado</strong><span>Guarde o documento e o comprovante técnico de auditoria, com código e hashes de verificação.</span>
            <div className="signed-success-actions">
              {verificationLink && <a className="btn btn-quiet" href={verificationLink} target="_blank" rel="noreferrer"><ShieldCheck size={15} /> Conferir registro</a>}
              {contract.signature?.receipt && <a className="btn btn-quiet" href={reportLink}><FileText size={15} /> Baixar comprovante JSON</a>}
            </div>
          </div>
        </div>
      ) : (
        <div className="signing-intro no-print">
          <div><span className="eyebrow">{contract.updatedAt ? 'CONTRATO ATUALIZADO' : 'ASSINATURA ELETRÔNICA'}</span><strong>Olá, {contract.event.clientName}.</strong><p>{contract.updatedAt ? 'O buffet atualizou este contrato. Confira os pagamentos, o saldo e as demais condições antes de assinar.' : 'Leia o contrato completo. Quando estiver de acordo, toque em Revisar e assinar.'}</p></div>
          <button className="btn btn-primary" onClick={() => setSigning(true)}><PenLine size={17} /> Revisar e assinar</button>
        </div>
      )}

      <ContractDocument event={signedEvent} menu={(isSigned && contract.document ? contract.document.menu : contract.menu) || undefined} services={isSigned && contract.document ? contract.document.services : contract.services} settings={isSigned && contract.document ? contract.document.settings : contract.settings} total={isSigned && contract.document ? contract.document.total : contract.total} templateOverride={(isSigned && contract.document ? contract.document.contractTemplate : contract.contractTemplate) || undefined} />

      {!isSigned && (
        <div className="public-sign-sticky no-print">
          <div><strong>Pronto para concluir?</strong><span>Sua assinatura será vinculada a esta versão do contrato.</span></div>
          <button className="btn btn-primary" onClick={() => setSigning(true)}><ClipboardSignature size={17} /> Assinar contrato</button>
        </div>
      )}

      {signing && <SignatureModal event={contract.document?.event || contract.event} token={token}
        documentHash={contract.documentHash} onReview={() => { setSigning(false); window.scrollTo(0,0); void loadContract() }} emailVerificationRequired={emailVerificationRequired} onClose={() => setSigning(false)} onSign={signContract} />}
    </div>
  )
}

function PublicAddendumPage({ token }: { token: string }) {
  const [addendum, setAddendum] = useState<RemoteAddendum | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [signing, setSigning] = useState(false)
  const [emailVerificationRequired, setEmailVerificationRequired] = useState(false)

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const response = await fetch('/api/addenda?token=' + encodeURIComponent(token), { cache: 'no-store' })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Adendo não encontrado.')
      setAddendum(body.addendum)
      setEmailVerificationRequired(Boolean(body.emailVerificationRequired))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível carregar o adendo.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [token])

  const sign = async (signature: NonNullable<BuffetEvent['signature']>) => {
    const response = await fetch('/api/addenda-sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token,
        signerName: signature.signerName,
        signerDocument: signature.signerDocument,
        signerEmail: signature.signerEmail,
        emailCode: signature.emailCode,
        clientTimezone: signature.clientTimezone,
        dataUrl: signature.dataUrl,
        accepted: true
      })
    })
    const body = await response.json()
    if (!response.ok) throw new Error(body.error || 'Não foi possível registrar a assinatura do adendo.')
    setAddendum(body.addendum)
    setSigning(false)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  if (loading) {
    return <div className="public-state"><div className="public-state-card"><img className="brand-emblem brand-emblem--state" src={brandMark} alt="Buffet Akela"/><strong>Carregando adendo...</strong><span>Buscando a versão segura do documento.</span></div></div>
  }

  if (error || !addendum) {
    return <div className="public-state"><div className="public-state-card"><FileText size={34}/><strong>Não foi possível abrir este adendo</strong><span>{error || 'O link pode estar incorreto.'}</span><button className="btn btn-quiet" onClick={load}>Tentar novamente</button></div></div>
  }

  const isSigned = addendum.status === 'signed' && Boolean(addendum.signature)
  const d = addendum.document
  const fakeEvent: BuffetEvent = {
    id: d.eventReference.id,
    contractNumber: d.originalContract.number,
    clientName: d.client.name,
    clientDocument: d.client.document,
    clientAddress: d.client.address || '',
    clientEmail: d.client.email,
    clientPhone: '',
    eventType: d.eventReference.type || 'Adendo contratual',
    eventDate: d.eventReference.date || new Date().toISOString().slice(0, 10),
    startTime: '',
    endTime: '',
    venue: '',
    guests: 0,
    menuId: '',
    serviceIds: [],
    notes: '',
    discount: 0,
    deposit: 0,
    status: 'Confirmado',
    contractStatus: isSigned ? 'Assinado' : 'Enviado',
    createdAt: addendum.createdAt,
    signature: addendum.signature || undefined
  }
  const verificationLink = addendum.signature?.verificationCode ? '/verificar/' + addendum.signature.verificationCode : ''
  const evidenceLink = '/api/evidence?kind=addendum&token=' + encodeURIComponent(token)

  return (
    <div className="public-addendum-page">
      <header className="public-contract-header no-print">
        <div className="public-brand"><img className="brand-emblem" src={brandMark} alt="Buffet Akela"/>
          <div><strong>{d.settings.businessName}</strong><span>Adendo contratual para assinatura</span></div></div>
        <div className="public-header-actions">
          <span className={isSigned ? 'status status--success' : 'status status--info'}>{isSigned ? 'Adendo assinado' : 'Aguardando assinatura'}</span>
          <button className="btn btn-quiet" onClick={() => window.print()}><Printer size={16}/> Imprimir / PDF</button>
        </div>
      </header>

      <div className="addendum-original-note no-print">
        <ShieldCheck size={19}/>
        <div><strong>Contrato original preservado</strong>
          <span>Este documento complementa o contrato {d.originalContract.number}. A assinatura deste adendo não substitui nem reescreve a versão original.</span>
          {d.originalContract.verificationCode && <a href={'/verificar/' + d.originalContract.verificationCode} target="_blank" rel="noreferrer">Conferir assinatura original</a>}
        </div>
      </div>

      {isSigned ? (
        <div className="signed-success no-print">
          <CheckCircle2 size={22}/>
          <div><strong>Adendo assinado e registrado</strong>
            <span>A nova assinatura foi vinculada a esta versão do adendo e ao hash do contrato original.</span>
            <div className="signed-success-actions">
              {verificationLink && <a className="btn btn-quiet" href={verificationLink} target="_blank" rel="noreferrer"><ShieldCheck size={15}/> Conferir registro</a>}
              <a className="btn btn-quiet" href={evidenceLink}><FileText size={15}/> Baixar comprovante JSON</a>
            </div>
          </div>
        </div>
      ) : (
        <div className="signing-intro no-print">
          <div><span className="eyebrow">NOVA ASSINATURA NECESSÁRIA</span><strong>Olá, {d.client.name}.</strong>
            <p>Leia o adendo completo. A assinatura abaixo registra sua concordância especificamente com estas alterações.</p></div>
          <button className="btn btn-primary" onClick={() => setSigning(true)}><PenLine size={17}/> Revisar e assinar adendo</button>
        </div>
      )}

      <AddendumDocument document={d} signature={addendum.signature}/>

      {!isSigned && (
        <div className="public-sign-sticky no-print">
          <div><strong>Concorda com as alterações?</strong><span>Uma nova assinatura será vinculada somente a este adendo.</span></div>
          <button className="btn btn-primary" onClick={() => setSigning(true)}><ClipboardSignature size={17}/> Assinar adendo</button>
        </div>
      )}

      {signing && <SignatureModal event={fakeEvent} token={token} documentLabel="adendo"
        emailVerificationRequired={emailVerificationRequired} onClose={() => setSigning(false)} onSign={sign}/>}
    </div>
  )
}

function PublicQuotePage({ token }: { token: string }) {
  const [quote, setQuote] = useState<RemoteQuote | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const loadQuote = async () => {
    setLoading(true)
    setError('')
    try {
      const response = await fetch('/api/quotes?token=' + encodeURIComponent(token), { cache: 'no-store' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Orçamento não encontrado.')
      setQuote(data.quote)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível carregar o orçamento.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadQuote()
  }, [token])

  if (loading) {
    return <div className="public-state"><div className="public-state-card"><img className="brand-emblem brand-emblem--state" src={brandMark} alt="Buffet Akela" /><strong>Carregando orçamento...</strong><span>Estamos preparando a sua proposta.</span></div></div>
  }

  if (error || !quote) {
    return <div className="public-state"><div className="public-state-card"><WalletCards size={34} /><strong>Não foi possível abrir este orçamento</strong><span>{error || 'O link pode estar incorreto.'}</span><button className="btn btn-quiet" onClick={loadQuote}>Tentar novamente</button></div></div>
  }

  const expired = new Date(quote.expiresAt).getTime() < Date.now()
  const phone = phoneDigits(quote.settings.phone)
  const whatsappText = encodeURIComponent('Olá! Gostaria de conversar sobre o orçamento ' + quote.event.contractNumber.replace('CTR-', 'ORC-') + ' para ' + quote.event.eventType + '.')

  return (
    <div className="public-quote-page">
      <header className="public-contract-header no-print">
        <div className="public-brand">
          <img className="brand-emblem" src={brandMark} alt="Buffet Akela" />
          <div><strong>{quote.settings.businessName}</strong><span>Proposta comercial</span></div>
        </div>
        <div className="public-header-actions">
          <span className={expired ? 'status status--neutral' : 'status status--success'}>{expired ? 'Validade encerrada' : 'Proposta válida'}</span>
          <button className="btn btn-quiet" onClick={() => window.print()}><Printer size={16} /> Salvar PDF</button>
        </div>
      </header>

      <div className="quote-public-intro no-print">
        <div><span className="eyebrow">PROPOSTA EXCLUSIVA</span><strong>Olá, {quote.event.clientName}.</strong><p>Confira abaixo todos os detalhes preparados para seu evento. Você pode salvar esta proposta em PDF ou falar diretamente com o buffet.</p></div>
        <a className="btn btn-primary" href={'https://wa.me/' + (phone.startsWith('55') ? phone : '55' + phone) + '?text=' + whatsappText} target="_blank" rel="noreferrer"><Send size={16} /> Falar com o buffet</a>
      </div>

      <QuoteDocument event={quote.event} menu={quote.menu || undefined} services={quote.services} settings={quote.settings} total={quote.total} expiresAt={quote.expiresAt} templateOverride={quote.contractTemplate} />
    </div>
  )
}

function App() {
  const signingMatch = window.location.pathname.match(/^\/assinar\/([^/]+)$/)
  const addendumMatch = window.location.pathname.match(/^\/adendo\/([^/]+)$/)
  const quoteMatch = window.location.pathname.match(/^\/orcamento\/([^/]+)$/)
  const verificationMatch = window.location.pathname.match(/^\/verificar\/([^/]+)$/)
  if (verificationMatch) return <VerificationPage code={verificationMatch[1]} />
  if (signingMatch) return <PublicSigningPage token={signingMatch[1]} />
  if (addendumMatch) return <PublicAddendumPage token={addendumMatch[1]} />
  if (quoteMatch) return <PublicQuotePage token={quoteMatch[1]} />
  return <WorkspaceGate>{(data, revision, user, logout) => <AdminApp initialWorkspace={data} initialRevision={revision} currentUser={user} onLogout={logout} />}</WorkspaceGate>
}

function Field({ label, value, onChange, type = 'text', placeholder = '', prefix = '' }: {
  label: string
  value: string
  onChange: (value: string) => void
  type?: string
  placeholder?: string
  prefix?: string
}) {
  const id = useId()
  return <div className="field"><label htmlFor={id}>{label}</label><div className={prefix ? 'input-prefix' : ''}>{prefix && <span>{prefix}</span>}<input id={id} type={type} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} /></div></div>
}

function EmptyState({ title, subtitle }: { title: string; subtitle: string }) {
  return <div className="empty-state"><CalendarDays size={28} /><strong>{title}</strong><span>{subtitle}</span></div>
}

export default App
