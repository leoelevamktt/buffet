import { mock } from 'node:test'
import { randomBytes } from 'node:crypto'
import nodemailer from 'nodemailer'

export const records = new Map()
export const workspace = {events:[],menus:[],services:[],settings:{},clients:[],receipts:[]}
const connection = {
  async query(sql) { return { rows: sql.includes('buffet_workspace') ? [{data:workspace}] : [] } },
  async connect(){return connection},
  release(){}
}
mock.module('../api/_db.js', { namedExports: { database: () => connection } })
export const messages = []
export const faults = { write: null, read: null, mail: false, compressed: false }
let version = 0
export function seed(path, value) {
  records.set(path, { text: JSON.stringify(value), etag: String(++version) })
}
class BlobPreconditionFailedError extends Error {
  constructor() { super('precondition failed') }
}
mock.module('@vercel/blob', { namedExports: {
  BlobPreconditionFailedError,
  get: async (path, options) => {
    const record = records.get(path)
    if (!record) return null
    const snapshot = { ...record }
    if (faults.read) await faults.read(path)
    const etag = faults.compressed && options?.headers?.['accept-encoding'] !== 'identity'
      ? 'W/' + snapshot.etag : snapshot.etag
    return { statusCode: 200, stream: new Response(snapshot.text).body, blob: { etag } }
  },
  head: async path => {
    const record = records.get(path)
    if (!record) throw new Error('Not found')
    return { etag: record.etag }
  },
  put: async (path, text, options) => {
    if (faults.write) await faults.write(path)
    const old = records.get(path)
    if (options.ifMatch && options.ifMatch !== old?.etag) throw new BlobPreconditionFailedError()
    if (old && !options.allowOverwrite) throw new Error('Blob already exists')
    records.set(path, { text, etag: String(++version) })
    return { etag: records.get(path).etag, pathname: path }
  },
  del: async (path, options = {}) => {
    if (options.ifMatch && records.get(path)?.etag !== options.ifMatch) throw new BlobPreconditionFailedError()
    records.delete(path)
  }
} })
mock.module('../api/_session.js', { namedExports: {
  requireAdmin: async (req, res) => {
    if (req.headers.authorization === 'test-admin') return { id: 'test', role: 'admin' }
    res.status(401).json({ error: 'Sessão ausente.' })
    return null
  }
} })
nodemailer.createTransport = () => ({ sendMail: async mail => {
  if (faults.mail) throw Object.assign(new Error('Test delivery failed'), { responseCode: 535 })
  messages.push(mail)
  return { accepted: [mail.to[0].address] }
} })
process.env.SIGNATURE_AUDIT_SECRET = randomBytes(32).toString('hex')
process.env.ADMIN_EMAIL_SMTP_USER = 'test'
process.env.ADMIN_EMAIL_SMTP_KEY = 'test'
process.env.ADMIN_EMAIL_FROM = 'sender@example.invalid'

export const handlers = Object.fromEntries(await Promise.all(['contracts', 'sign', 'addenda', 'addenda-sign', 'otp', 'verify', 'evidence']
  .map(async name => [name, (await import('../api/' + name + '.js')).default])))
export const read = path => JSON.parse(records.get(path).text)
export async function call(name, { method = 'GET', body = {}, query = {}, admin = false } = {}) {
  const res = { code: 200, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v },
    status(code) { this.code = code; return this }, json(body) { this.body = body; return this },
    send(body) { this.body = body; return this }, end() { return this } }
  await handlers[name]({ method, body, query, headers: { host: 'localhost', 'x-forwarded-proto': 'http', authorization: admin ? 'test-admin' : '' } }, res)
  return res
}
export const fixture = () => ({
  event: { id: randomBytes(8).toString('hex'), contractNumber: 'TESTE', clientName: 'Cliente de Teste', clientEmail: 'client@example.invalid',
    clientDocument: '12345678901', eventDate: '2027-12-01', eventTime: '18:00', guestCount: 30, durationHours: 4,
    type: 'Aniversário', title: 'Evento de teste', menuId: 'test', serviceIds: [], menuPricePerPerson: 50, discount: 0, downPayment: 0 },
  menu: null, services: [], settings: { businessName: 'Buffet Akela Teste', legalName: 'Teste', document: '12345678901' }, total: 1500, contractTemplate: null
})
export const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5WQAAAAASUVORK5CYII='
export const signingBody = token => ({ token, signerName: 'Cliente de Teste', signerDocument: '12345678901', signerEmail: 'client@example.invalid', accepted: true, dataUrl: png })
export function reset() { workspace.events=[]; records.clear(); messages.length = 0; faults.write = null; faults.read = null; faults.mail = false; faults.compressed = false }
