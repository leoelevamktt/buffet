import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'

export type EmailChallenge = { destination: string; reference: string; secondsLeft: number; resendIn: number; resendWindow: number }
type Props = { initialEmail?: EmailChallenge; initialStage: string; onComplete: () => void; onRestart: (message: string) => void; onCancel: () => void }
export function MfaAccess({ initialEmail, initialStage, onComplete, onRestart, onCancel }: Props) {
  const [stage,setStage]=useState(initialStage)
  const [mail,setMail]=useState(initialEmail)
  const [sentAt,setSentAt]=useState(Date.now)
  const [elapsed,setElapsed]=useState(0)
  const [resending,setResending]=useState(false)
  const [notice,setNotice]=useState('')
  const input=useRef<HTMLInputElement>(null)
  const seconds=mail ? Math.max(0,mail.secondsLeft-elapsed) : 0
  const wait=mail ? Math.max(0,mail.resendIn-elapsed) : 0
  const expired=stage==='email' && !!mail && seconds===0
  useEffect(()=>{
    if(stage!=='email' || !mail || expired)return
    const tick=()=>setElapsed(Math.max(0,Math.floor((Date.now()-sentAt)/1000)))
    const timer=window.setInterval(tick,1000)
    document.addEventListener('visibilitychange',tick)
    return ()=>{window.clearInterval(timer);document.removeEventListener('visibilitychange',tick)}
  },[mail,sentAt,stage,expired])
  const updateMail=(next:EmailChallenge)=>{
    setMail(next);setSentAt(Date.now());setElapsed(0);setCode('')
  }
  const [code,setCode]=useState('')
  const [invitation,setInvitation]=useState('')
  const [recovery,setRecovery]=useState(false)
  const [display,setDisplay]=useState<{secret?:string;qrImage?:string}>({})
  const [codes,setCodes]=useState<string[]>([])
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{
    const match=window.location.hash.match(/^#ativar-2fa=([A-Za-z0-9_-]{32})$/)
    if(match){setInvitation(match[1]);window.history.replaceState(null,'',window.location.pathname+window.location.search)}
  },[])
  useEffect(()=>{
    if(stage!=='setup')return
    void fetch('/api/session?flow=mfa',{cache:'no-store'}).then(async r=>{
      const body=await r.json()
      if(body.restartLogin){onRestart(body.error);return}
      if(!r.ok)throw new Error(body.error)
      setDisplay(body)
    }).catch(e=>setError(e.message||'Não foi possível iniciar a configuração.'))
  },[stage])
  const resend=async()=>{
    if(busy || wait || expired || !mail)return
    setBusy(true);setResending(true);setError('');setNotice('')
    try {
      const r=await fetch('/api/session?flow=mfa',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'resend_email',reference:mail.reference})})
      const result=await r.json()
      if(result.restartLogin){onRestart(result.error);return}
      if(result.emailChallenge)updateMail(result.emailChallenge)
      if(!r.ok){setError(result.error || 'Não conseguimos reenviar. Tente novamente.');return}
      setNotice('Novo e-mail enviado. Confira as letras acima.')
      input.current?.focus()
    }catch{setError('Não conseguimos confirmar o envio. Atualize a página para conferir a referência.')}
    finally{setResending(false);setBusy(false)}
  }
  const submit=async(e:FormEvent)=>{
    e.preventDefault();if(busy || expired)return
    setBusy(true);setError('');setNotice('')
    try{
      const action=stage==='invite'?'activate':stage==='setup'?'enroll':stage==='email'?'verify_email':recovery?'recover':'verify'
      const r=await fetch('/api/session?flow=mfa',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,code,invitation,reference:mail?.reference})})
      const body=await r.json()
      if(body.restartLogin){onRestart(body.error);return}
      if(!r.ok){
        if(body.emailChallenge)updateMail(body.emailChallenge)
        if(action==='verify' && r.status===401){
          setCode('')
          throw new Error('O código não foi aceito. Aguarde um novo código no autenticador e tente novamente.')
        }
        if(action==='verify_email' && r.status===401){
          setCode('')
          input.current?.focus()
          throw new Error('Código não aceito. Confira os seis números do e-mail' + (mail ? ' com a referência ' + mail.reference : ' mais recente') + ' e tente de novo.')
        }
        throw new Error(body.error||'Não foi possível validar o código.')
      }
      setCode('');setInvitation('')
      if(body.recoveryCodes){setCodes(body.recoveryCodes);setStage('codes')}
      else if(body.authenticated)onComplete()
      else {setRecovery(false);setStage(body.stage)}
    }catch(err){setError(err instanceof TypeError || err instanceof SyntaxError ? 'Verifique sua conexão e tente novamente.' : err instanceof Error?err.message:'Falha de conexão.')}
    finally{setBusy(false)}
  }
  if(stage==='codes')return <><h1>Guarde seus códigos de recuperação</h1><p>Cada código pode ser usado uma vez se você perder o autenticador. Guarde-os em local seguro. Eles aparecem apenas agora.</p>
    <pre>{codes.join('\n')}</pre><button type="button" className="btn btn-quiet" onClick={()=>void navigator.clipboard.writeText(codes.join('\n'))}>Copiar códigos</button>
    <button type="button" className="btn btn-primary" onClick={()=>{setCodes([]);onComplete()}}>Já guardei os códigos</button></>
  return <><h1>{stage==='invite'?'Ativar autenticação em duas etapas':stage==='setup'?'Configure seu autenticador':stage==='email'?'Confira seu e-mail':recovery?'Recuperar acesso':'Confirme seu acesso'}</h1>
    {stage==='invite'&&<p>Use o convite individual enviado pelo administrador para configurar o acesso.</p>}
    {stage==='setup'&&<><p>No aplicativo autenticador, adicione a conta pelo QR code ou pela chave abaixo. Depois, volte aqui e digite o código gerado.</p>
      {display.qrImage&&<img className="workspace-access-qr" src={display.qrImage} width={240} height={240} alt="QR code para adicionar a conta no autenticador"/>}
      {display.secret&&<p>Chave de configuração <strong>{display.secret}</strong></p>}</>}
    {stage==='email' && (expired
      ? <p role="alert">Seu código expirou. Volte ao login e informe a senha para receber outro.</p>
      : <div className="access-mail">
          <p>Enviamos um código para <strong>{mail?.destination || 'seu e-mail cadastrado'}</strong>.</p>
          {mail && <div className="access-reference">
            <span>Procure estas letras no assunto</span><strong>{mail.reference}</strong>
          </div>}
          <p>Digite os seis números da mensagem aqui. Se não encontrar, confira o spam.</p>
          {notice && <p role="status">{notice}</p>}
        </div>)}
    {stage==='verify'&&<p>{recovery?'Use um dos códigos que você guardou na ativação. Depois, configure um novo autenticador.':'Abra o aplicativo autenticador, procure a conta Buffet Akela e digite o código de seis dígitos.'}</p>}
    <form className="workspace-access-form" onSubmit={e=>void submit(e)}>
      {!expired && (stage==='invite'?<><label htmlFor="mfa-invitation">Convite individual</label><input className="input" id="mfa-invitation" autoFocus required autoComplete="off" autoCapitalize="none" spellCheck={false} value={invitation} onChange={e=>setInvitation(e.target.value.trim())}/></>:
        <><label htmlFor="mfa-code">{recovery?'Código de recuperação':'Código de seis dígitos'}</label><input ref={input} disabled={expired} className="input" key={recovery?'recovery':'otp'} id="mfa-code" required autoFocus={stage==='verify'||stage==='email'}
          autoComplete={recovery?'off':'one-time-code'} autoCapitalize="none" spellCheck={false}
          inputMode={recovery?'text':'numeric'} maxLength={recovery?64:undefined} pattern={recovery?undefined:'[0-9]{6}'}
          value={code} onChange={e=>setCode(recovery?e.target.value:e.target.value.replace(/[\s-]/g,''))}/></>)}
      {stage==='email' && mail && !expired && <span className="access-clock" role="timer">O código vale por mais {Math.floor(seconds/60)}min {String(seconds%60).padStart(2,'0')}s</span>}
      {error && !expired && <p className="workspace-access-error" role="alert">{error}</p>}
      <button className="btn btn-primary" hidden={expired} disabled={expired || busy || (stage==='setup'&&!display.secret)}>{busy && !resending?'Verificando…':(stage==='email'||stage==='verify'&&!recovery)?'Entrar no painel':'Continuar'}</button>
      {stage==='verify'&&<button type="button" className="btn btn-quiet" disabled={busy} onClick={()=>{setRecovery(!recovery);setCode('');setError('')}}>{recovery?'Usar autenticador':'Usar código de recuperação'}</button>}
      {stage==='email' && mail && !expired && mail.resendWindow>elapsed &&
        <button type="button" className="btn btn-quiet" onClick={resend} disabled={busy || wait>0}>
          {resending?'Reenviando…':wait?'Reenviar código em '+wait+'s':'Reenviar código'}
        </button>}
      <button type="button" className={expired?'btn btn-primary':'btn btn-quiet access-back'} disabled={busy} onClick={onCancel}>Voltar para o login</button>
    </form></>
}
