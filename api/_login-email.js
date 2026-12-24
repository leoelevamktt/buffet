import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import nodemailer from 'nodemailer'
import { isEmail, maskedEmail } from './_audit.js'

export const emailLoginConfigured = () => Boolean(
  process.env.ADMIN_EMAIL_SMTP_USER?.trim() && process.env.ADMIN_EMAIL_SMTP_KEY?.trim() && isEmail(process.env.ADMIN_EMAIL_FROM?.trim())
)
export const newEmailCode = () => String(randomInt(1_000_000)).padStart(6, '0')

export const emailCodeHash = (challenge, email, code) => createHmac('sha256', process.env.ADMIN_SESSION_SECRET)
  .update(JSON.stringify(['akela-login-email:v1', challenge, email, code])).digest('hex')

export function verifyEmailCode(challenge, email, code) {
  if (!challenge.email_code_hash || typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) return false
  return timingSafeEqual(Buffer.from(challenge.email_code_hash, 'hex'), Buffer.from(emailCodeHash(challenge.token_hash, email, code), 'hex'))
}

export async function sendEmail(email, subject, text) {
  const transport = nodemailer.createTransport({
    host: 'smtp-relay.brevo.com',
    port: 465,
    secure: true,
    auth: { user: process.env.ADMIN_EMAIL_SMTP_USER.trim(), pass: process.env.ADMIN_EMAIL_SMTP_KEY.trim() },
    connectionTimeout: 7000,
    greetingTimeout: 7000,
    socketTimeout: 7000
  })
  const delivery = await transport.sendMail({
    from: { name: 'Buffet Akela', address: process.env.ADMIN_EMAIL_FROM.trim() },
    to: [{ address: email }],
    subject, text
  }).catch(error => {
    const status = Number.isInteger(error.responseCode) ? ' (' + error.responseCode + ')' : ''
    throw new Error('Brevo SMTP recusou a entrega' + status + '.')
  })
  if (!delivery.accepted.length) throw new Error('Brevo SMTP recusou o destinatário.')
}

// A public label lets the person match each email to the requesting browser.
// It is independent of the six digits used for verification.
export function emailChallengeInfo(email, challenge) {
  const label = createHmac('sha256', process.env.ADMIN_SESSION_SECRET)
    .update('akela-mail-label:' + challenge.email_code_hash).digest().subarray(0, 4)
  const reference = Array.from(label, b => String.fromCharCode(65 + b % 26)).join('')
  const secondsLeft = Math.max(0, Math.min(300, Math.ceil((new Date(challenge.expires_at).getTime() - Date.now()) / 1000)))
  const resendWindow = Math.max(0, Math.ceil((challenge.created_at.getTime() + 300000 - Date.now()) / 1000))
  return { destination: maskedEmail(email), reference, secondsLeft, resendWindow, resendIn: Math.max(0, secondsLeft - 240) }
}

export const sendLoginCode = (email, code, reference) => sendEmail(email,
  'Código de acesso ao Buffet Akela • ' + reference,
  'Seu código de acesso é ' + code + '. Ele vale por 5 minutos.\n\nDigite os seis números na tela que mostra a referência ' + reference +
  '. Se pediu mais de um código, confira as letras antes de entrar.\n\nNão compartilhe seu código. Se não pediu o acesso, ignore este e-mail.')
