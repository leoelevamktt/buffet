import { test } from 'node:test'
import assert from 'node:assert/strict'
import { call, fixture, signingBody, records, read, reset, seed, faults, messages, workspace } from './_signing-test-harness.mjs'
const create = async () => {
  const result = await call('contracts', { method: 'POST', admin: true, body: fixture() })
  assert.equal(result.code, 201)
  return result.body.token
}
const requestCode = async token => {
  const response = await call('otp', { method: 'POST', body: { token } })
  assert.equal(response.code, 200)
  return messages.at(-1).text.match(/\b[0-9]{6}\b/)[0]
}
const sign = (token, emailCode, patch = {}) => call('sign', { method: 'POST', body: { ...signingBody(token), emailCode, ...patch } })

test('contract links require a usable client email and normalize saved contact details', async () => {
  reset()
  const body = fixture()
  for (const email of ['', 'cliente-sem-dominio']) {
    body.event.clientEmail = email
    const invalid = await call('contracts', { method: 'POST', admin: true, body })
    assert.equal(invalid.code, 400)
    assert.equal(invalid.body.code, 'invalid_client_email')
    assert.equal(records.size, 0)
  }
  body.event.clientEmail = '  Client@Example.Invalid  '
  const issued = await call('contracts', { method: 'POST', admin: true, body })
  assert.equal(issued.code, 201)
  const { contract } = issued.body
  assert.equal(contract.event.clientEmail, 'client@example.invalid')
  assert.equal(contract.invitation.destinationEmail, contract.document.event.clientEmail)
  assert.equal((await sign(contract.token, await requestCode(contract.token))).code, 200)
})

