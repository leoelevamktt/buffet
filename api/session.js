import { database } from './_db.js'
import { clearSession, getSession, safeOrigin, sessionConfigured } from './_session.js'
import { beginMfa, pendingMfa, challengeHash, clearChallengeCookie } from './_mfa.js'
import { mfaConfigured } from './_mfa-crypto.js'
import { workspaceKeyConfigured, workspaceKeyFingerprint } from './_workspace-crypto.js'
import { passwordVerify } from './_password.js'
import { emailLoginConfigured } from './_login-email.js'
import { createHmac } from 'node:crypto'
import { getTrustedIp } from './_audit.js'
import { reserveAttempt, securityEvent } from './_security.js'
import mfaHandler from './_mfa-handler.js'
import activityHandler from './_activity.js'

const anonymousMessage = 'Usuário ou senha incorretos.'
export default async function handler(req,res) {
  if (req.query?.flow === 'mfa') return mfaHandler(req,res)
  if (req.query?.flow === 'activity') return activityHandler(req,res)
  res.setHeader('Cache-Control','no-store')
  if (req.query?.flow !== undefined) return res.status(404).json({error:'Recarregue a página para continuar.'})
  if (!sessionConfigured() || !mfaConfigured()) return res.status(503).json({error:'Acesso administrativo não configurado.'})
  if (!safeOrigin(req)) return res.status(403).json({error:'Origem não autorizada.'})
  try {
    if (req.method==='GET') {
      const user=await getSession(req)
      const pending = user ? null : await pendingMfa(req)
      return res.status(200).json({authenticated:Boolean(user),user,mfaStage:pending?.mfaStage || null,emailChallenge:pending?.emailChallenge,emailLoginConfigured:emailLoginConfigured(),dataProtectionConfigured:workspaceKeyConfigured(),dataProtectionFingerprint:workspaceKeyFingerprint()})
    }
    if (req.method==='DELETE') {
      const user=await getSession(req)
      await clearSession(req,res)
      const challenge = challengeHash(req)
      if (challenge) await database().query('DELETE FROM buffet_mfa_challenges WHERE token_hash=$1',[challenge])
      clearChallengeCookie(res)
      if (user) await securityEvent(database(),req,'logout',user.id)
      return res.status(200).json({authenticated:false})
    }
    if (req.method!=='POST') return res.status(405).json({error:'Método não permitido.'})
    const id=String(req.body?.username||'').trim().toLowerCase()
    const pass=typeof req.body?.password==='string'?req.body.password:''
    if (!id || id.length>254 || !pass || pass.length>256)
      return res.status(400).json({error:'Informe seu usuário e senha.'})
    const sql=database()
    const ipKey='ip:'+getTrustedIp(req).ip
    if (await reserveAttempt(sql,ipKey,30)) {
      await securityEvent(sql,req,'login_throttled',null,{scope:'ip'})
      res.setHeader('Retry-After','900')
      return res.status(429).json({error:'Muitas tentativas. Aguarde 15 minutos.'})
    }
    const found=await sql.query(`SELECT id,email,password_hash,mfa_version,(mfa_secret IS NOT NULL AND mfa_enabled_at IS NOT NULL) AS "appEnabled" FROM buffet_users
      WHERE (username=$1 OR email=$1) AND active=TRUE LIMIT 1`,[id])
    const user=found.rows[0]
    const accountKey='account:'+(user?.id||createHmac('sha256',process.env.ADMIN_SESSION_SECRET).update(id).digest('hex'))
    if (await reserveAttempt(sql,accountKey,8)) {
      await securityEvent(sql,req,'login_throttled',user?.id,{scope:'account'})
      res.setHeader('Retry-After','900')
      return res.status(429).json({error:'Muitas tentativas. Aguarde 15 minutos.'})
    }
    const accepted=await passwordVerify(pass,user?.password_hash||'')
    if (!user || !accepted) {
      await securityEvent(sql,req,'login_failure',user?.id)
      return res.status(401).json({error:anonymousMessage})
    }
    const stage=await beginMfa(res,user)
    if (stage==='delivery_failed') {
      await securityEvent(sql,req,'login_email_delivery_failed',user.id)
      return res.status(503).json({error:'Não foi possível enviar o código. Tente novamente em instantes.'})
    }
    if (!stage) return res.status(401).json({error:anonymousMessage})
    await securityEvent(sql,req,'login_password_verified',user.id)
    return res.status(200).json({authenticated:false,...stage})
  } catch(error) {
    console.error('session_error',error.message)
    return res.status(500).json({error:'Falha temporária de autenticação.'})
  }
}
