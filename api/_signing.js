import { get, put } from '@vercel/blob'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { sha256, EVIDENCE_VERSION } from './_audit.js'
import { emailLoginConfigured } from './_login-email.js'

export const signingEmailConfigured = () => emailLoginConfigured() && Boolean(process.env.SIGNATURE_AUDIT_SECRET?.length >= 32)
export const codeHash = (token, email, code) => createHmac('sha256', process.env.SIGNATURE_AUDIT_SECRET)
  .update('otp-v1:' + token + ':' + email + ':' + code).digest('hex')

export async function readRecord(path) {
  // Compressed responses can carry a weak ETag that Blob rejects for conditional writes.
  const result = await get(path, { access: 'private', useCache: false, headers: { 'accept-encoding': 'identity' } })
  if (!result || result.statusCode !== 200) return null
  const { etag } = result.blob
  if (!etag || etag.startsWith('W/')) {
    await result.stream.cancel()
    throw new Error('O armazenamento não retornou uma versão válida do documento.')
  }
  return { value: JSON.parse(await new Response(result.stream).text()), etag }
}

export async function emailEvidence(req, token, email, documentHash) {
  if (!signingEmailConfigured()) return { error: 'A confirmação de assinatura está indisponível. Tente novamente em instantes.' }
  const path = 'sign-otp/' + token + '.json'
  const record = await readRecord(path)
  if (!record) return { error: 'Solicite o código de confirmação enviado por e-mail.' }
  const challenge = record.value
  if (challenge.failedAttempts >= 5) return { error: 'Limite de tentativas atingido. Solicite outro código.' }
  const expires = Date.parse(challenge.expiresAt)
  if (!Number.isFinite(expires) || Date.now() >= expires) return { error: 'Código expirado. Solicite outro código.' }
  const otp = String(req.body?.emailCode || '').trim()
  const actual = codeHash(token, email, otp)
  const expected = challenge.digest
  const equal = /^\d{6}$/.test(otp) && /^[a-f0-9]{64}$/.test(expected || '') &&
    timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'))
  const valid = email === challenge.email && challenge.documentHash === documentHash && equal
  // Every attempt must win the same conditional write, including a correct concurrent guess.
  await put(path, JSON.stringify({ ...challenge, failedAttempts: challenge.failedAttempts + (valid ? 0 : 1), attemptId: randomUUID() }), {
    access: 'private', addRandomSuffix: false, allowOverwrite: true,
    ifMatch: record.etag, contentType: 'application/json'
  })
  if (!valid) return { error: 'Código incorreto ou dados do documento divergentes.' }
  return { verified: true, method: 'codigo-de-uso-unico-por-email', verifiedAt: new Date().toISOString() }
}

export async function saveSignedEvidence(record) {
  const isAddendum = record.document?.kind === 'contract-addendum'
  const archivePath = (isAddendum ? 'signed-addendum-archives/' : 'signed-archives/') +
    sha256(record.token) + '/' + record.signature.auditHash + '.json'
  const options = { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' }
  await put(archivePath, JSON.stringify(record), options)
  await put('verification/' + record.signature.verificationCode + '.json', JSON.stringify({
    version: EVIDENCE_VERSION, ...(isAddendum ? { documentType: 'contract-addendum' } : {}),
    archivePath, receiptHash: record.signature.auditHash
  }), options)
}