test('admin emission, client confirmation, signature, proof and safe retry', async () => {
  reset()
  assert.equal((await call('contracts', { method: 'POST', body: fixture() })).code, 401)
  const token = await create()
  const page = await call('contracts', { query: { token } })
  assert.equal(page.code, 200)
  assert.equal(page.body.emailVerificationRequired, true)
  assert.equal((await sign(token, '')).code, 400)
  const code = await requestCode(token)
  assert.match(messages[0].subject, /assinatura/i)
  assert.equal((await sign(token, 'abcdef')).code, 400)
  assert.equal((await sign(token, code, { signerEmail: 'other@example.invalid' })).code, 400)
  assert.equal((await sign(token, code, { signerDocument: '00000000000' })).code, 400)
  assert.equal((await sign(token, code, { accepted: false })).code, 400)
  const signed = await sign(token, code)
  assert.equal(signed.code, 200)
  assert.equal(signed.body.contract.signature.emailVerification.verified, true)
  const verification = signed.body.contract.signature.verificationCode
  assert.equal((await call('verify', { query: { code: verification } })).body.integrity, true)
  const evidence = await call('evidence', { query: { token } })
  assert.equal(evidence.code, 200)
  assert.equal(JSON.parse(evidence.body).integrity, true)
  assert.equal((await call('contracts', { method: 'DELETE', admin: true, query: { token } })).code, 409)
  assert.equal((await call('otp', { method: 'POST', body: { token } })).code, 409)
  const retry = await sign(token, code)
  assert.equal(retry.code, 200)
  assert.equal(retry.body.contract.signature.verificationCode, verification)
})
test('expired, wrong and repeatedly guessed codes never sign', async () => {
  reset()
  const token = await create(), code = await requestCode(token)
  const key = 'sign-otp/' + token + '.json'
  const record = read(key)
  records.set(key, { ...records.get(key), text: JSON.stringify({ ...record, expiresAt: '2000-01-01' }) })
  assert.equal((await sign(token, code)).code, 400)
  records.set(key, { ...records.get(key), text: JSON.stringify(record) })
  for (let attempt = 0; attempt < 6; attempt++) assert.equal((await sign(token, code === '000000' ? '999999' : '000000')).code, 400)
  assert.equal((await sign(token, code)).code, 400)
  assert.equal(read('contracts/' + token + '.json').status, 'pending')
})
test('email failures are retryable and rapid resend is throttled', async () => {
  reset()
  const token = await create()
  faults.mail = true
  assert.equal((await call('otp', { method: 'POST', body: { token } })).code, 500)
  faults.mail = false
  await requestCode(token)
  const rapid = await call('otp', { method:'POST', body:{token} })
  assert.equal(rapid.code,429)
  assert.ok(rapid.body.retryAfter > 0 && rapid.body.retryAfter <= 60)
})
test('storage failure leaves pending signature retryable', async () => {
  reset()
  const token = await create(), code = await requestCode(token)
  faults.write = async path => { if (path.startsWith('verification/')) throw new Error('Storage unavailable') }
  assert.equal((await sign(token, code)).code, 500)
  assert.equal(read('contracts/' + token + '.json').status, 'pending')
  faults.write = null
  assert.equal((await sign(token, code)).code, 200)
})
test('a revoked contract cannot be recreated by a signature read earlier', async () => {
  reset()
  const token = await create(), code = await requestCode(token), path = 'contracts/' + token + '.json'
  faults.read = async key => {
    if (key === path) { faults.read = null; records.delete(path) }
  }
  const response = await sign(token, code)
  assert.equal(response.code, 409)
  assert.equal(records.has(path), false)
})
test('contract and addendum revocations use the uncompressed version and preserve concurrent changes', async () => {
  reset()
  faults.compressed = true
  const contractToken = await create()
  assert.equal((await call('contracts', { method: 'DELETE', admin: true, query: { token: contractToken } })).code, 204)
  assert.equal((await call('contracts', { query: { token: contractToken } })).code, 404)

  const token = await create()
  const path = 'addenda/' + token + '.json'
  seed(path, { status: 'pending' })
  faults.read = async key => {
    if (key === path) {
      faults.read = null
      seed(path, { status: 'signed' })
    }
  }
  const revoke = () => call('addenda', { method: 'DELETE', admin: true, query: { token } })
  assert.equal((await revoke()).code, 409)
  assert.equal(read(path).status, 'signed')
  assert.equal((await revoke()).code, 409)
  seed(path, { status: 'pending' })
  assert.equal((await revoke()).code, 204)
  assert.equal(records.has(path), false)
})
test('addendum emission and signature preserve the signed original', async () => {
  reset()
  faults.compressed = true
  const token = await create(), code = await requestCode(token)
  assert.equal((await sign(token, code)).code, 200)
  const original = read('contracts/' + token + '.json')
  const result = await call('addenda', { method: 'POST', admin: true, body: {
    originalContractToken: token, html: '<p>Alteração de teste, sem validade contratual.</p>', number: 'TESTE-AD', title: 'Adendo de teste',
    client: { name: 'Cliente de Teste', document: '12345678901', email: 'client@example.invalid' },
    settings: { businessName: 'Buffet Akela Teste' }, eventReference: { id: original.event.id }
  } })
  assert.equal(result.code, 201)
  const addToken = result.body.token
  const addCode = await requestCode(addToken)
  const signed = await call('addenda-sign', { method: 'POST', body: { ...signingBody(addToken), emailCode: addCode } })
  assert.equal(signed.code, 200)
  const proof = await call('verify', { query: { code: signed.body.addendum.signature.verificationCode } })
  assert.equal(proof.body.integrity, true)
  assert.deepEqual(read('contracts/' + token + '.json'), original)
})
test('simultaneous signatures cannot replace each other or publish an uncommitted proof', async () => {
  reset()
  const token = await create(), code = await requestCode(token)
  const attempts = await Promise.all([sign(token, code), sign(token, code, { signerName: 'Outro Signatário' })])
  assert.deepEqual(attempts.map(x => x.code).sort(), [200, 409])
  const current = read('contracts/' + token + '.json')
  for (const path of records.keys()) {
    if (!path.startsWith('verification/')) continue
    const proof = await call('verify', { query: { code: path.slice('verification/'.length, -5) } })
    assert.equal(proof.body.integrity, path.includes(current.signature.verificationCode))
  }
})
test('editing or revoking a document blocks its previous signing state', async () => {
  reset()
  const token = await create(), code = await requestCode(token)
  const path = 'contracts/' + token + '.json'
  const pending = read(path)
  records.set(path, { ...records.get(path), text: JSON.stringify({ ...pending, document: { ...pending.document, total: 99999 } }) })
  assert.equal((await sign(token, code)).code, 409)
  assert.equal((await call('contracts', { method: 'DELETE', query: { token }, admin: true })).code, 204)
  assert.equal((await call('contracts', { query: { token } })).code, 404)
  assert.equal((await sign(token, code)).code, 404)
})
test('missing links and malformed requests produce usable errors', async () => {
  reset()
  assert.equal((await call('contracts', { query: { token: '../private' } })).code, 400)
  assert.equal((await call('contracts', { query: { token: 'a'.repeat(43) } })).code, 404)
  assert.equal((await call('sign', { method: 'GET' })).code, 405)
  assert.equal((await call('sign', { method: 'POST' })).code, 400)
  assert.equal((await call('contracts', { method: 'POST', admin: true, body: { ...fixture(), event: {} } })).code, 400)
})
test('resend replaces the previous code and the send budget recovers after fifteen minutes', async () => {
  reset()
  const token = await create(), oldCode = await requestCode(token), key = 'sign-otp/' + token + '.json'
  const challenge = read(key)
  seed(key, { ...challenge, sentAt: new Date(Date.now() - 61_000).toISOString() })
  const code = await requestCode(token)
  if (oldCode !== code) assert.equal((await sign(token, oldCode)).code, 400)
  assert.equal(read(key).totalSent, 2)
  seed(key, { ...read(key), totalSent: 5 })
  assert.equal((await call('otp', { method: 'POST', body: { token } })).code, 429)
  const expiredWindow = new Date(Date.now() - 16 * 60_000).toISOString()
  seed(key, { ...read(key), sentAt: expiredWindow, windowStartedAt: expiredWindow })
  const fresh = await requestCode(token)
  assert.equal(read(key).totalSent, 1)
  assert.equal((await sign(token, fresh)).code, 200)
})
test('a retry repairs missing proof without changing an existing signature', async () => {
  reset()
  const token = await create(), code = await requestCode(token)
  const signed = await sign(token, code)
  const verification = signed.body.contract.signature.verificationCode
  records.delete('verification/' + verification + '.json')
  assert.equal((await call('verify', { query: { code: verification } })).code, 404)
  assert.equal((await sign(token, code)).code, 200)
  assert.equal((await call('verify', { query: { code: verification } })).body.integrity, true)
  assert.deepEqual(read('contracts/' + token + '.json'), signed.body.contract)
})
test('legacy pending documents and company identifiers remain signable', async () => {
  reset()
  const token = await create(), path = 'contracts/' + token + '.json'
  const legacy = read(path)
  delete legacy.document
  delete legacy.documentHash
  legacy.event.clientDocument = '12345678000190'
  seed(path, legacy)
  const code = await requestCode(token)
  assert.equal((await sign(token, code)).code, 400)
  const signed = await sign(token, code, { signerDocument: '12.345.678/0001-90' })
  assert.equal(signed.code, 200)
  assert.equal(signed.body.contract.signature.signerDocument, '12345678000190')
  assert.equal((await call('verify', { query: { code: signed.body.contract.signature.verificationCode } })).body.integrity, true)
})
test('missing email configuration fails closed', async () => {
  reset()
  const token = await create(), code = await requestCode(token)
  const smtp = process.env.ADMIN_EMAIL_SMTP_KEY
  try {
    delete process.env.ADMIN_EMAIL_SMTP_KEY
    assert.equal((await call('otp', { method: 'POST', body: { token } })).code, 503)
    assert.equal((await sign(token, code)).code, 400)
    assert.equal(read('contracts/' + token + '.json').status, 'pending')
  } finally { process.env.ADMIN_EMAIL_SMTP_KEY = smtp }
})
test('a concurrent correct guess must claim its challenge before signing', async () => {
  reset()
  const token = await create(), code = await requestCode(token), key = 'sign-otp/' + token + '.json'
  faults.read = async path => {
    if (path === key) {
      faults.read = null
      seed(key, { ...read(key), failedAttempts: 5 })
    }
  }
  assert.equal((await sign(token, code)).code, 409)
  assert.equal(read('contracts/' + token + '.json').status, 'pending')
})

