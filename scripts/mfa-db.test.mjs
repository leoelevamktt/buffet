import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomBytes, randomUUID } from 'node:crypto'
import * as OTPAuth from 'otpauth'
import nodemailer from 'nodemailer'

test('MFA protects administrative data without a shared password in an isolated schema',{skip:!process.env.SECURITY_TEST_DATABASE_URL,timeout:120000},async()=>{
  process.env.DATABASE_URL=process.env.SECURITY_TEST_DATABASE_URL
  process.env.ADMIN_SESSION_SECRET=randomBytes(32).toString('hex')
  process.env.MFA_ENCRYPTION_KEY=randomBytes(32).toString('hex')
  process.env.WORKSPACE_ENCRYPTION_KEY=randomBytes(32).toString('hex')
  process.env.VERCEL_ENV='production'
  const {database}=await import('../api/_db.js')
  const {passwordHash}=await import('../api/_password.js')
  const {invitationHash,passwordProof,encryptSecret,newSecret}=await import('../api/_mfa-crypto.js')
  const {createSession,setSessionCookie}=await import('../api/_session.js')
  const {default:session}=await import('../api/session.js')
  const mfa=(req,res)=>session({...req,query:{flow:'mfa'}},res)
  const master=(req,res)=>session({...req,query:{flow:'master'}},res)
  const activity=(req,res)=>session({...req,query:{flow:'activity'}},res)
  const {default:workspace}=await import('../api/workspace.js')
  const {default:users}=await import('../api/users.js')
  const pool=database(),connect=pool.connect.bind(pool),query=pool.query.bind(pool)
  const schema='akela_mfa_test_'+randomBytes(8).toString('hex')
  const response=()=>({code:200,headers:{},body:null,setHeader(k,v){this.headers[k.toLowerCase()]=v},getHeader(k){return this.headers[k.toLowerCase()]},status(n){this.code=n;return this},json(b){this.body=b;return this}})
  const call=async(handler,method,body={},cookie='')=>{const res=response();await handler({method,body,url:'/test',headers:{cookie,host:'localhost',origin:'https://localhost','x-vercel-forwarded-for':'192.0.2.10'}},res);return res}
  const cookie=(res,name)=>{const headers=[res.headers['set-cookie']].flat().filter(Boolean);return headers.find(h=>h.startsWith(name+'='))?.split(';')[0]}
  const username='sample',password='Temporary!Security#Test2026',userId=randomUUID(),encoded=await passwordHash(password)
  try {
    await query(`CREATE SCHEMA ${schema}`)
    pool.connect=async()=>{
      const db=await connect()
      return {query:async(text,values)=>{const result=await db.query(text,values);if(text==='BEGIN')await db.query(`SET LOCAL search_path TO ${schema},pg_catalog`);return result},release:()=>db.release()}
    }
    pool.query=async(text,values)=>{const db=await connect();try{await db.query('BEGIN');await db.query(`SET LOCAL search_path TO ${schema},pg_catalog`);const result=await db.query(text,values);await db.query('COMMIT');return result}catch(error){await db.query('ROLLBACK');throw error}finally{db.release()}}
    await pool.query(await readFile(new URL('./neon-schema.sql',import.meta.url),'utf8'))
    await pool.query(await readFile(new URL('./email-login-schema.sql',import.meta.url),'utf8'))
    await pool.query("INSERT INTO buffet_users(id,username,name,role,password_hash) VALUES($1,$2,'Sample','admin',$3)",[userId,username,encoded])
    const initial=await call(session,'POST',{username,password})
    assert.equal(initial.code,200);assert.equal(initial.body.authenticated,false);assert.equal(initial.body.mfaStage,'invite')
    const preauth=cookie(initial,'__Host-akela_preauth');assert.ok(preauth)
    assert.equal(cookie(initial,'__Host-akela_session'),undefined)
    assert.equal((await call(workspace,'GET',{},preauth)).code,401)
    for (const route of ['contracts','quotes','addenda']) {
      const {default:documents}=await import(`../api/${route}.js`)
      for (const method of ['POST','DELETE']) assert.equal((await call(documents,method,{},preauth)).code,401)
    }
    assert.equal((await call(mfa,'GET',{},preauth)).body.secret,undefined)
    assert.equal((await call(mfa,'POST',{action:'activate',invitation:'x'.repeat(32)},preauth)).code,401)
    const invite=randomBytes(24).toString('base64url')
    await pool.query("INSERT INTO buffet_mfa_invitations(user_id,token_hash,password_proof,mfa_version,expires_at) VALUES($1,$2,$3,0,now()+interval '30 minutes')",[userId,invitationHash(userId,invite),passwordProof(userId,encoded)])
    assert.equal((await call(mfa,'POST',{action:'activate',invitation:invite},preauth)).body.stage,'setup')
    const setup=await call(mfa,'GET',{},preauth);assert.match(setup.body.qrImage,/^data:image\/png/)
    const otp=new OTPAuth.TOTP({secret:setup.body.secret,digits:6,period:30})
    const enrolled=await call(mfa,'POST',{action:'enroll',code:otp.generate({timestamp:Date.now()-30000})},preauth)
    assert.equal(enrolled.code,200);assert.equal(enrolled.body.recoveryCodes.length,8)
    const oldSession=cookie(enrolled,'__Host-akela_session');assert.ok(oldSession)
    const directAccess=await call(workspace,'GET',{},oldSession)
    assert.equal(directAccess.code,200)
    assert.equal(directAccess.body.initialized,false)
    assert.equal((await call(users,'GET',{},oldSession)).code,200)
    assert.equal((await call(activity,'POST',{section:'clients'},oldSession)).code,200)
    const geo=response();await activity({method:'POST',url:'/test',body:{section:'events'},headers:{cookie:oldSession,host:'localhost',origin:'https://localhost','x-vercel-forwarded-for':'192.0.2.10','x-vercel-ip-country':'BR','x-vercel-ip-city':'S%C3%A3o%20Paulo','user-agent':'Test Browser'}},geo)
    assert.equal(geo.code,200)
    const logs=await call(activity,'GET',{},oldSession)
    assert.equal(logs.code,200);assert.ok(logs.body.events.some(e=>e.event==='page_view'&&e.section==='clients'))
    assert.ok(logs.body.events.some(e=>e.section==='events'&&e.city==='São Paulo'&&e.country==='BR'&&e.user_agent==='Test Browser'))
    assert.ok(logs.body.events.every(e=>!Object.hasOwn(e,'details')))
    const invalidPage=response();await session({method:'GET',query:{flow:'activity',before:'invalid'},url:'/test',headers:{cookie:oldSession,host:'localhost',origin:'https://localhost'}},invalidPage)
    assert.equal(invalidPage.code,400)
    await pool.query("INSERT INTO buffet_security_events(event,user_id,ip) SELECT 'test',$1,'192.0.2.10' FROM generate_series(1,110)",[userId])
    const firstPage=await call(activity,'GET',{},oldSession)
    assert.equal(firstPage.body.events.length,100)
    const secondPage=response();await session({method:'GET',query:{flow:'activity',before:firstPage.body.events[99].id},url:'/test',headers:{cookie:oldSession,host:'localhost',origin:'https://localhost'}},secondPage)
    assert.equal(secondPage.code,200);assert.ok(secondPage.body.events.length>0)
    assert.ok(BigInt(secondPage.body.events[0].id)<BigInt(firstPage.body.events[99].id))
    assert.equal((await call(activity,'GET',{},preauth)).code,401)
    const opId=randomUUID(),opHash=await passwordHash('Operator!Temporary2026')
    await pool.query("INSERT INTO buffet_users(id,username,name,role,password_hash,mfa_secret,mfa_version,mfa_enabled_at) VALUES($1,'operator','Operator','operador',$2,$3,1,now())",[opId,opHash,encryptSecret(opId,newSecret())])
    const connection=await pool.connect()
    let operatorCookie
    try{await connection.query('BEGIN');const token=await createSession(connection,opId,opHash,1);await connection.query('COMMIT');const responseOp=response();setSessionCookie(responseOp,token);operatorCookie=cookie(responseOp,'__Host-akela_session')}
    finally{connection.release()}
    assert.equal((await call(activity,'GET',{},operatorCookie)).code,403)
    assert.equal((await call(activity,'POST',{section:'events'},operatorCookie)).code,200)
    assert.equal((await call(users,'GET',{},operatorCookie)).code,403)
    assert.equal((await call(master,'POST',{password:'unused'},oldSession)).code,404)
    const originalWorkspace={events:[{name:'Segredo de teste'}],clients:[],menus:[],services:[],settings:{},receipts:[]}
    assert.equal((await call(workspace,'POST',{data:originalWorkspace,revision:0},oldSession)).code,201)
    const savedWorkspace=await pool.query("SELECT data,revision FROM buffet_workspace WHERE id='main'")
    assert.ok(savedWorkspace.rows[0].data.encrypted)
    assert.ok(!JSON.stringify(savedWorkspace.rows[0].data).includes('Segredo de teste'))
    assert.deepEqual((await call(workspace,'GET',{},oldSession)).body.data,originalWorkspace)
    const originalKey=process.env.WORKSPACE_ENCRYPTION_KEY
    process.env.WORKSPACE_ENCRYPTION_KEY=randomBytes(32).toString('hex')
    try {
      assert.equal((await call(workspace,'PUT',{data:originalWorkspace,revision:1},oldSession)).code,500)
      assert.deepEqual((await pool.query("SELECT data,revision FROM buffet_workspace WHERE id='main'")).rows[0],savedWorkspace.rows[0])
    } finally {process.env.WORKSPACE_ENCRYPTION_KEY=originalKey}
    await pool.query("UPDATE buffet_workspace SET data=$1::jsonb,revision=revision+1 WHERE id='main'",[JSON.stringify(originalWorkspace)])
    const {encryptExistingWorkspace}=await import('./_encrypt-workspace.js')
    const migrationClient=await pool.connect();let backup
    try {
      await migrationClient.query('BEGIN')
      const migrated=await encryptExistingWorkspace(migrationClient,async value=>{backup=value})
      assert.equal(migrated.alreadyEncrypted,false);assert.ok(backup.data.encrypted)
      assert.equal(Number(backup.revision),migrated.revision)
      const {decryptWorkspace}=await import('../api/_workspace-crypto.js')
      assert.deepEqual(decryptWorkspace(backup.data),originalWorkspace)
      await migrationClient.query('COMMIT')
    } finally {migrationClient.release()}
    assert.deepEqual((await call(workspace,'GET',{},oldSession)).body.data,originalWorkspace)
    assert.ok((await pool.query("SELECT data FROM buffet_workspace WHERE id='main'")).rows[0].data.encrypted)
    const accounts=await call(users,'GET',{},oldSession)
    assert.equal(accounts.code,200);assert.equal(accounts.body.users[0].password_hash,undefined)
    assert.equal(accounts.body.users[0].mfa_secret,undefined)
    assert.equal((await call(workspace,'GET',{},'__Host-akela_session='+randomBytes(32).toString('base64url'))).code,401)
    const first=await call(session,'POST',{username,password})
    const second=await call(session,'POST',{username,password})
    const a=cookie(first,'__Host-akela_preauth'),b=cookie(second,'__Host-akela_preauth')
    const current=otp.generate()
    const results=await Promise.all([call(mfa,'POST',{action:'verify',code:current},a),call(mfa,'POST',{action:'verify',code:current},b)])
    assert.deepEqual(results.map(r=>r.code).sort(),[200,401])
    const freshSession=cookie(results.find(r=>r.code===200),'__Host-akela_session')
    assert.deepEqual((await call(workspace,'GET',{},freshSession)).body.data,originalWorkspace)
    assert.equal((await call(session,'GET',{},freshSession)).body.user.master_unlocked_until,undefined)
    const finishedChallenge=await call(mfa,'POST',{action:'verify',code:current},a)
    assert.equal(finishedChallenge.code,401)
    assert.equal(finishedChallenge.body.restartLogin,true)
    const targetId=randomUUID(),targetPass='Target!Temporary2026',targetHash=await passwordHash(targetPass)
    await pool.query("INSERT INTO buffet_users(id,username,name,role,password_hash) VALUES($1,'target','Target','operador',$2)",[targetId,targetHash])
    const issued=await call(mfa,'POST',{action:'invite',targetId,password,code:otp.generate({timestamp:Date.now()+30000})},freshSession)
    assert.equal(issued.code,200)
    const targetLogin=await call(session,'POST',{username:'target',password:targetPass})
    const targetCookie=cookie(targetLogin,'__Host-akela_preauth')
    assert.equal((await call(mfa,'POST',{action:'activate',invitation:issued.body.invitation},targetCookie)).code,200)
    const targetSetup=await call(mfa,'GET',{},targetCookie)
    assert.ok(targetSetup.body.secret)
    const replacement=randomBytes(24).toString('base64url')
    await pool.query('UPDATE buffet_mfa_invitations SET token_hash=$2 WHERE user_id=$1',[targetId,invitationHash(targetId,replacement)])
    const targetOtp=new OTPAuth.TOTP({secret:targetSetup.body.secret,digits:6,period:30})
    assert.equal((await call(mfa,'POST',{action:'enroll',code:targetOtp.generate()},targetCookie)).code,401)
    assert.equal((await pool.query('SELECT mfa_enabled_at FROM buffet_users WHERE id=$1',[targetId])).rows[0].mfa_enabled_at,null)
    await pool.query('UPDATE buffet_users SET password_hash=$2 WHERE id=$1',[targetId,await passwordHash(targetPass+'changed')])
    assert.equal((await call(mfa,'GET',{},targetCookie)).code,401)
    const recoveryCode=enrolled.body.recoveryCodes[0]
    const recoverLogin1=await call(session,'POST',{username,password})
    const recoverLogin2=await call(session,'POST',{username,password})
    const c=cookie(recoverLogin1,'__Host-akela_preauth'),d=cookie(recoverLogin2,'__Host-akela_preauth')
    assert.equal((await call(mfa,'POST',{action:'recover',code:recoveryCode},c)).code,200)
    assert.equal((await call(mfa,'POST',{action:'recover',code:recoveryCode},d)).code,200)
    const setupC=await call(mfa,'GET',{},c),setupD=await call(mfa,'GET',{},d)
    const codeC=new OTPAuth.TOTP({secret:setupC.body.secret,digits:6,period:30}).generate()
    const codeD=new OTPAuth.TOTP({secret:setupD.body.secret,digits:6,period:30}).generate()
    const recoveryResults=await Promise.all([call(mfa,'POST',{action:'enroll',code:codeC},c),call(mfa,'POST',{action:'enroll',code:codeD},d)])
    assert.deepEqual(recoveryResults.map(r=>r.code).sort(),[200,401])
    assert.equal((await call(workspace,'GET',{},oldSession)).code,401)
    const mailUser=randomUUID(), mailAddress='sample@example.invalid'
    await pool.query("INSERT INTO buffet_users(id,username,name,email,role,password_hash) VALUES($1,'sample-mail','Mail',$2,'operador',$3)",[mailUser,mailAddress,encoded])
    process.env.ADMIN_EMAIL_SMTP_USER='test-smtp-user'
    process.env.ADMIN_EMAIL_SMTP_KEY='test-smtp-key'
    process.env.ADMIN_EMAIL_FROM='acesso@example.invalid'
    const nativeTransport=nodemailer.createTransport, messages=[]
    let providerRejects=false
    nodemailer.createTransport=(options)=>{
      assert.equal(options.host,'smtp-relay.brevo.com')
      assert.equal(options.port,465)
      assert.equal(options.secure,true)
      assert.deepEqual(options.auth,{user:'test-smtp-user',pass:'test-smtp-key'})
      return {sendMail:async message=>{
        messages.push(message)
        if (providerRejects) throw Object.assign(new Error('SMTP request refused'),{responseCode:535})
        return {accepted:[mailAddress]}
      }}
    }
    try {
      providerRejects=true
      const failedDelivery=await call(session,'POST',{username:mailAddress,password})
      assert.equal(failedDelivery.code,503)
      assert.equal(cookie(failedDelivery,'__Host-akela_preauth'),undefined)
      assert.equal((await pool.query('SELECT 1 FROM buffet_mfa_challenges WHERE user_id=$1',[mailUser])).rowCount,0)
      providerRejects=false
      const expired=await call(session,'POST',{username:mailAddress,password})
      await pool.query("UPDATE buffet_mfa_challenges SET expires_at=now()-interval '1 second' WHERE user_id=$1",[mailUser])
      assert.equal((await call(mfa,'POST',{action:'verify_email',code:'123456'},cookie(expired,'__Host-akela_preauth'))).body.restartLogin,true)
      messages.length=0
      const emailLogin=await call(session,'POST',{username:mailAddress,password})
      assert.equal(emailLogin.body.mfaStage,'email')
      const mailChallenge=cookie(emailLogin,'__Host-akela_preauth')
      assert.ok(mailChallenge)
      assert.equal(cookie(emailLogin,'__Host-akela_session'),undefined)
      assert.equal((await call(workspace,'GET',{},mailChallenge)).code,401)
      assert.deepEqual(messages[0].from,{name:'Buffet Akela',address:'acesso@example.invalid'})
      assert.deepEqual(messages[0].to,[{address:mailAddress}])
      const info=emailLogin.body.emailChallenge
      assert.equal(info.destination,'sa***@example.invalid')
      assert.match(info.reference,/^[A-Z]{4}$/)
      assert.ok(messages[0].subject.includes(info.reference))
      assert.ok(messages[0].text.includes(info.reference))
      assert.ok(info.secondsLeft>0 && info.secondsLeft<=300)
      assert.equal((await call(session,'GET',{},mailChallenge)).body.emailChallenge.reference,info.reference)
      const resend=()=>call(mfa,'POST',{action:'resend_email'},mailChallenge)
      assert.equal((await resend()).code,429)
      assert.equal(messages.length,1)
      const advance=()=>pool.query("UPDATE buffet_mfa_challenges SET expires_at=now()+interval '3 minutes' WHERE user_id=$1 AND expires_at>now()",[mailUser])
      await advance()
      providerRejects=true
      assert.equal((await resend()).code,503)
      providerRejects=false
      assert.equal((await call(session,'GET',{},mailChallenge)).body.emailChallenge.reference,info.reference)
      const retries=await Promise.all([resend(),resend()])
      assert.deepEqual(retries.map(r=>r.code).sort(),[200,429])
      const newInfo=retries.find(r=>r.code===200).body.emailChallenge
      assert.notEqual(newInfo.reference,info.reference)
      assert.equal(messages.length,3)
      assert.ok(messages.at(-1).subject.includes(newInfo.reference))
      const oldCode=messages[0].text.match(/\b[0-9]{6}\b/)[0]
      const mailCode=messages.at(-1).text.match(/\b[0-9]{6}\b/)[0]
      assert.notEqual(mailCode,oldCode)
      assert.equal((await call(mfa,'POST',{action:'verify_email',code:oldCode},mailChallenge)).code,401)
      await advance()
      const attempts=async()=>(await pool.query('SELECT attempts FROM buffet_mfa_challenges WHERE user_id=$1 AND expires_at>now()',[mailUser])).rows[0].attempts
      assert.equal(await attempts(),1)
      assert.equal((await call(mfa,'POST',{action:'resend_email'},'')).code,401)
      assert.equal((await call(mfa,'POST',{action:'verify_email',reference:info.reference,code:mailCode},mailChallenge)).code,409)
      assert.equal(await attempts(),1)
      assert.equal((await call(mfa,'POST',{action:'resend_email',reference:info.reference},mailChallenge)).code,409)
      assert.equal(messages.length,3)
      assert.ok(!JSON.stringify(emailLogin.body).includes(mailCode))
      assert.ok(!JSON.stringify((await pool.query('SELECT * FROM buffet_mfa_challenges WHERE user_id=$1',[mailUser])).rows).includes(mailCode))
      assert.equal((await call(mfa,'POST',{action:'verify_email',code:mailCode==='000000'?'999999':'000000'},mailChallenge)).code,401)
      const mailAccepted=await Promise.all([call(mfa,'POST',{action:'verify_email',code:mailCode},mailChallenge),call(mfa,'POST',{action:'verify_email',code:mailCode},mailChallenge)])
      assert.deepEqual(mailAccepted.map(r=>r.code).sort(),[200,401])
      const mailSession=cookie(mailAccepted.find(r=>r.code===200),'__Host-akela_session')
      assert.equal((await call(workspace,'GET',{},mailSession)).code,200)
      assert.equal((await call(mfa,'POST',{action:'start_profile',password},mailChallenge)).code,401)
      assert.equal((await call(mfa,'POST',{action:'start_profile',password:'wrong'},mailSession)).code,401)
      const startProfile=await call(mfa,'POST',{action:'start_profile',password},mailSession)
      const profileChallenge=cookie(startProfile,'__Host-akela_preauth')
      assert.match(startProfile.body.qrImage,/^data:image\/png/)
      assert.equal((await call(mfa,'GET',{},profileChallenge)).code,401)
      const mailOtp=new OTPAuth.TOTP({secret:startProfile.body.secret})
      const profileResult=await call(mfa,'POST',{action:'enroll',code:mailOtp.generate()},profileChallenge+'; '+mailSession)
      assert.equal(profileResult.code,200)
      assert.equal(profileResult.body.recoveryCodes.length,8)
      assert.equal((await call(workspace,'GET',{},mailSession)).code,401)
      const afterEnrollment=await call(session,'POST',{username:mailAddress,password})
      assert.equal(afterEnrollment.body.mfaStage,'verify')
      assert.equal(messages.length,3)
      assert.equal((await call(mfa,'POST',{action:'verify_email',code:mailCode},cookie(afterEnrollment,'__Host-akela_preauth'))).code,400)
    } finally {
      nodemailer.createTransport=nativeTransport
      delete process.env.ADMIN_EMAIL_SMTP_USER
      delete process.env.ADMIN_EMAIL_SMTP_KEY
      delete process.env.ADMIN_EMAIL_FROM
    }
    const audit=await pool.query('SELECT details FROM buffet_security_events')
    assert.ok(!JSON.stringify(audit.rows).includes(invite));assert.ok(!JSON.stringify(audit.rows).includes(password))
  } finally {
    pool.query=query;pool.connect=connect
    await query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await pool.end()
  }
})
