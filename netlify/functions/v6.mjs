
import { neon } from '@neondatabase/serverless';
import { jwtVerify } from 'jose';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';

const reply=(statusCode,data)=>({statusCode,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'},body:JSON.stringify(data)});
const clean=(v,n=2000)=>String(v??'').trim().slice(0,n);
const uuid=v=>/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(String(v||''));
const money=v=>Number.isSafeInteger(Number(v))&&Number(v)>0&&Number(v)<=100000000?Number(v):null;
const shop=[
['Goldener Aktenkoffer',250,'Accessoire'],['Silberner Aktenkoffer',140,'Accessoire'],['VIP-Ausweis',500,'Status'],['Diamant-Ausweis',1200,'Status'],['Goldene Visitenkarte',180,'Accessoire'],['Silberne Visitenkarte',90,'Accessoire'],['Kanzlei-Tasse',45,'Deko'],['Richterhammer',220,'Deko'],['Luxus-Schreibtisch',850,'Deko'],['Chefsessel',600,'Deko'],['Bürostuhl',180,'Deko'],['Pflanze',40,'Deko'],['Goldene Statue',1500,'Deko'],['Neon-Schild',350,'Deko'],['Kanzlei-Poster',75,'Deko'],['Schreibtischlampe',65,'Deko'],['Luxusuhr',780,'Accessoire'],['Goldene Uhr',450,'Accessoire'],['Silberne Uhr',230,'Accessoire'],['Designerbrille',170,'Accessoire'],['Virtueller Anzug',400,'Outfit'],['Virtuelles Kostüm',400,'Outfit'],['Krawatte Rot',55,'Outfit'],['Krawatte Blau',55,'Outfit'],['Krawatte Gold',125,'Outfit'],['Winterjacke',220,'Outfit'],['Weihnachtsmütze',65,'Outfit'],['Schal',45,'Outfit'],['Rucksack',100,'Accessoire'],['Goldene Aktentasche',950,'Accessoire'],['Namensschild',30,'Status'],['Premium-Namensschild',150,'Status'],['Bronze-Abzeichen',80,'Status'],['Silber-Abzeichen',200,'Status'],['Gold-Abzeichen',500,'Status'],['Diamant-Abzeichen',1500,'Status'],['Profilrahmen Blau',100,'Profil'],['Profilrahmen Rot',100,'Profil'],['Profilrahmen Gold',350,'Profil'],['Profilrahmen Neon',500,'Profil'],['Avatar-Hintergrund Stadt',140,'Profil'],['Avatar-Hintergrund Gericht',180,'Profil'],['Avatar-Hintergrund Weihnachten',160,'Profil'],['Emoji-Paket',75,'Profil'],['Sticker-Paket',90,'Profil'],['Virtueller Pokal',700,'Deko'],['Trophäe',350,'Deko'],['Sammlermünze',200,'Sammlung'],['Goldbarren',2000,'Sammlung'],['Mystery-Box',300,'Sammlung']];

export async function init(q){
 await q`CREATE TABLE IF NOT EXISTS kr60_wallets(owner_key TEXT PRIMARY KEY,balance BIGINT NOT NULL DEFAULT 0 CHECK(balance>=0))`;
 await q`CREATE TABLE IF NOT EXISTS kr60_ledger(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),owner_key TEXT NOT NULL,delta BIGINT NOT NULL,reason TEXT NOT NULL,ref TEXT UNIQUE,created_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
 await q`CREATE TABLE IF NOT EXISTS kr60_catalog(id INTEGER PRIMARY KEY,title TEXT NOT NULL,price BIGINT NOT NULL,category TEXT NOT NULL,active BOOLEAN DEFAULT true)`;
 await q`CREATE TABLE IF NOT EXISTS kr60_orders(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),buyer_id UUID NOT NULL REFERENCES kr_users(id),item_id INTEGER NOT NULL REFERENCES kr60_catalog(id),price BIGINT NOT NULL,created_at TIMESTAMPTZ DEFAULT now())`;
 await q`CREATE TABLE IF NOT EXISTS kr60_cases(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),client_id UUID NOT NULL REFERENCES kr_users(id),client_name TEXT NOT NULL,incident TEXT NOT NULL,service_fee BIGINT NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'Eingereicht',staff_note TEXT NOT NULL DEFAULT '',created_at TIMESTAMPTZ DEFAULT now())`;
 await q`CREATE TABLE IF NOT EXISTS kr60_payroll(user_id UUID PRIMARY KEY REFERENCES kr_users(id),weekly_amount BIGINT NOT NULL DEFAULT 0 CHECK(weekly_amount>=0),enabled BOOLEAN NOT NULL DEFAULT false)`;
 await q`CREATE TABLE IF NOT EXISTS kr60_payruns(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID NOT NULL REFERENCES kr_users(id),week TEXT NOT NULL,amount BIGINT NOT NULL,created_at TIMESTAMPTZ DEFAULT now(),UNIQUE(user_id,week))`;
 await q`CREATE TABLE IF NOT EXISTS kr60_receipts(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID NOT NULL REFERENCES kr_users(id),amount BIGINT NOT NULL,memo TEXT NOT NULL,week TEXT,created_at TIMESTAMPTZ DEFAULT now())`;
 await q`CREATE TABLE IF NOT EXISTS kr60_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)`;
 await q`CREATE TABLE IF NOT EXISTS kr60_notifications(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID NOT NULL REFERENCES kr_users(id),message TEXT NOT NULL,created_at TIMESTAMPTZ DEFAULT now(),read BOOLEAN DEFAULT false)`;
 await q`CREATE TABLE IF NOT EXISTS kr60_profiles(user_id UUID PRIMARY KEY REFERENCES kr_users(id),display_name TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '')`;
 await q`CREATE TABLE IF NOT EXISTS kr60_favorites(user_id UUID REFERENCES kr_users(id),item_id INTEGER REFERENCES kr60_catalog(id),PRIMARY KEY(user_id,item_id))`;
 await q`CREATE TABLE IF NOT EXISTS kr60_announcements(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),author_id UUID REFERENCES kr_users(id),title TEXT NOT NULL,body TEXT NOT NULL,created_at TIMESTAMPTZ DEFAULT now())`;
 await q`CREATE TABLE IF NOT EXISTS kr60_feedback(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID REFERENCES kr_users(id),body TEXT NOT NULL,created_at TIMESTAMPTZ DEFAULT now())`;
 await q`CREATE TABLE IF NOT EXISTS kr61_shifts(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID NOT NULL REFERENCES kr_users(id),started_at TIMESTAMPTZ NOT NULL DEFAULT now(),next_due TIMESTAMPTZ NOT NULL DEFAULT (now()+interval '1 hour'),hours INTEGER NOT NULL DEFAULT 0,ended_at TIMESTAMPTZ)`;
 await q`CREATE UNIQUE INDEX IF NOT EXISTS kr61_one_shift ON kr61_shifts(user_id) WHERE ended_at IS NULL`;
 await q`CREATE TABLE IF NOT EXISTS kr61_clients(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),name TEXT NOT NULL,notes TEXT NOT NULL DEFAULT '',active BOOLEAN NOT NULL DEFAULT true,creator_id UUID NOT NULL REFERENCES kr_users(id),created_at TIMESTAMPTZ DEFAULT now())`;
 await q`CREATE TABLE IF NOT EXISTS kr61_client_files(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),client_id UUID NOT NULL REFERENCES kr61_clients(id),filename TEXT NOT NULL,mime TEXT NOT NULL,content BYTEA NOT NULL,uploader_id UUID NOT NULL REFERENCES kr_users(id),created_at TIMESTAMPTZ DEFAULT now())`;
 await q`INSERT INTO kr60_wallets(owner_key) VALUES ('company') ON CONFLICT DO NOTHING`;
 for(let i=0;i<shop.length;i++){const [title,price,category]=shop[i];await q`INSERT INTO kr60_catalog(id,title,price,category) VALUES (${i+1},${title},${price},${category}) ON CONFLICT DO NOTHING`}
}

async function transfer(q,from,to,amount,reason,ref){
 if(from===to||!money(amount))return false;
 const r=await q`WITH debit AS (UPDATE kr60_wallets SET balance=balance-${amount} WHERE owner_key=${from} AND balance>=${amount} AND EXISTS(SELECT 1 FROM kr60_wallets WHERE owner_key=${to}) RETURNING owner_key),credit AS (UPDATE kr60_wallets SET balance=balance+${amount} WHERE owner_key=${to} AND EXISTS(SELECT 1 FROM debit) RETURNING owner_key),a AS (INSERT INTO kr60_ledger(owner_key,delta,reason,ref) SELECT ${from},-${amount},${reason},${ref+':out'} FROM debit WHERE EXISTS(SELECT 1 FROM credit) RETURNING id),b AS (INSERT INTO kr60_ledger(owner_key,delta,reason,ref) SELECT ${to},${amount},${reason},${ref+':in'} FROM credit WHERE EXISTS(SELECT 1 FROM a) RETURNING id) SELECT count(*)::int done FROM b`;
 return r[0]?.done===1;
}
const week=()=>{const d=new Date();d.setUTCHours(0,0,0,0);d.setUTCDate(d.getUTCDate()+4-(d.getUTCDay()||7));const y=d.getUTCFullYear();const jan=new Date(Date.UTC(y,0,1));return `${y}-W${String(Math.ceil((((d-jan)/86400000)+1)/7)).padStart(2,'0')}`};

export const handler=async event=>{
 try{
  if(!process.env.DATABASE_URL||!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)return reply(503,{error:'DATABASE_URL oder JWT_SECRET fehlt'});
  const q=neon(process.env.DATABASE_URL),method=event.httpMethod||'GET';
  const path=(event.path||'').split('/v6/')[1]||'';
  if(method==='OPTIONS')return reply(200,{ok:true});
  let body={};try{body=event.body?JSON.parse(event.body):{}}catch{return reply(400,{error:'Ungültiges JSON'})}
  if(path==='register'&&method==='POST'){
   const username=clean(body.username,32),password=String(body.password||'');
   if(!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)||password.length<12||password.length>72)return reply(400,{error:'Benutzername 3–32 Zeichen; Passwort 12–72 Zeichen'});
   try{await q`INSERT INTO kr_users(username,password_hash,role) VALUES (${username},${await bcrypt.hash(password,12)},'Mandant')`}catch(e){if(e.code==='23505')return reply(409,{error:'Benutzername vergeben'});throw e}
   return reply(201,{ok:true});
  }
  let jwt;try{const token=(event.headers?.authorization||event.headers?.Authorization||'').replace(/^Bearer\s+/i,'');({payload:jwt}=await jwtVerify(token,new TextEncoder().encode(process.env.JWT_SECRET)))}catch{return reply(401,{error:'Bitte anmelden'})}
  if(!uuid(jwt.sub))return reply(401,{error:'Ungültiges Konto'});
  const users=await q`SELECT id,username,role FROM kr_users WHERE id=${jwt.sub} AND active=true AND deleted_at IS NULL LIMIT 1`;
  if(!users.length)return reply(401,{error:'Konto nicht aktiv'});
  const me=users[0],lead=me.role==='Leitung',staff=['Leitung','Bürokraft','Anwalt'].includes(me.role),key='user:'+me.id,forbidden=()=>reply(403,{error:'Keine Berechtigung'});
  await init(q);
  await q`INSERT INTO kr60_wallets(owner_key) VALUES (${key}) ON CONFLICT DO NOTHING`;
  if(path==='clock'||path.startsWith('clock/')){
   if(!staff)return forbidden();
   await q`UPDATE kr61_shifts SET ended_at=next_due WHERE ended_at IS NULL AND next_due+interval '5 minutes'<now() AND user_id=${me.id}`;
   if(path==='clock'&&method==='GET')return reply(200,{shifts:await q`SELECT * FROM kr61_shifts WHERE user_id=${me.id} ORDER BY started_at DESC LIMIT 100`,server_time:new Date().toISOString()});
   if(path==='clock/in'&&method==='POST'){const r=await q`INSERT INTO kr61_shifts(user_id) SELECT ${me.id} WHERE NOT EXISTS(SELECT 1 FROM kr61_shifts WHERE user_id=${me.id} AND ended_at IS NULL) ON CONFLICT DO NOTHING RETURNING id`;return r.length?reply(201,{ok:true}):reply(409,{error:'Bereits eingestempelt'})}
   if(path==='clock/out'&&method==='POST'){await q`UPDATE kr61_shifts SET ended_at=now() WHERE user_id=${me.id} AND ended_at IS NULL`;return reply(200,{ok:true})}
   if(path==='clock/confirm'&&method==='POST'){
    const r=await q`WITH tick AS (UPDATE kr61_shifts SET hours=hours+1,next_due=now()+interval '1 hour' WHERE user_id=${me.id} AND ended_at IS NULL AND next_due<=now() AND now()<=next_due+interval '5 minutes' RETURNING id,hours),credit AS (UPDATE kr60_wallets SET balance=balance+100 WHERE owner_key=${key} AND EXISTS(SELECT 1 FROM tick) RETURNING owner_key),log AS (INSERT INTO kr60_ledger(owner_key,delta,reason,ref) SELECT ${key},100,'Bestätigte Arbeitsstunde','shift:'||tick.id::text||':'||tick.hours::text FROM tick CROSS JOIN credit RETURNING id) SELECT id FROM log`;
    return r.length?reply(200,{ok:true,credits:100}):reply(409,{error:'Noch keine Stunde fällig oder Bestätigungsfrist verpasst'});
   }
   if(path==='clock/team'&&method==='GET'){if(!lead)return forbidden();return reply(200,{shifts:await q`SELECT s.*,u.username FROM kr61_shifts s JOIN kr_users u ON u.id=s.user_id ORDER BY started_at DESC LIMIT 300`})}
  }
  if(path==='overview'&&method==='GET'){
   const [w,c,n,o,p]=await Promise.all([q`SELECT balance FROM kr60_wallets WHERE owner_key=${key}`,lead?q`SELECT balance FROM kr60_wallets WHERE owner_key='company'`:Promise.resolve([]),q`SELECT count(*)::int n FROM kr60_notifications WHERE user_id=${me.id} AND read=false`,q`SELECT count(*)::int n FROM kr60_orders WHERE buyer_id=${me.id}`,q`SELECT display_name,bio FROM kr60_profiles WHERE user_id=${me.id}`]);
   return reply(200,{user:me,balance:Number(w[0]?.balance||0),company:lead?Number(c[0]?.balance||0):undefined,unread:n[0].n,purchases:o[0].n,profile:p[0]||null});
  }
  if(path==='wallet/admin'&&method==='GET'){if(!lead)return forbidden();return reply(200,{users:await q`SELECT u.id,u.username,u.role,COALESCE(w.balance,0) balance FROM kr_users u LEFT JOIN kr60_wallets w ON w.owner_key='user:'||u.id::text WHERE u.active=true AND u.deleted_at IS NULL ORDER BY u.username`,entries:await q`SELECT owner_key,delta,reason,created_at FROM kr60_ledger ORDER BY created_at DESC LIMIT 300`})}
  if(path==='wallet/deduct'&&method==='POST'){
   if(!lead)return forbidden();const a=money(body.amount),uid=body.user_id,reason=clean(body.reason,150);
   if(!uuid(uid)||!a||!reason)return reply(400,{error:'Ungültige Angaben'});
   const r=await q`WITH debit AS (UPDATE kr60_wallets SET balance=balance-${a} WHERE owner_key=${'user:'+uid} AND balance>=${a} RETURNING owner_key) INSERT INTO kr60_ledger(owner_key,delta,reason,ref) SELECT owner_key,${-a},${'Leitung '+me.username+': '+reason},${randomUUID()} FROM debit RETURNING id`;
   return r.length?reply(200,{ok:true}):reply(409,{error:'Guthaben reicht nicht'});
  }
  if(path==='catalog'&&method==='GET')return reply(200,{items:await q`SELECT * FROM kr60_catalog WHERE active=true ORDER BY category,title`});
  if(['wallet/history','company/history'].includes(path)&&method==='GET'){if(path==='company/history'&&!lead)return forbidden();return reply(200,{entries:await q`SELECT delta,reason,created_at FROM kr60_ledger WHERE owner_key=${path==='company/history'?'company':key} ORDER BY created_at DESC LIMIT 100`})}
  if(['wallet/grant','company/fund','wallet/send','company/send'].includes(path)&&method==='POST'){
   if(path!=='wallet/send'&&!lead)return forbidden();const amount=money(body.amount);if(!amount)return reply(400,{error:'Betrag ungültig'});
   let target='company';if(path!=='company/fund'){if(!uuid(body.user_id)||path==='wallet/send'&&body.user_id===me.id)return reply(400,{error:'Empfänger ungültig'});if(!(await q`SELECT id FROM kr_users WHERE id=${body.user_id} AND active=true AND deleted_at IS NULL`).length)return reply(404,{error:'Empfänger fehlt'});target='user:'+body.user_id;await q`INSERT INTO kr60_wallets(owner_key) VALUES (${target}) ON CONFLICT DO NOTHING`}
   if(['wallet/grant','company/fund'].includes(path)){await q`WITH c AS (UPDATE kr60_wallets SET balance=balance+${amount} WHERE owner_key=${target} RETURNING owner_key) INSERT INTO kr60_ledger(owner_key,delta,reason,ref) SELECT owner_key,${amount},${path==='company/fund'?'Virtuelles Firmenbudget aufgeladen':'Leitung: '+clean(body.reason,100)},${randomUUID()} FROM c`;return reply(201,{ok:true})}
   return await transfer(q,path==='company/send'?'company':key,target,amount,path==='company/send'?'Firmenüberweisung':'Überweisung von '+me.username,randomUUID())?reply(201,{ok:true}):reply(409,{error:'Zu wenig Guthaben'});
  }
  
  // SHOP: Artikel kaufen
  if(path==='shop/buy'&&method==='POST'){
   const itemId=Number(body.item_id);
   if(!Number.isSafeInteger(itemId)||itemId<1)
    return reply(400,{error:'Artikel ungültig'});

   const rows=await q`
    SELECT id,title,price
    FROM kr60_catalog
    WHERE id=${itemId} AND active=true AND price>=0
   `;
   if(!rows.length)
    return reply(404,{error:'Artikel fehlt'});

   const p=rows[0];
   const r=await q`
    WITH debit AS (
     UPDATE kr60_wallets
     SET balance=balance-${p.price}
     WHERE owner_key=${key} AND balance>=${p.price}
     RETURNING owner_key
    ),
    purchase AS (
     INSERT INTO kr60_orders(buyer_id,item_id,price)
     SELECT ${me.id},${p.id},${p.price}
     FROM debit
     RETURNING id
    ),
    ledger AS (
     INSERT INTO kr60_ledger(owner_key,delta,reason,ref)
     SELECT ${key},-${p.price},${'Shop: '+p.title},id::text
     FROM purchase
     RETURNING id
    )
    SELECT id FROM purchase
   `;
   return r.length
    ?reply(201,{ok:true,order_id:r[0].id})
    :reply(409,{error:'Nicht genug Guthaben'});
  }

  // SHOP: Eigene Einkäufe anzeigen
  if(path==='shop/orders'&&method==='GET'){
   const orders=await q`
    SELECT o.id,c.title,c.category,o.price,o.created_at
    FROM kr60_orders o
    JOIN kr60_catalog c ON c.id=o.item_id
    WHERE o.buyer_id=${me.id}
    ORDER BY o.created_at DESC
    LIMIT 200
   `;
   return reply(200,{orders});
  }

  // SHOP: Artikel als Favorit speichern
  if(path==='shop/favorite'&&method==='POST'){
   const itemId=Number(body.item_id);
   if(!Number.isSafeInteger(itemId)||itemId<1)
    return reply(400,{error:'Artikel ungültig'});

   const r=await q`
    INSERT INTO kr60_favorites(user_id,item_id)
    SELECT ${me.id},id
    FROM kr60_catalog
    WHERE id=${itemId} AND active=true
    ON CONFLICT DO NOTHING
    RETURNING item_id
   `;
   return reply(r.length?200:404,{
    ok:!!r.length,
    message:r.length?'Favorit gespeichert':'Artikel fehlt oder bereits gespeichert'
   });
  }

  // SHOP: Eigene Favoriten anzeigen
  if(path==='shop/favorites'&&method==='GET'){
   const items=await q`
    SELECT c.*
    FROM kr60_favorites f
    JOIN kr60_catalog c ON c.id=f.item_id
    WHERE f.user_id=${me.id}
    ORDER BY c.title
   `;
   return reply(200,{items});
  }

  // MANDANTEN: Neuen Fall einreichen
  if(path==='cases'&&method==='POST'){
   if(me.role!=='Mandant')return forbidden();

   const name=clean(body.name,120);
   const incident=clean(body.incident,6000);
   const fee=Number(body.service_fee);

   if(name.length<2||incident.length<15||
      !Number.isSafeInteger(fee)||fee<0||fee>100000000)
    return reply(400,{
     error:'Name, Beschreibung und Vergütung erforderlich'
    });

   const created=await q`
    INSERT INTO kr60_cases(
     client_id,client_name,incident,service_fee
    )
    VALUES (${me.id},${name},${incident},${fee})
    RETURNING id
   `;
   return reply(201,{ok:true,case_id:created[0].id});
  }

  // MANDANTEN: Fälle anzeigen
  if(path==='cases'&&method==='GET'){
   const cases=staff
    ?await q`
      SELECT c.*,u.username
      FROM kr60_cases c
      JOIN kr_users u ON u.id=c.client_id
      ORDER BY c.created_at DESC
      LIMIT 300
     `
    :me.role==='Mandant'
     ?await q`
       SELECT *
       FROM kr60_cases
       WHERE client_id=${me.id}
       ORDER BY created_at DESC
       LIMIT 100
      `
     :[];

   return reply(200,{cases});
  }

  // MITARBEITER: Fallstatus ändern
  if(path.startsWith('cases/')&&method==='PATCH'){
   if(!staff)return forbidden();

   const cid=path.split('/')[1];
   const statuses=[
    'Eingereicht',
    'In Prüfung',
    'Angenommen',
    'Abgelehnt',
    'Abgeschlossen'
   ];

   if(!uuid(cid)||!statuses.includes(body.status))
    return reply(400,{error:'Fall-ID oder Status ungültig'});

   const note=body.note===undefined
    ?null
    :clean(body.note,3000);

   const updated=await q`
    UPDATE kr60_cases
    SET status=${body.status},
        staff_note=COALESCE(${note},staff_note)
    WHERE id=${cid}
    RETURNING client_id
   `;

   if(!updated.length)
    return reply(404,{error:'Fall nicht gefunden'});

   await q`
    INSERT INTO kr60_notifications(user_id,message)
    VALUES (
     ${updated[0].client_id},
     ${'Fallstatus: '+body.status}
    )
   `;

   return reply(200,{ok:true});
  }
  
  // GEHALT: Mitarbeitergehälter festlegen
  if(path==='payroll/config'&&method==='POST'){
   if(!lead)return forbidden();

   const uid=body.user_id;
   const amount=Number(body.weekly_amount);

   if(!uuid(uid)||!Number.isSafeInteger(amount)||
      amount<0||amount>10000000)
    return reply(400,{error:'Ungültige Gehaltsangaben'});

   const employee=await q`
    SELECT id FROM kr_users
    WHERE id=${uid}
    AND role IN ('Anwalt','Bürokraft')
    AND active=true AND deleted_at IS NULL
   `;

   if(!employee.length)
    return reply(404,{error:'Mitarbeiter nicht gefunden'});

   await q`
    INSERT INTO kr60_payroll(user_id,weekly_amount,enabled)
    VALUES (${uid},${amount},${Boolean(body.enabled)})
    ON CONFLICT(user_id)
    DO UPDATE SET
     weekly_amount=EXCLUDED.weekly_amount,
     enabled=EXCLUDED.enabled
   `;

   return reply(200,{ok:true});
  }

  // GEHALT: Gehaltsübersicht für die Leitung
  if(path==='payroll/config'&&method==='GET'){
   if(!lead)return forbidden();

   const employees=await q`
    SELECT
     u.id,u.username,u.role,
     COALESCE(p.weekly_amount,0) AS weekly_amount,
     COALESCE(p.enabled,false) AS enabled
    FROM kr_users u
    LEFT JOIN kr60_payroll p ON p.user_id=u.id
    WHERE u.role IN ('Anwalt','Bürokraft')
    AND u.active=true AND u.deleted_at IS NULL
    ORDER BY u.username
   `;

   return reply(200,{staff:employees});
  }

  // GEHALT: Wöchentliche Auszahlung manuell starten
  if(path==='payroll/run'&&method==='POST'){
   if(!lead)return forbidden();

   const currentWeek=week();

   const employees=await q`
    SELECT p.user_id,p.weekly_amount,u.username
    FROM kr60_payroll p
    JOIN kr_users u ON u.id=p.user_id
    WHERE p.enabled=true
    AND p.weekly_amount>0
    AND u.active=true
    AND u.deleted_at IS NULL
    AND u.role IN ('Anwalt','Bürokraft')
    ORDER BY u.username
   `;

   const results=[];

   for(const employee of employees){
    const uid=employee.user_id;
    const amount=Number(employee.weekly_amount);

    if(!Number.isSafeInteger(amount)||amount<=0){
     results.push({username:employee.username,status:'Ungültiger Betrag'});
     continue;
    }

    const payment=await q`
     WITH reserve AS (
      INSERT INTO kr60_payruns(user_id,week,amount)
      VALUES (${uid},${currentWeek},${amount})
      ON CONFLICT(user_id,week) DO NOTHING
      RETURNING id
     ),
     debit AS (
      UPDATE kr60_wallets
      SET balance=balance-${amount}
      WHERE owner_key='company'
      AND balance>=${amount}
      AND EXISTS(SELECT 1 FROM reserve)
      RETURNING owner_key
     ),
     credit AS (
      INSERT INTO kr60_wallets(owner_key,balance)
      SELECT ${'user:'+uid},${amount}
      FROM debit
      ON CONFLICT(owner_key)
      DO UPDATE SET balance=kr60_wallets.balance+EXCLUDED.balance
      RETURNING owner_key
     ),
     log_out AS (
      INSERT INTO kr60_ledger(owner_key,delta,reason,ref)
      SELECT 'company',${-amount},
       ${'Wochengehalt '+currentWeek},
       ${'payroll:'+uid+':'+currentWeek+':out'}
      FROM credit
      RETURNING id
     ),
     log_in AS (
      INSERT INTO kr60_ledger(owner_key,delta,reason,ref)
      SELECT ${'user:'+uid},${amount},
       ${'Wochengehalt '+currentWeek},
       ${'payroll:'+uid+':'+currentWeek+':in'}
      FROM log_out
      RETURNING id
     ),
     receipt AS (
      INSERT INTO kr60_receipts(user_id,amount,memo,week)
      SELECT ${uid},${amount},'Wöchentliches Mitarbeitergehalt',
       ${currentWeek}
      FROM log_in
      RETURNING id
     ),
     notice AS (
      INSERT INTO kr60_notifications(user_id,message)
      SELECT ${uid},
       ${'Dein Wochengehalt wurde ausgezahlt: '+amount+' Credits'}
      FROM receipt
      RETURNING id
     )
     SELECT
      (SELECT count(*)::int FROM reserve) AS reserved,
      (SELECT count(*)::int FROM debit) AS debited,
      (SELECT count(*)::int FROM notice) AS notified
    `;

    const r=payment[0];

    results.push({
     username:employee.username,
     amount,
     status:r?.notified===1
      ?'Ausgezahlt'
      :r?.reserved===0
       ?'Bereits für diese Woche verarbeitet'
       :'Nicht ausgezahlt'
    });
   }

   return reply(200,{ok:true,week:currentWeek,results});
  }

  // GEHALT: Eigene Abrechnungen ansehen
  if(path==='payroll/receipts'&&method==='GET'){
   const receipts=await q`
    SELECT id,amount,memo,week,created_at
    FROM kr60_receipts
    WHERE user_id=${me.id}
    ORDER BY created_at DESC
    LIMIT 100
   `;

   return reply(200,{receipts});
  }

  // GEHALT: Alle Gehaltsabrechnungen für die Leitung
  if(path==='payroll/all-receipts'&&method==='GET'){
   if(!lead)return forbidden();

   const receipts=await q`
    SELECT r.*,u.username
    FROM kr60_receipts r
    JOIN kr_users u ON u.id=r.user_id
    ORDER BY r.created_at DESC
    LIMIT 300
   `;

   return reply(200,{receipts});
  }

  // BENACHRICHTIGUNGEN: Eigene Nachrichten anzeigen
  if(path==='notifications'&&method==='GET'){
   const notifications=await q`
    SELECT id,message,created_at,read
    FROM kr60_notifications
    WHERE user_id=${me.id}
    ORDER BY created_at DESC
    LIMIT 150
   `;

   return reply(200,{notifications});
  }

  // BENACHRICHTIGUNGEN: Nachricht als gelesen markieren
  if(path==='notifications/read'&&method==='POST'){
   if(!uuid(body.id))
    return reply(400,{error:'Nachrichten-ID ungültig'});

   const updated=await q`
    UPDATE kr60_notifications
    SET read=true
    WHERE id=${body.id}
    AND user_id=${me.id}
    RETURNING id
   `;

   return updated.length
    ?reply(200,{ok:true})
    :reply(404,{error:'Nachricht nicht gefunden'});
  }
  
  // MANDANTENVERWALTUNG
  if(path==='clients'||path.startsWith('clients/')){
   if(!staff)return forbidden();

   const parts=path.split('/');
   const cid=parts[1];

   // Alle berechtigten Mandanten anzeigen
   if(path==='clients'&&method==='GET'){
    const clients=await q`
     SELECT *
     FROM kr61_clients
     WHERE ${lead} OR creator_id=${me.id}
     ORDER BY name
    `;
    return reply(200,{clients});
   }

   // Neuen Mandanten anlegen
   if(path==='clients'&&method==='POST'){
    const name=clean(body.name,150);
    const notes=clean(body.notes,6000);

    if(!name)
     return reply(400,{error:'Mandantenname fehlt'});

    const created=await q`
     INSERT INTO kr61_clients(name,notes,creator_id)
     VALUES (${name},${notes},${me.id})
     RETURNING id
    `;

    return reply(201,{
     ok:true,
     client_id:created[0].id
    });
   }

   // Mandanten-ID überprüfen
   if(!uuid(cid))
    return reply(400,{error:'Mandanten-ID ungültig'});

   const client=await q`
    SELECT *
    FROM kr61_clients
    WHERE id=${cid}
    AND (${lead} OR creator_id=${me.id})
   `;

   if(!client.length)
    return reply(404,{error:'Mandant nicht gefunden'});

   // Einzelnen Mandanten anzeigen
   if(parts.length===2&&method==='GET'){
    return reply(200,{client:client[0]});
   }

   // Mandantendaten bearbeiten
   if(parts.length===2&&method==='PATCH'){
    const name=clean(body.name,150);
    const notes=clean(body.notes,6000);

    if(!name||typeof body.active!=='boolean')
     return reply(400,{error:'Angaben fehlen'});

    await q`
     UPDATE kr61_clients
     SET name=${name},
         notes=${notes},
         active=${body.active}
     WHERE id=${cid}
    `;

    return reply(200,{ok:true});
   }

   // Dateien eines Mandanten auflisten
   if(parts[2]==='files'&&parts.length===3&&method==='GET'){
    const files=await q`
     SELECT id,filename,mime,created_at,
            octet_length(content) AS size
     FROM kr61_client_files
     WHERE client_id=${cid}
     ORDER BY created_at DESC
    `;

    return reply(200,{files});
   }

   // Datei hochladen
   if(parts[2]==='files'&&parts.length===3&&method==='POST'){
    const filename=clean(body.filename,180);
    const mime=String(body.mime||'');
    const data=String(body.data||'');

    const allowed=[
     'application/pdf',
     'image/png',
     'image/jpeg',
     'text/plain',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ];

    if(!filename||!allowed.includes(mime))
     return reply(400,{error:'Dateiname oder Dateityp ungültig'});

    if(!data||data.length>2666668||
       !/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data))
     return reply(400,{error:'Ungültige Base64-Datei'});

    const buffer=Buffer.from(data,'base64');

    if(buffer.length>2000000)
     return reply(413,{error:'Datei zu groß. Maximum 2 MB'});

    const uploaded=await q`
     INSERT INTO kr61_client_files(
      client_id,filename,mime,content,uploader_id
     )
     VALUES (
      ${cid},${filename},${mime},
      decode(${data},'base64'),${me.id}
     )
     RETURNING id
    `;

    return reply(201,{
     ok:true,
     file_id:uploaded[0].id
    });
   }

   // Datei herunterladen
   if(parts[2]==='files'&&uuid(parts[3])&&
      parts.length===4&&method==='GET'){

    const files=await q`
     SELECT filename,mime,encode(content,'base64') AS data
     FROM kr61_client_files
     WHERE client_id=${cid}
     AND id=${parts[3]}
    `;

    return files.length
     ?reply(200,files[0])
     :reply(404,{error:'Datei nicht gefunden'});
   }

   // Datei löschen
   if(parts[2]==='files'&&uuid(parts[3])&&
      parts.length===4&&method==='DELETE'){

    const deleted=await q`
     DELETE FROM kr61_client_files
     WHERE client_id=${cid}
     AND id=${parts[3]}
     RETURNING id
    `;

    return deleted.length
     ?reply(200,{ok:true})
     :reply(404,{error:'Datei nicht gefunden'});
   }
  }

  // PROFIL ANZEIGEN
  if(path==='profile'&&method==='GET'){
   const profiles=await q`
    SELECT display_name,bio
    FROM kr60_profiles
    WHERE user_id=${me.id}
   `;

   return reply(200,{
    profile:profiles[0]||{
     display_name:me.username,
     bio:''
    }
   });
  }

  // PROFIL BEARBEITEN
  if(path==='profile'&&method==='POST'){
   const displayName=clean(body.display_name,100);
   const bio=clean(body.bio,1000);

   await q`
    INSERT INTO kr60_profiles(user_id,display_name,bio)
    VALUES (${me.id},${displayName},${bio})
    ON CONFLICT(user_id)
    DO UPDATE SET
     display_name=EXCLUDED.display_name,
     bio=EXCLUDED.bio
   `;

   return reply(200,{ok:true});
  }

  // KANZLEI-ANKÜNDIGUNGEN ANZEIGEN
  if(path==='announcements'&&method==='GET'){
   const announcements=await q`
    SELECT a.id,a.title,a.body,a.created_at,
           u.username AS author
    FROM kr60_announcements a
    LEFT JOIN kr_users u ON u.id=a.author_id
    ORDER BY a.created_at DESC
    LIMIT 100
   `;

   return reply(200,{announcements});
  }

  // KANZLEI-ANKÜNDIGUNG ERSTELLEN
  if(path==='announcements'&&method==='POST'){
   if(!lead)return forbidden();

   const title=clean(body.title,150);
   const content=clean(body.body,5000);

   if(!title||!content)
    return reply(400,{error:'Titel und Inhalt fehlen'});

   await q`
    INSERT INTO kr60_announcements(author_id,title,body)
    VALUES (${me.id},${title},${content})
   `;

   return reply(201,{ok:true});
  }

  // FEEDBACK ABSENDEN
  if(path==='feedback'&&method==='POST'){
   const content=clean(body.body,3000);

   if(content.length<5)
    return reply(400,{error:'Feedback zu kurz'});

   await q`
    INSERT INTO kr60_feedback(user_id,body)
    VALUES (${me.id},${content})
   `;

   return reply(201,{ok:true});
  }

  // FEEDBACK FÜR DIE LEITUNG
  if(path==='feedback'&&method==='GET'){
   if(!lead)return forbidden();

   const feedback=await q`
    SELECT f.*,u.username
    FROM kr60_feedback f
    JOIN kr_users u ON u.id=f.user_id
    ORDER BY f.created_at DESC
    LIMIT 200
   `;

   return reply(200,{feedback});
  }

  // UNBEKANNTE API-ROUTE
  return reply(404,{
   error:'API-Funktion nicht gefunden',
   path
  });

 }catch(error){
  console.error('Klarrecht v6 API:',error);

  return reply(500,{
   error:'Interner Serverfehler'
  });
 }
};