test('a pending link follows committed payments and edits, requiring a fresh review before signing', async () => {
  reset()
  const token = await create()
  const page = () => call('contracts', {query:{token}})
  const first = (await page()).body.contract
  const previous = await requestCode(token)
  const live = {...first.event,shareToken:token,sharedRevision:'rev1',
    receivedPayments:[{id:'p1',date:'2026-12-24',amount:325,method:'PIX',notes:'internal-only'}]}
  workspace.events.push(live)
  const revised = (await page()).body.contract
  assert.equal(revised.event.receivedPayments?.[0]?.amount,325)
  assert.deepEqual(revised.event,revised.document.event)
  assert.ok(!JSON.stringify(revised).includes('internal-only'))
  assert.notEqual(first.documentHash,revised.documentHash)
  assert.equal((await sign(token,previous)).code,409)
  assert.equal((await sign(token,previous,{documentHash:first.documentHash})).code,409)
  const otp = documentHash => call('otp',{method:'POST',body:{token,documentHash}})
  assert.equal((await otp(first.documentHash)).code,409)
  assert.equal(messages.length,1)
  assert.equal((await sign(token,previous,{documentHash:revised.documentHash})).code,400)
  live.sharedRevision='rev2'
  live.customContractFullHtml='<p>Texto atualizado do contrato</p>'
  const last=(await page()).body.contract
  assert.equal(last.event.customContractFullHtml,live.customContractFullHtml)
  assert.notEqual(last.documentHash,revised.documentHash)
  const otpKey='sign-otp/'+token+'.json'
  seed(otpKey,{...read(otpKey),sentAt:new Date(Date.now()-61000).toISOString()})
  assert.equal((await otp(last.documentHash)).code,200)
  const code=messages.at(-1).text.match(/\b[0-9]{6}\b/)[0]
  assert.equal((await sign(token,code,{documentHash:revised.documentHash})).code,409)
  const result=await sign(token,code,{documentHash:last.documentHash})
  assert.equal(result.code,200)
  live.receivedPayments[0].amount=515
  live.sharedRevision='rev3'
  const frozen=(await page()).body.contract
  assert.equal(frozen.document.event.receivedPayments[0].amount,325)
  assert.equal(frozen.signature.documentHash,last.documentHash)
  assert.equal((await call('verify',{query:{code:frozen.signature.verificationCode}})).body.integrity,true)
})
test('a contract link never picks up data from a different event or recipient', async () => {
  reset()
  const token=await create()
  const page=()=>call('contracts',{query:{token}})
  const original=(await page()).body.contract
  const live={...original.event,shareToken:'wrong',sharedRevision:'rev1',receivedPayments:[{amount:99}]}
  workspace.events.push(live)
  assert.deepEqual((await page()).body.contract,original)
  live.shareToken=token
  live.clientEmail='other@example.invalid'
  assert.equal((await page()).code,409)
  live.clientEmail=original.event.clientEmail
  live.id='other'
  assert.equal((await page()).code,409)
})
