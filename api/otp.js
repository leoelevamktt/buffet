import { put, del } from '@vercel/blob'
import { randomInt, createHmac } from 'node:crypto'
import { isCode, isEmail, normalizeEmail, canonicalHash, signedDocumentPayload } from './_audit.js'
import { sendEmail } from './_login-email.js'
import { currentContract, needsReview, reviewMessage, readRecord, codeHash, signingEmailConfigured } from './_signing.js'

const pathFor = (token) => 'sign-otp/' + token + '.json'
const contractPath = (token) => 'contracts/' + token + '.json'
const addendumPath = (token) => 'addenda/' + token + '.json'
const tooMany = (record) => record && record.totalSent >= 5 && Date.now() - Date.parse(record.windowStartedAt || record.sentAt) < 15 * 60_000
const read = async path => (await readRecord(path))?.value || null

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0')
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' })
  if (!signingEmailConfigured())
    return res.status(503).json({ error: 'Verificação por e-mail ainda não configurada pelo buffet.' })
  const token = String(req.body?.token || '')
  if (!isCode(token)) return res.status(400).json({ error: 'Link inválido.' })
  try {
    const invitation = await read(contractPath(token))
    const contract = await currentContract(invitation)
    if (invitation?.status === 'pending' && needsReview(contract,req.body.documentHash))
      return res.status(409).json({code:'review_required',error:reviewMessage})
    const addendum = contract ? null : await read(addendumPath(token))
    const record = contract || addendum
    if (!record || record.status !== 'pending') return res.status(409).json({ error: 'Este documento não está disponível para assinatura.' })
    const email = normalizeEmail(contract
      ? (contract.document?.event?.clientEmail || contract.event?.clientEmail)
      : addendum?.document?.client?.email)
    if (!isEmail(email)) return res.status(400).json({ error: 'E-mail do destinatário ausente ou inválido.' })
    const previousRecord = await readRecord(pathFor(token))
    const previous = previousRecord?.value
    const now = Date.now()
    if (tooMany(previous)) return res.status(429).json({ error: 'Limite de envio atingido. Aguarde 15 minutos para tentar novamente.' })
    const retryAfter = previous ? Math.ceil((Date.parse(previous.sentAt) + 60_000 - now) / 1000) : 0
    if (retryAfter > 0) {
      res.setHeader('Retry-After',String(retryAfter))
      return res.status(429).json({ retryAfter, error: 'Aguarde o fim da contagem para pedir outro código.' })
    }
    const recentWindow = previous && now - Date.parse(previous.windowStartedAt || previous.sentAt) < 15 * 60_000
    const code = String(randomInt(100000, 1000000))
    const challenge = {
      tokenHash: createHmac('sha256', process.env.SIGNATURE_AUDIT_SECRET).update(token).digest('hex'),
      email, documentHash: record.documentHash || canonicalHash(record.document || signedDocumentPayload(record)),
      digest: codeHash(token, email, code), sentAt: new Date().toISOString(),
      expiresAt: new Date(now + 10 * 60_000).toISOString(),
      failedAttempts: 0, totalSent: (recentWindow ? previous.totalSent : 0) + 1,
      windowStartedAt: recentWindow ? (previous.windowStartedAt || previous.sentAt) : new Date(now).toISOString()
    }
    const stored = await put(pathFor(token), JSON.stringify(challenge), {
      access: 'private', addRandomSuffix: false, allowOverwrite: Boolean(previousRecord),
      contentType: 'application/json', ...(previousRecord ? { ifMatch: previousRecord.etag } : {})
    })
    try {
      await sendEmail(email, 'Código de confirmação da assinatura — Buffet Akela',
        'Seu código de confirmação é ' + code + '. Válido por 10 minutos. Não compartilhe o código com terceiros.')
    } catch (error) {
      await del(pathFor(token), { ifMatch: stored.etag }).catch(() => {})
      throw error
    }
    return res.status(200).json({ sent: true, destinationMasked: email.replace(/(^.{2}).+(@.*$)/, '$1***$2'), expiresMinutes: 10 })
  } catch (error) {
    if (String(error?.message || '').toLowerCase().includes('precondition'))
      return res.status(409).json({ error: 'Solicitação simultânea. Tente novamente.' })
    console.error('otp_request_failed', error?.message)
    return res.status(500).json({ error: 'Não foi possível enviar o código agora.' })
  }
}

export { codeHash }
