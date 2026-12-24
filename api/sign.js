import { database } from './_db.js'
import { BlobPreconditionFailedError, put } from '@vercel/blob'
import { randomBytes } from 'node:crypto'
import {
  sha256, canonicalHash, auditSeal, signedDocumentPayload,
  isCode, isEmail, normalizeEmail, getTrustedIp, browserInfo,
  EVIDENCE_VERSION, TERMS_VERSION, VERIFICATION_POLICY
} from './_audit.js'
import { currentContract, needsReview, reviewMessage, readRecord, emailEvidence, saveSignedEvidence } from './_signing.js'

const contractPath = (token) => 'contracts/' + token + '.json'
const respondError = (res, status, error) => res.status(status).json({ error })
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0')
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return respondError(res, 405, 'Método não permitido.')
  }
  let client
  try {
    const body = req.body || {}
    const token = String(body.token || '')
    const signerName = String(body.signerName || '').trim().slice(0, 150)
    const signerDocument = String(body.signerDocument || '').replace(/[^0-9]/g, '')
    const signerEmail = normalizeEmail(body.signerEmail)
    if (!isCode(token) || signerName.length < 4 || ![11, 14].includes(signerDocument.length) ||
        !isEmail(signerEmail) || body.accepted !== true) {
      return respondError(res, 400, 'Confira nome completo, CPF/CNPJ, e-mail e o aceite expresso.')
    }
    const image = String(body.dataUrl || '')
    if (!/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(image) || image.length > 700_000)
      return respondError(res, 400, 'Assinatura desenhada inválida ou muito grande.')
    const imageBytes = Buffer.from(image.slice('data:image/png;base64,'.length), 'base64')
    if (imageBytes.length < 60 || imageBytes.length > 500_000 || imageBytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
      return respondError(res, 400, 'Envie uma assinatura PNG válida.')
    const stored = await readRecord(contractPath(token))
    let contract = stored?.value
    if (!contract) return respondError(res, 404, 'Contrato não encontrado ou link inválido.')
    if (contract.status !== 'pending' || contract.signature) {
      const previous = contract.signature
      if (contract.status === 'signed' && previous?.receipt && previous.signerName === signerName &&
          previous.signerDocument === signerDocument && previous.signerEmail === signerEmail &&
          previous.signatureImageHash === sha256(imageBytes)) {
        await saveSignedEvidence(contract)
        return res.status(200).json({contract})
      }
      return respondError(res, 409, 'Este documento já foi assinado. Recarregue a página para consultar o registro.')
    }
    const invitedEmail = normalizeEmail(contract.document?.event?.clientEmail || contract.event?.clientEmail)
    if (!isEmail(invitedEmail) || signerEmail !== invitedEmail)
      return respondError(res, 400, 'O e-mail deve ser o mesmo informado no contrato.')
    const invitedDocument = String(contract.document?.event?.clientDocument || contract.event?.clientDocument || '').replace(/[^0-9]/g, '')
    if ([11, 14].includes(invitedDocument.length) && signerDocument !== invitedDocument)
      return respondError(res, 400, 'O CPF/CNPJ não corresponde ao cadastro do contrato.')
    // Lock the workspace version through the conditional Blob write. A payment
    // committed before this point must be reviewed. Later ones stay in the ledger.
    if (contract.document) {
      client = await database().connect()
      await client.query('BEGIN')
      contract = await currentContract(contract,client)
      if (needsReview(contract,body.documentHash))
        return res.status(409).json({code:'review_required',error:reviewMessage})
    }
    const original = contract.document || signedDocumentPayload(contract)
    const documentHash = canonicalHash(original)
    if (contract.documentHash && contract.documentHash !== documentHash)
      return respondError(res, 409, 'A versão original do contrato sofreu alterações e não pode ser assinada.')
    const emailVerification = await emailEvidence(req, token, signerEmail, documentHash)
    if (emailVerification.error) return respondError(res, 400, emailVerification.error)
    const observed = getTrustedIp(req)
    const device = browserInfo(req)
    const signedAt = new Date().toISOString()
    const verificationCode = randomBytes(24).toString('base64url')
    const signatureImageHash = sha256(imageBytes)
    const receipt = {
      version: EVIDENCE_VERSION, signatureType: VERIFICATION_POLICY,
      contractTokenHash: sha256(token), documentHash, signatureImageHash,
      documentVersion: Number(contract.version) || 1,
      originalCreatedAt: contract.createdAt,
      signerName, signerDocument, signerEmail,
      emailVerification, signedAt, serverTimeBasis: 'UTC-servidor',
      clientTimezone: String(body.clientTimezone || 'não informada').slice(0, 75),
      ip: observed.ip, ipSource: observed.source, ...device,
      accepted: true, termsVersion: TERMS_VERSION,
      method: 'assinatura-eletronica-desenhada-com-trilha-de-auditoria',
      verificationCode
    }
    const receiptHash = canonicalHash(receipt)
    const seal = auditSeal(receiptHash)
    const signature = {
      signerName, signerDocument, signerEmail, dataUrl: image,
      signedAt, documentHash, signatureImageHash,
      auditHash: receiptHash, auditSeal: seal,
      auditAlgorithm: 'SHA-256/HMAC-SHA-256', verificationCode,
      emailVerification, ip: observed.ip, ipSource: observed.source,
      userAgent: device.userAgent, acceptLanguage: device.acceptLanguage,
      method: receipt.method, accepted: true, termsVersion: TERMS_VERSION,
      signatureType: VERIFICATION_POLICY, evidenceVersion: EVIDENCE_VERSION,
      receipt
    }
    const updated = {
      ...contract, version: EVIDENCE_VERSION, document: original,
      documentHash, documentOrigin: original.sharedRevision ? 'revisado-antes-da-assinatura' : contract.document ? 'congelado-no-convite' : 'legado-congelado-na-assinatura',
      status: 'signed', signedAt, signature,
      event: { ...original.event, contractStatus: 'Assinado', status: 'Confirmado', signature }
    }
    await saveSignedEvidence(updated)
    await put(contractPath(token), JSON.stringify(updated), {
      access: 'private', addRandomSuffix: false, allowOverwrite: true,
      ifMatch: stored.etag, contentType: 'application/json'
    })
    return res.status(200).json({ contract: updated })
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError || String(error?.message || '').toLowerCase().includes('precondition'))
      return respondError(res, 409, 'Assinatura simultânea ou contrato alterado. Recarregue a página.')
    console.error('sign_api_error', error?.message)
    return respondError(res, 500, 'Não foi possível registrar a assinatura agora.')
  } finally {
    if (client) {
      try { await client.query('ROLLBACK') } finally { client.release() }
    }
  }
}
