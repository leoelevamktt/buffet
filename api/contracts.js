import { currentContract, readRecord, signingEmailConfigured } from './_signing.js'
import { BlobPreconditionFailedError, del, put } from '@vercel/blob'
import { randomBytes } from 'node:crypto'
import { requireAdmin } from './_session.js'
import { canonicalHash, signedDocumentPayload, getTrustedIp, browserInfo, isEmail, isCode, normalizeEmail, EVIDENCE_VERSION } from './_audit.js'

const pathnameFor = (token) => 'contracts/' + token + '.json'

const readContract = async token => (await readRecord(pathnameFor(token)))?.value || null

function publicUrl(req, token) {
  const proto = req.headers['x-forwarded-proto'] || 'https'
  const host = req.headers['x-forwarded-host'] || req.headers.host
  return proto + '://' + host + '/assinar/' + token
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0')

  try {
    if (req.method === 'GET') {
      const token = String(req.query.token || '')
      if (!isCode(token)) return res.status(400).json({ error: 'Token inválido.' })

      const contract = await readContract(token)
      if (!contract) return res.status(404).json({ error: 'Contrato não encontrado ou link inválido.' })

      if (req.query.statusOnly === '1' && contract.status === 'pending')
        return res.status(200).json({contract:{status:'pending'}})
      const current = await currentContract(contract)
      if (!current) return res.status(409).json({error:'Esta versão não está disponível. Peça o link atualizado ao buffet.'})
      return res.status(200).json({ contract: current, emailVerificationRequired: signingEmailConfigured() })
    }

    if (req.method === 'DELETE') {
      if (!(await requireAdmin(req, res))) return
      const token = String(req.query.token || '')
      if (!isCode(token)) return res.status(400).json({ error: 'Token inválido.' })
      const stored = await readRecord(pathnameFor(token))
      const contract = stored?.value
      if (!contract) return res.status(204).end()
      if (contract.status === 'signed') return res.status(409).json({ error: 'Contrato assinado não pode ser revogado.' })
      await del(pathnameFor(token), { ifMatch: stored.etag })
      return res.status(204).end()
    }

    if (req.method === 'POST') {
      if (!(await requireAdmin(req, res))) return
      const body = req.body || {}
      const { event, menu, services, settings, total, contractTemplate } = body

      if (!event?.id || typeof event.clientName !== 'string' || !event.clientName.trim() || !event.eventDate || !settings?.businessName) {
        return res.status(400).json({ error: 'Dados obrigatórios do contrato não foram informados.' })
      }
      const clientEmail = normalizeEmail(event.clientEmail)
      if (!isEmail(clientEmail)) {
        return res.status(400).json({ code: 'invalid_client_email', error: 'Informe um e-mail válido do cliente no evento. Ele receberá nesse endereço o código para assinar.' })
      }

      const token = randomBytes(32).toString('base64url')
      const createdAt = new Date().toISOString()
      const observed = getTrustedIp(req)
      const issuedEvent = { ...event, clientEmail, signature: undefined, contractStatus: 'Enviado' }
      const document = signedDocumentPayload({ event: issuedEvent, menu: menu || null, services: Array.isArray(services) ? services : [], settings, total: Number(total) || 0, contractTemplate: contractTemplate || null })
      const contract = {
        token,
        version: EVIDENCE_VERSION,
        document,
        documentHash: canonicalHash(document),
        invitation: { createdAt, originIp: observed.ip, ipSource: observed.source, ...browserInfo(req), destinationEmail: clientEmail, method: 'link compartilhável', deliveryVerified: false },
        status: 'pending',
        createdAt,
        event: issuedEvent,
        menu: menu || null,
        services: Array.isArray(services) ? services : [],
        settings,
        total: Number(total) || 0,
        contractTemplate: contractTemplate || null,
        signature: null
      }

      await put(pathnameFor(token), JSON.stringify(contract), {
        access: 'private',
        addRandomSuffix: false,
        contentType: 'application/json'
      })

      return res.status(201).json({
        token,
        url: publicUrl(req, token),
        contract
      })
    }

    res.setHeader('Allow', 'GET, POST, DELETE')
    return res.status(405).json({ error: 'Método não permitido.' })
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError) return res.status(409).json({ error: 'O contrato foi alterado. Atualize a página.' })
    console.error('contracts_api_error', error?.message)
    return res.status(500).json({ error: 'Não foi possível processar o contrato agora.' })
  }
}
