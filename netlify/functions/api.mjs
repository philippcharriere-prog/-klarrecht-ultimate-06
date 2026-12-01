import { neon } from '@neondatabase/serverless';
import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
const json=(status,data)=>({statusCode:status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'},body:JSON.stringify(data)});
const secret=()=>new TextEncoder().encode(process.env.JWT_SECRET||'');
const sql=()=>neon(process.env.DATABASE_URL);
const validId=x=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(x||''));
const limit=(x,n=300)=>String(x??'').trim().slice(0,n);
const schema=async db=>{
 await db`CREATE TABLE IF NOT EXISTS kr_users(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('Leitung','Bürokraft','Anwalt','Mandant','Richter','Polizei')), active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ DEFAULT now())`;
 await db`ALTER TABLE kr_users DROP CONSTRAINT IF EXISTS kr_users_role_check`;
 await db`ALTER TABLE kr_users ADD CONSTRAINT kr_users_role_check CHECK(role IN ('Leitung','Bürokraft','Anwalt','Mandant','Richter','Polizei'))`;
 await db`CREATE TABLE IF NOT EXISTS kr_requests(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), requester_id UUID NOT NULL REFERENCES kr_users(id), title TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Offen' CHECK(status IN ('Offen','Angenommen','Abgelehnt')), rejection_reason TEXT DEFAULT '', decided_by UUID REFERENCES kr_users(id), decided_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT now())`;
 await db`CREATE TABLE IF NOT EXISTS kr_tasks(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), title TEXT NOT NULL, description TEXT DEFAULT '', priority TEXT DEFAULT 'Normal', status TEXT DEFAULT 'Eingereicht', creator_id UUID NOT NULL REFERENCES kr_users(id), assignee_id UUID REFERENCES kr_users(id), due_date DATE, created_at TIMESTAMPTZ DEFAULT now())`;
 await db`CREATE TABLE IF NOT EXISTS kr_messages(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), sender_id UUID NOT NULL REFERENCES kr_users(id), recipient_id UUID REFERENCES kr_users(id), body TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now())`;
 await db`CREATE TABLE IF NOT EXISTS kr_records(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), kind TEXT NOT NULL CHECK(kind IN ('termine','dokumente','rechnungen','zahlungen','protokoll')), title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', amount NUMERIC(12,2) DEFAULT 0, due_date DATE, status TEXT NOT NULL DEFAULT 'Offen', creator_id UUID NOT NULL REFERENCES kr_users(id), created_at TIMESTAMPTZ DEFAULT now())`;
 await db`CREATE TABLE IF NOT EXISTS kr_cases(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, title TEXT NOT NULL, notes TEXT DEFAULT '', owner_id UUID NOT NULL REFERENCES kr_users(id), created_at TIMESTAMPTZ DEFAULT now())`;

 await db`CREATE TABLE IF NOT EXISTS kr_case_access(case_id UUID NOT NULL REFERENCES kr_cases(id) ON DELETE CASCADE, user_id UUID NOT NULL REFERENCES kr_users(id), PRIMARY KEY(case_id,user_id))`;
  await db`ALTER TABLE kr_users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`;
  await db`CREATE TABLE IF NOT EXISTS kr_audit(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), actor_id UUID REFERENCES kr_users(id), action TEXT NOT NULL, target_id TEXT, details TEXT DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  await db`CREATE TABLE IF NOT EXISTS kr_notifications(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES kr_users(id), title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', is_read BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  await db`CREATE TABLE IF NOT EXISTS kr_case_notes(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), case_id UUID NOT NULL REFERENCES kr_cases(id) ON DELETE CASCADE, author_id UUID NOT NULL REFERENCES kr_users(id), body TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  await db`CREATE TABLE IF NOT EXISTS kr_request_comments(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), request_id UUID NOT NULL REFERENCES kr_requests(id) ON DELETE CASCADE, author_id UUID NOT NULL REFERENCES kr_users(id), body TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
 await db`CREATE TABLE IF NOT EXISTS kr_case_files(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), case_id UUID NOT NULL REFERENCES kr_cases(id) ON DELETE CASCADE, filename TEXT NOT NULL, mime TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Sonstiges', description TEXT DEFAULT '', content BYTEA NOT NULL, size_bytes INTEGER NOT NULL, uploader_id UUID NOT NULL REFERENCES kr_users(id), created_at TIMESTAMPTZ DEFAULT now())`;};
export const handler=async event=>{
 try{
  if(!process.env.DATABASE_URL||!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)return json(503,{error:'DATABASE_URL oder JWT_SECRET (mindestens 32 Zeichen) fehlt.'});
  const db=sql(); const path=event.path.replace(/^.*\/api\/?/,'').replace(/^.*\/\.netlify\/functions\/api\/?/,'').replace(/^\//,'');
  const method=event.httpMethod; const body=event.body?JSON.parse(event.body):{};
  if(method==='OPTIONS')return json(200,{});
  if(path==='setup'&&method==='POST'){
   await schema(db); const existing=await db`SELECT id FROM kr_users LIMIT 1`;
   if(existing.length)return json(403,{error:'Ersteinrichtung bereits abgeschlossen.'});
   if(body.username!=='steviy'||String(body.password||'').length<12)return json(400,{error:'Benutzername steviy und Kennwort mit mindestens 12 Zeichen erforderlich.'});
   const hash=await bcrypt.hash(body.password,12);
   await db`INSERT INTO kr_users(username,password_hash,role) VALUES ('steviy',${hash},'Leitung')`;
   return json(201,{ok:true});
  }
  if(path==='login'&&method==='POST'){
   const rows=await db`SELECT * FROM kr_users WHERE username=${String(body.username||'')} AND active=true AND deleted_at IS NULL LIMIT 1`;
   if(!rows.length||!await bcrypt.compare(String(body.password||''),rows[0].password_hash))return json(401,{error:'Zugangsdaten falsch.'});
   const u=rows[0];const token=await new SignJWT({role:u.role,username:u.username}).setProtectedHeader({alg:'HS256'}).setSubject(u.id).setIssuedAt().setExpirationTime('8h').sign(secret());
   return json(200,{token,user:{id:u.id,username:u.username,role:u.role}});
  }
  const bearer=(event.headers.authorization||event.headers.Authorization||'').replace(/^Bearer /,'');
  let payload;try{({payload}=await jwtVerify(bearer,secret()))}catch{return json(401,{error:'Bitte erneut anmelden.'})}
  const us=await db`SELECT id,username,role FROM kr_users WHERE id=${payload.sub} AND active=true AND deleted_at IS NULL LIMIT 1`;if(!us.length)return json(401,{error:'Konto gesperrt.'});
  const me=us[0],owner=me.role==='Leitung';
  const external=['Mandant','Richter','Polizei'].includes(me.role);
   await schema(db);
   const audit=async(action,target='',details='')=>db`INSERT INTO kr_audit(actor_id,action,target_id,details) VALUES (${me.id},${action},${String(target)},${String(details)})`;
   const notify=async(uid,title,message='')=>db`INSERT INTO kr_notifications(user_id,title,body) VALUES (${uid},${title},${message})`;
  if(path==='requests'&&method==='GET'){
   await schema(db);
   const rows=external?await db`SELECT id,title,category,description,status,rejection_reason,created_at FROM kr_requests WHERE requester_id=${me.id} ORDER BY created_at DESC LIMIT 100`:await db`SELECT r.*,u.username requester,u.role requester_role,d.username decided_by_name FROM kr_requests r JOIN kr_users u ON u.id=r.requester_id LEFT JOIN kr_users d ON d.id=r.decided_by ORDER BY r.created_at DESC LIMIT 300`;
   return json(200,{requests:rows});
  }
  if(path==='requests'&&method==='POST'){
   if(!external)return json(403,{error:'Nur Mandanten, Richter und Polizei können hier Anfragen stellen.'});
   await schema(db);
   const title=String(body.title||'').trim(),category=String(body.category||'Allgemein').trim(),description=String(body.description||'').trim();
   if(title.length<3||title.length>160||category.length>80||description.length<10||description.length>5000)return json(400,{error:'Betreff (3–160 Zeichen) und Beschreibung (10–5000 Zeichen) erforderlich.'});
   await db`INSERT INTO kr_requests(requester_id,title,category,description) VALUES (${me.id},${title},${category},${description})`;
   return json(201,{ok:true});
  }
  if(path.startsWith('requests/')&&method==='PATCH'){
   if(!owner&&me.role!=='Bürokraft')return json(403,{error:'Nur Büro oder Leitung.'});
   await schema(db);
   const id=path.split('/')[1],status=String(body.status||''),reason=String(body.rejection_reason||'').trim();
   if(!/^[0-9a-f-]{36}$/i.test(id)||!['Angenommen','Abgelehnt'].includes(status)||status==='Abgelehnt'&&(!reason||reason.length>500))return json(400,{error:'Entscheidung oder Ablehnungsgrund ungültig.'});
   const result=await db`UPDATE kr_requests SET status=${status},rejection_reason=${status==='Abgelehnt'?reason:''},decided_by=${me.id},decided_at=now() WHERE id=${id} AND status='Offen' RETURNING id`;
   if(!result.length)return json(409,{error:'Antrag wurde bereits entschieden oder existiert nicht.'});
   return json(200,{ok:true});
  }
   if(path.startsWith('requests/')&&path.endsWith('/comments')){
    const id=path.split('/')[1];if(!validId(id))return json(400,{error:'ID ungültig.'});
    const req=await db`SELECT requester_id FROM kr_requests WHERE id=${id}`;
    if(!req.length)return json(404,{error:'Antrag fehlt.'});
    if(!owner&&me.role!=='Bürokraft'&&req[0].requester_id!==me.id)return json(403,{error:'Kein Zugriff.'});
    if(method==='GET')return json(200,{comments:await db`SELECT c.id,c.body,c.created_at,u.username author FROM kr_request_comments c JOIN kr_users u ON u.id=c.author_id WHERE c.request_id=${id} ORDER BY c.created_at ASC LIMIT 200`});
    if(method==='POST'){
     const msg=limit(body.body,2000);if(!msg)return json(400,{error:'Kommentar fehlt.'});
     await db`INSERT INTO kr_request_comments(request_id,author_id,body) VALUES (${id},${me.id},${msg})`;
     if(req[0].requester_id!==me.id)await notify(req[0].requester_id,'Neue Antwort auf deinen Antrag',msg.slice(0,150));
     return json(201,{ok:true});
    }
   }
   if(path==='notifications'&&method==='GET')return json(200,{notifications:await db`SELECT * FROM kr_notifications WHERE user_id=${me.id} ORDER BY created_at DESC LIMIT 100`});
   if(path.startsWith('notifications/')&&method==='PATCH'){
    const id=path.split('/')[1];if(!validId(id))return json(400,{error:'ID ungültig.'});
    const rows=await db`UPDATE kr_notifications SET is_read=true WHERE id=${id} AND user_id=${me.id} RETURNING id`;
    return json(rows.length?200:404,{ok:!!rows.length});
   }
  if(external)return json(403,{error:'Dieser Bereich ist nur für Kanzleimitarbeiter.'});
  if(path==='me')return json(200,{user:me});
  if(path==='users'&&method==='GET')return json(200,{users:owner?await db`SELECT id,username,role,active,created_at,deleted_at FROM kr_users ORDER BY username`:await db`SELECT id,username,role FROM kr_users WHERE active=true AND deleted_at IS NULL AND role IN ('Leitung','Bürokraft','Anwalt') ORDER BY username`});
  if(path==='users'&&method==='POST'){
   if(!owner)return json(403,{error:'Nur Leitung.'});
   const username=String(body.username||'').trim(),password=String(body.password||''),role=body.role;
   if(!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)||password.length<12||!['Anwalt','Bürokraft','Mandant','Richter','Polizei'].includes(role))return json(400,{error:'Benutzername, Rolle oder Kennwort ungültig (mind. 12 Zeichen).'});
   await schema(db);
   const hash=await bcrypt.hash(password,12);await db`INSERT INTO kr_users(username,password_hash,role) VALUES (${username},${hash},${role})`;
   return json(201,{ok:true});
  }
   // Account removal is reversible soft deletion. Referential integrity and historical files remain intact.
   if(path.startsWith('users/')&&['PATCH','DELETE'].includes(method)){
    if(!owner)return json(403,{error:'Nur Leitung.'});
    const id=path.split('/')[1];if(!validId(id))return json(400,{error:'Ungültige Benutzer-ID.'});
    const rows=await db`SELECT id,username,role,active,deleted_at FROM kr_users WHERE id=${id}`;
    if(!rows.length)return json(404,{error:'Benutzer nicht gefunden.'});
    if(id===me.id)return json(403,{error:'Eigenes Leitungskonto kann hier nicht geändert werden.'});
    if(rows[0].role==='Leitung')return json(403,{error:'Weitere Leitungskonten dürfen nicht geändert werden.'});
    if(method==='DELETE'){
     await db`UPDATE kr_users SET active=false,deleted_at=now() WHERE id=${id}`;
     await audit('user.soft_deleted',id);return json(200,{ok:true,mode:'soft-delete'});
    }
    const op=String(body.action||'');
    if(op==='block'||op==='unblock'){
     if(rows[0].deleted_at)return json(409,{error:'Gelöschtes Konto zuerst wiederherstellen.'});
     await db`UPDATE kr_users SET active=${op==='unblock'} WHERE id=${id}`;
    }else if(op==='restore'){
     await db`UPDATE kr_users SET active=true,deleted_at=NULL WHERE id=${id}`;
    }else if(op==='reset_password'){
     const password=String(body.password||'');if(password.length<12||password.length>200)return json(400,{error:'Passwort muss 12–200 Zeichen lang sein.'});
     const hash=await bcrypt.hash(password,12);await db`UPDATE kr_users SET password_hash=${hash} WHERE id=${id}`;
    }else if(op==='set_role'){
     if(!['Bürokraft','Anwalt','Mandant','Richter','Polizei'].includes(body.role))return json(400,{error:'Rolle ungültig.'});
     await db`UPDATE kr_users SET role=${body.role} WHERE id=${id}`;
    }else return json(400,{error:'Aktion ungültig.'});
    await audit('user.'+op,id,op==='set_role'?body.role:'');return json(200,{ok:true});
   }
   if(path==='dashboard'&&method==='GET'){
    if(!owner)return json(403,{error:'Nur Leitung.'});
    const [users,cases,tasks,requests,finances]=await Promise.all([
     db`SELECT role,active,count(*)::int AS count FROM kr_users WHERE deleted_at IS NULL GROUP BY role,active`,
     db`SELECT count(*)::int AS count FROM kr_cases`,
     db`SELECT status,count(*)::int AS count FROM kr_tasks GROUP BY status`,
     db`SELECT status,count(*)::int AS count FROM kr_requests GROUP BY status`,
     db`SELECT kind,coalesce(sum(amount),0)::numeric AS total,count(*)::int AS count FROM kr_records WHERE kind IN ('rechnungen','zahlungen') GROUP BY kind`
    ]);return json(200,{users,cases:cases[0].count,tasks,requests,finances});
   }
   if(path==='audit'&&method==='GET'){
    if(!owner)return json(403,{error:'Nur Leitung.'});
    return json(200,{events:await db`SELECT a.*,u.username actor FROM kr_audit a LEFT JOIN kr_users u ON u.id=a.actor_id ORDER BY a.created_at DESC LIMIT 200`});
   }
   if(path.startsWith('cases/')&&path.endsWith('/notes')){
    const id=path.split('/')[1];if(!validId(id))return json(400,{error:'Akte ungültig.'});
    const cases=await db`SELECT owner_id FROM kr_cases WHERE id=${id}`;
    if(!cases.length)return json(404,{error:'Akte fehlt.'});
    const access=owner||cases[0].owner_id===me.id||(await db`SELECT 1 FROM kr_case_access WHERE case_id=${id} AND user_id=${me.id}`).length>0;
    if(!access)return json(403,{error:'Kein Zugriff.'});
    if(method==='GET')return json(200,{notes:await db`SELECT n.id,n.body,n.created_at,u.username author FROM kr_case_notes n JOIN kr_users u ON u.id=n.author_id WHERE n.case_id=${id} ORDER BY n.created_at DESC LIMIT 200`});
    if(method==='POST'){
     const msg=limit(body.body,5000);if(!msg)return json(400,{error:'Notiz fehlt.'});
     await db`INSERT INTO kr_case_notes(case_id,author_id,body) VALUES (${id},${me.id},${msg})`;
     await audit('case.note_added',id);return json(201,{ok:true});
    }
   }
   if(path==='assistant/suggestions'&&method==='POST'){
    const category=limit(body.category,80),description=limit(body.description,5000);
    if(description.length<15)return json(400,{error:'Mindestens 15 Zeichen Fallbeschreibung erforderlich.'});
    // Rules-based drafting support; no claim of external AI or automatic legal validity.
    const suggestions=[
     {step:'Sachverhalt prüfen',detail:'Zeit, Ort, Beteiligte und widersprüchliche Angaben dokumentieren.'},
     {step:'Beweise sichern',detail:'Zeugen, Dokumente und Aufnahmen mit Herkunft und Datum erfassen.'},
     {step:'Rechtliche Prüfung',detail:'Tatbestandsmerkmale, Zuständigkeit, Fristen und Gegenargumente fachlich prüfen.'},
     {step:'Entwurf erstellen',detail:'Geeignete Schreiben nur nach Prüfung durch eine berechtigte Person erstellen.'}
    ];return json(200,{category,suggestions,notice:'Regelbasierte Unterstützung, keine KI-Rechtsprüfung und keine automatische Einreichung.'});
   }
  if(path==='tasks'&&method==='GET'){
   const rows=owner?await db`SELECT t.*,c.username creator,a.username assignee FROM kr_tasks t JOIN kr_users c ON c.id=t.creator_id LEFT JOIN kr_users a ON a.id=t.assignee_id ORDER BY t.created_at DESC LIMIT 300`:await db`SELECT t.*,c.username creator,a.username assignee FROM kr_tasks t JOIN kr_users c ON c.id=t.creator_id LEFT JOIN kr_users a ON a.id=t.assignee_id WHERE t.creator_id=${me.id} OR t.assignee_id=${me.id} ORDER BY t.created_at DESC LIMIT 300`;
   return json(200,{tasks:rows});
  }
  if(path==='tasks'&&method==='POST'){
   const title=String(body.title||'').trim(),description=String(body.description||'').slice(0,5000),priority=['Normal','Hoch','Dringend'].includes(body.priority)?body.priority:'Normal';
   if(!title||title.length>160)return json(400,{error:'Aufgabentitel fehlt oder ist zu lang.'});
   const assignee=body.assignee_id||null;
   if(assignee){const found=await db`SELECT id FROM kr_users WHERE id=${assignee} AND active=true`;if(!found.length)return json(400,{error:'Empfänger nicht gefunden.'})}
   await db`INSERT INTO kr_tasks(title,description,priority,creator_id,assignee_id,due_date) VALUES (${title},${description},${priority},${me.id},${assignee},${body.due_date||null})`;
   return json(201,{ok:true});
  }
  if(path.startsWith('tasks/')&&method==='PATCH'){
   const id=path.split('/')[1];const rows=await db`SELECT * FROM kr_tasks WHERE id=${id}`;if(!rows.length)return json(404,{error:'Aufgabe fehlt.'});
   const task=rows[0];if(!owner&&task.assignee_id!==me.id&&task.creator_id!==me.id)return json(403,{error:'Kein Zugriff.'});
   const status=body.status;if(!['Eingereicht','Angenommen','Abgelehnt','In Bearbeitung','Zur Freigabe','Erledigt'].includes(status))return json(400,{error:'Status ungültig.'});
   if(!owner&&['Angenommen','Abgelehnt'].includes(status))return json(403,{error:'Leitungsentscheidung erforderlich.'});
   if(body.assignee_id!==undefined&&!owner)return json(403,{error:'Nur Leitung darf neu zuweisen.'});
   if(body.assignee_id!==undefined){await db`UPDATE kr_tasks SET status=${status},assignee_id=${body.assignee_id||null} WHERE id=${id}`}else{await db`UPDATE kr_tasks SET status=${status} WHERE id=${id}`}
   return json(200,{ok:true});
  }
  if(path==='messages'&&method==='GET')return json(200,{messages:owner?await db`SELECT m.*,u.username sender,r.username recipient FROM kr_messages m JOIN kr_users u ON u.id=m.sender_id LEFT JOIN kr_users r ON r.id=m.recipient_id WHERE m.recipient_id IS NULL OR m.sender_id=${me.id} OR m.recipient_id=${me.id} ORDER BY m.created_at DESC LIMIT 100`:await db`SELECT m.*,u.username sender,r.username recipient FROM kr_messages m JOIN kr_users u ON u.id=m.sender_id LEFT JOIN kr_users r ON r.id=m.recipient_id WHERE m.recipient_id IS NULL OR m.sender_id=${me.id} OR m.recipient_id=${me.id} ORDER BY m.created_at DESC LIMIT 100`});
  if(path==='messages'&&method==='POST'){
   const msg=String(body.body||'').trim();if(!msg||msg.length>2000)return json(400,{error:'Nachricht ungültig.'});
   const recipient=body.recipient_id||null;if(recipient){const found=await db`SELECT id FROM kr_users WHERE id=${recipient} AND active=true`;if(!found.length)return json(400,{error:'Empfänger unbekannt.'})}
   await db`INSERT INTO kr_messages(sender_id,recipient_id,body) VALUES (${me.id},${recipient},${msg})`;return json(201,{ok:true});
  }
  if(path==='records'&&method==='GET'){
   await schema(db);
   const kind=String(event.queryStringParameters?.kind||'');
   if(!['termine','dokumente','rechnungen','zahlungen','protokoll'].includes(kind))return json(400,{error:'Bereich ungültig.'});
   if(['rechnungen','zahlungen'].includes(kind)&&!owner&&me.role!=='Bürokraft')return json(403,{error:'Keine Berechtigung für Finanzen.'});
   const rows=owner||me.role==='Bürokraft'?await db`SELECT r.*,u.username creator FROM kr_records r JOIN kr_users u ON u.id=r.creator_id WHERE r.kind=${kind} ORDER BY r.created_at DESC LIMIT 300`:await db`SELECT r.*,u.username creator FROM kr_records r JOIN kr_users u ON u.id=r.creator_id WHERE r.kind=${kind} AND r.creator_id=${me.id} ORDER BY r.created_at DESC LIMIT 300`;
   return json(200,{records:rows});
  }
  if(path==='records'&&method==='POST'){
   await schema(db);
   const kind=String(body.kind||''),title=String(body.title||'').trim(),details=String(body.details||'').slice(0,10000);
   if(!['termine','dokumente','rechnungen','zahlungen','protokoll'].includes(kind)||!title||title.length>180)return json(400,{error:'Bereich oder Titel ungültig.'});
   if(['rechnungen','zahlungen'].includes(kind)&&!owner&&me.role!=='Bürokraft')return json(403,{error:'Keine Berechtigung für Finanzen.'});
   const amount=Number(body.amount||0);if(!Number.isFinite(amount)||Math.abs(amount)>100000000)return json(400,{error:'Betrag ungültig.'});
   const due=body.due_date||null,status=String(body.status||'Offen').slice(0,50);
   await db`INSERT INTO kr_records(kind,title,details,amount,due_date,status,creator_id) VALUES (${kind},${title},${details},${amount},${due},${status},${me.id})`;
   return json(201,{ok:true});
  }
  if(path.startsWith('records/')&&method==='PATCH'){
   await schema(db);
   const id=path.split('/')[1];const rows=await db`SELECT * FROM kr_records WHERE id=${id}`;
   if(!rows.length)return json(404,{error:'Eintrag fehlt.'});
   const r=rows[0];if(!owner&&r.creator_id!==me.id&&!(me.role==='Bürokraft'&&['rechnungen','zahlungen','termine'].includes(r.kind)))return json(403,{error:'Keine Berechtigung.'});
   const status=String(body.status||'').slice(0,50);if(!status)return json(400,{error:'Status fehlt.'});
   await db`UPDATE kr_records SET status=${status} WHERE id=${id}`;return json(200,{ok:true});
  }
  if(path==='cases'&&method==='GET'){
   await schema(db);
   return json(200,{cases:owner?await db`SELECT * FROM kr_cases ORDER BY created_at DESC`:await db`SELECT DISTINCT c.* FROM kr_cases c LEFT JOIN kr_case_access a ON a.case_id=c.id WHERE c.owner_id=${me.id} OR a.user_id=${me.id} ORDER BY c.created_at DESC`});
  }
  if(path==='cases'&&method==='POST'){
   if(!body.name||!body.title)return json(400,{error:'Name und Titel fehlen.'});
   await db`INSERT INTO kr_cases(name,title,notes,owner_id) VALUES (${String(body.name).slice(0,150)},${String(body.title).slice(0,150)},${String(body.notes||'').slice(0,10000)},${me.id})`;return json(201,{ok:true});
  }

  if(path.startsWith('cases/') && (path.endsWith('/files')||path.endsWith('/access'))){
   await schema(db);
   const parts=path.split('/'),cid=parts[1],action=parts[2];
   if(!/^[0-9a-f-]{36}$/i.test(cid))return json(400,{error:'Ungültige Akte.'});
   const cases=await db`SELECT id,owner_id FROM kr_cases WHERE id=${cid}`;
   if(!cases.length)return json(404,{error:'Akte nicht gefunden.'});
   const canManage=owner||cases[0].owner_id===me.id;
   const allowed=canManage||(await db`SELECT user_id FROM kr_case_access WHERE case_id=${cid} AND user_id=${me.id}`).length>0;
   if(!allowed)return json(403,{error:'Keine Berechtigung für diese Akte.'});
   if(action==='access'){
    if(method==='GET')return json(200,{access:await db`SELECT u.id,u.username,u.role FROM kr_case_access a JOIN kr_users u ON u.id=a.user_id WHERE a.case_id=${cid}`});
    if(!canManage)return json(403,{error:'Nur Leitung oder Aktenverantwortliche.'});
    const uid=String(body.user_id||'');
    if(method==='POST'){
     const found=await db`SELECT id FROM kr_users WHERE id=${uid} AND active=true`;
     if(!found.length)return json(400,{error:'Mitarbeiter nicht gefunden.'});
     await db`INSERT INTO kr_case_access(case_id,user_id) VALUES (${cid},${uid}) ON CONFLICT DO NOTHING`;
     return json(201,{ok:true});
    }
    if(method==='DELETE'){await db`DELETE FROM kr_case_access WHERE case_id=${cid} AND user_id=${uid}`;return json(200,{ok:true})}
   }
   if(action==='files'){
    if(method==='GET')return json(200,{files:await db`SELECT f.id,f.filename,f.mime,f.category,f.description,f.size_bytes,f.created_at,u.username uploader FROM kr_case_files f JOIN kr_users u ON u.id=f.uploader_id WHERE f.case_id=${cid} ORDER BY f.created_at DESC`});
    if(method==='POST'){
     const filename=String(body.filename||'').trim().slice(0,180);
     const mime=String(body.mime||'application/octet-stream').slice(0,120);
     const category=String(body.category||'Sonstiges').slice(0,60);
     const description=String(body.description||'').slice(0,1000);
     const data=String(body.data||'');
     if(!filename||!['application/pdf','image/png','image/jpeg','text/plain','application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(mime)||!/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data))return json(400,{error:'Datei oder Dateityp ungültig.'});
     const size=Math.floor(data.length*3/4)-(data.endsWith('==')?2:data.endsWith('=')?1:0);
     if(size<1||size>2000000)return json(413,{error:'Datei muss zwischen 1 Byte und 2 MB groß sein.'});
     await db`INSERT INTO kr_case_files(case_id,filename,mime,category,description,content,size_bytes,uploader_id) VALUES (${cid},${filename},${mime},${category},${description},decode(${data},'base64'),${size},${me.id})`;
     return json(201,{ok:true});
    }
   }
  }
  if(path.startsWith('files/')){
   await schema(db);
   const id=path.split('/')[1];
   if(!/^[0-9a-f-]{36}$/i.test(id))return json(400,{error:'Ungültige Datei.'});
   const rows=await db`SELECT f.id,f.filename,f.mime,f.uploader_id,c.owner_id,c.id case_id FROM kr_case_files f JOIN kr_cases c ON c.id=f.case_id WHERE f.id=${id}`;
   if(!rows.length)return json(404,{error:'Datei nicht gefunden.'});
   const f=rows[0];
   const allowed=owner||f.owner_id===me.id||(await db`SELECT user_id FROM kr_case_access WHERE case_id=${f.case_id} AND user_id=${me.id}`).length>0;
   if(!allowed)return json(403,{error:'Keine Berechtigung.'});
   if(method==='DELETE'){
    if(!owner&&f.owner_id!==me.id&&f.uploader_id!==me.id)return json(403,{error:'Löschen nicht erlaubt.'});
    await db`DELETE FROM kr_case_files WHERE id=${id}`;return json(200,{ok:true});
   }
   if(method==='GET'){
    const data=await db`SELECT encode(content,'base64') AS data FROM kr_case_files WHERE id=${id}`;
    return json(200,{filename:f.filename,mime:f.mime,data:data[0].data});
   }
  }
  return json(404,{error:'Nicht gefunden.'});
 }catch(e){console.error(e);return json(500,{error:'Serverfehler. Prüfe Datenbank und Konfiguration.'})}
};
