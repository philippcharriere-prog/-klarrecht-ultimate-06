import {neon} from '@neondatabase/serverless';
import {jwtVerify} from 'jose';
import bcrypt from 'bcryptjs';
const out=(s,d)=>({statusCode:s,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'},body:JSON.stringify(d)});
const db=()=>neon(process.env.DATABASE_URL);
const id=x=>/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(x||''));
const txt=(x,n=2000)=>String(x??'').trim().slice(0,n);
const items=[
['Goldener Aktenkoffer',250,'Accessoire'],['Silberner Aktenkoffer',140,'Accessoire'],['VIP-Ausweis',500,'Status'],['Diamant-Ausweis',1200,'Status'],['Goldene Visitenkarte',180,'Accessoire'],['Silberne Visitenkarte',90,'Accessoire'],['Kanzlei-Tasse',45,'Deko'],['Richterhammer',220,'Deko'],['Luxus-Schreibtisch',850,'Deko'],['Chefsessel',600,'Deko'],['Bürostuhl',180,'Deko'],['Pflanze',40,'Deko'],['Goldene Statue',1500,'Deko'],['Neon-Schild',350,'Deko'],['Kanzlei-Poster',75,'Deko'],['Schreibtischlampe',65,'Deko'],['Luxusuhr',780,'Accessoire'],['Goldene Uhr',450,'Accessoire'],['Silberne Uhr',230,'Accessoire'],['Designerbrille',170,'Accessoire'],['Virtueller Anzug',400,'Outfit'],['Virtuelles Kostüm',400,'Outfit'],['Krawatte Rot',55,'Outfit'],['Krawatte Blau',55,'Outfit'],['Krawatte Gold',125,'Outfit'],['Winterjacke',220,'Outfit'],['Weihnachtsmütze',65,'Outfit'],['Schal',45,'Outfit'],['Rucksack',100,'Accessoire'],['Goldene Aktentasche',950,'Accessoire'],['Namensschild',30,'Status'],['Premium-Namensschild',150,'Status'],['Bronze-Abzeichen',80,'Status'],['Silber-Abzeichen',200,'Status'],['Gold-Abzeichen',500,'Status'],['Diamant-Abzeichen',1500,'Status'],['Profilrahmen Blau',100,'Profil'],['Profilrahmen Rot',100,'Profil'],['Profilrahmen Gold',350,'Profil'],['Profilrahmen Neon',500,'Profil'],['Avatar-Hintergrund Stadt',140,'Profil'],['Avatar-Hintergrund Gericht',180,'Profil'],['Avatar-Hintergrund Weihnachten',160,'Profil'],['Emoji-Paket',75,'Profil'],['Sticker-Paket',90,'Profil'],['Virtueller Pokal',700,'Deko'],['Trophäe',350,'Deko'],['Sammlermünze',200,'Sammlung'],['Goldbarren',2000,'Sammlung'],['Mystery-Box',300,'Sammlung']];
export const catalog=items;
export async function init(q){
 await q`CREATE TABLE IF NOT EXISTS kr60_wallets(owner_key TEXT PRIMARY KEY, balance BIGINT NOT NULL DEFAULT 0 CHECK(balance>=0))`;
 await q`CREATE TABLE IF NOT EXISTS kr60_ledger(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_key TEXT NOT NULL, delta BIGINT NOT NULL, reason TEXT NOT NULL, ref TEXT UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
 await q`CREATE TABLE IF NOT EXISTS kr60_catalog(id INTEGER PRIMARY KEY, title TEXT NOT NULL, price BIGINT NOT NULL, category TEXT NOT NULL, active BOOLEAN DEFAULT true)`;
 await q`CREATE TABLE IF NOT EXISTS kr60_orders(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), buyer_id UUID NOT NULL REFERENCES kr_users(id), item_id INTEGER NOT NULL REFERENCES kr60_catalog(id), price BIGINT NOT NULL, created_at TIMESTAMPTZ DEFAULT now())`;
 await q`CREATE TABLE IF NOT EXISTS kr60_cases(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id UUID NOT NULL REFERENCES kr_users(id), client_name TEXT NOT NULL, incident TEXT NOT NULL, service_fee BIGINT NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'Eingereicht', staff_note TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ DEFAULT now())`;
 await q`CREATE TABLE IF NOT EXISTS kr60_payroll(user_id UUID PRIMARY KEY REFERENCES kr_users(id), weekly_amount BIGINT NOT NULL DEFAULT 0 CHECK(weekly_amount>=0), enabled BOOLEAN NOT NULL DEFAULT false)`;
 await q`CREATE TABLE IF NOT EXISTS kr60_payruns(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES kr_users(id), week TEXT NOT NULL, amount BIGINT NOT NULL, created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(user_id,week))`;
 await q`CREATE TABLE IF NOT EXISTS kr60_receipts(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES kr_users(id), amount BIGINT NOT NULL, memo TEXT NOT NULL, week TEXT, created_at TIMESTAMPTZ DEFAULT now())`;
 await q`CREATE TABLE IF NOT EXISTS kr60_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
 await q`CREATE TABLE IF NOT EXISTS kr60_notifications(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES kr_users(id), message TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now(), read BOOLEAN DEFAULT false)`;
 await q`CREATE TABLE IF NOT EXISTS kr60_profiles(user_id UUID PRIMARY KEY REFERENCES kr_users(id), display_name TEXT NOT NULL DEFAULT '', bio TEXT NOT NULL DEFAULT '')`;
 await q`CREATE TABLE IF NOT EXISTS kr60_favorites(user_id UUID REFERENCES kr_users(id),item_id INTEGER REFERENCES kr60_catalog(id),PRIMARY KEY(user_id,item_id))`;
 await q`CREATE TABLE IF NOT EXISTS kr60_announcements(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), author_id UUID REFERENCES kr_users(id), title TEXT NOT NULL, body TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now())`;
 await q`CREATE TABLE IF NOT EXISTS kr60_feedback(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID REFERENCES kr_users(id), body TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now())`;
 await q`INSERT INTO kr60_wallets(owner_key) VALUES ('company') ON CONFLICT DO NOTHING`;
 // Seed only absent products; preserve admin-edited entries.
 for(let i=0;i<items.length;i++){const [name,price,category]=items[i];await q`INSERT INTO kr60_catalog(id,title,price,category) VALUES (${i+1},${name},${price},${category}) ON CONFLICT DO NOTHING`}
}
// Atomic, non-negative transfer; balances and ledger are changed within one SQL statement.
export async function transfer(q,from,to,amount,reason,ref){
 const r=await q`WITH debit AS (UPDATE kr60_wallets SET balance=balance-${amount} WHERE owner_key=${from} AND balance>=${amount} RETURNING owner_key), credit AS (UPDATE kr60_wallets SET balance=balance+${amount} WHERE owner_key=${to} AND EXISTS(SELECT 1 FROM debit) RETURNING owner_key), a AS (INSERT INTO kr60_ledger(owner_key,delta,reason,ref) SELECT ${from},-${amount},${reason},${ref+':out'} FROM debit WHERE EXISTS(SELECT 1 FROM credit) RETURNING id), b AS (INSERT INTO kr60_ledger(owner_key,delta,reason,ref) SELECT ${to},${amount},${reason},${ref+':in'} FROM credit WHERE EXISTS(SELECT 1 FROM a) RETURNING id) SELECT (SELECT count(*) FROM b)::int AS done`;
 return r[0]?.done===1;
}
export const handler=async event=>{
 try{
 if(!process.env.DATABASE_URL||!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)return out(503,{error:'Server-Konfiguration fehlt'});
 const q=db(), method=event.httpMethod, path=event.path.split('/v6/')[1]||'', body=event.body?JSON.parse(event.body):{};
 if(method==='OPTIONS')return out(200,{});
 // Reuse existing login and users; client self-registration is separate and restricted to Mandant.
 if(path==='register'&&method==='POST'){
 const username=txt(body.username,32),password=String(body.password||'');
 if(!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)||password.length<12||password.length>200)return out(400,{error:'Benutzername 3–32 Zeichen, Passwort mindestens 12 Zeichen'});
 const hash=await bcrypt.hash(password,12);
 try{await q`INSERT INTO kr_users(username,password_hash,role) VALUES (${username},${hash},'Mandant')`;}catch(e){if(e.code==='23505')return out(409,{error:'Benutzername vergeben'});throw e}
 return out(201,{ok:true,message:'Mandantenkonto erstellt. Jetzt anmelden.'});
 }
 const token=(event.headers.authorization||event.headers.Authorization||'').replace(/^Bearer\s+/i,'');let jwt;
 try{({payload:jwt}=await jwtVerify(token,new TextEncoder().encode(process.env.JWT_SECRET)))}catch{return out(401,{error:'Bitte anmelden'})}
 const users=await q`SELECT id,username,role FROM kr_users WHERE id=${jwt.sub} AND active=true AND deleted_at IS NULL LIMIT 1`;if(!users.length)return out(401,{error:'Konto nicht aktiv'});
 const me=users[0],lead=me.role==='Leitung',staff=['Leitung','Bürokraft','Anwalt'].includes(me.role),key='user:'+me.id;
 await init(q);
 await q`INSERT INTO kr60_wallets(owner_key) VALUES (${key}) ON CONFLICT DO NOTHING`;
 const fail=()=>out(403,{error:'Keine Berechtigung'});
 if(path==='overview'&&method==='GET'){
 const [wallet,company,notifications,orders,profile]=await Promise.all([q`SELECT balance FROM kr60_wallets WHERE owner_key=${key}`,lead?q`SELECT balance FROM kr60_wallets WHERE owner_key='company'`:Promise.resolve([]),q`SELECT count(*)::int AS n FROM kr60_notifications WHERE user_id=${me.id} AND read=false`,q`SELECT count(*)::int AS n FROM kr60_orders WHERE buyer_id=${me.id}`,q`SELECT display_name,bio FROM kr60_profiles WHERE user_id=${me.id}`]);
 return out(200,{user:me,balance:Number(wallet[0]?.balance||0),company:lead?Number(company[0]?.balance||0):undefined,unread:notifications[0].n,purchases:orders[0].n,profile:profile[0]||null});
 }
 if(path==='catalog'&&method==='GET')return out(200,{items:await q`SELECT * FROM kr60_catalog WHERE active=true ORDER BY category,title`});
 if(path==='wallet/history'&&method==='GET')return out(200,{entries:await q`SELECT delta,reason,created_at FROM kr60_ledger WHERE owner_key=${key} ORDER BY created_at DESC LIMIT 100`});
 if(path==='company/history'&&method==='GET'){if(!lead)return fail();return out(200,{entries:await q`SELECT delta,reason,created_at FROM kr60_ledger WHERE owner_key='company' ORDER BY created_at DESC LIMIT 100`})}
 if(path==='wallet/grant'&&method==='POST'){
 if(!lead)return fail();const amount=Number(body.amount),target=String(body.user_id||'');if(!id(target)||!Number.isSafeInteger(amount)||amount<=0||amount>10000000)return out(400,{error:'Betrag oder Konto ungültig'});
 const u=await q`SELECT id FROM kr_users WHERE id=${target} AND active=true`;if(!u.length)return out(404,{error:'Benutzer fehlt'});
 await q`INSERT INTO kr60_wallets(owner_key) VALUES (${'user:'+target}) ON CONFLICT DO NOTHING`;
 // This is a mint, explicitly recorded as such; only Leitung may issue virtual credits.
 await q`WITH c AS (UPDATE kr60_wallets SET balance=balance+${amount} WHERE owner_key=${'user:'+target} RETURNING owner_key) INSERT INTO kr60_ledger(owner_key,delta,reason,ref) SELECT owner_key,${amount},${'Leitung: '+txt(body.reason,100)},${crypto.randomUUID()} FROM c`;
 return out(201,{ok:true});
 }
 if(path==='company/fund'&&method==='POST'){
 if(!lead)return fail();const amount=Number(body.amount);if(!Number.isSafeInteger(amount)||amount<=0||amount>100000000)return out(400,{error:'Ungültiger Betrag'});
 await q`WITH c AS (UPDATE kr60_wallets SET balance=balance+${amount} WHERE owner_key='company' RETURNING owner_key) INSERT INTO kr60_ledger(owner_key,delta,reason,ref) SELECT owner_key,${amount},'Virtuelles Firmenbudget aufgeladen',${crypto.randomUUID()} FROM c`;return out(201,{ok:true});
 }
 if(path==='wallet/send'&&method==='POST'){
 const amount=Number(body.amount),target=String(body.user_id||'');if(!id(target)||target===me.id||!Number.isSafeInteger(amount)||amount<=0||amount>10000000)return out(400,{error:'Ungültige Überweisung'});
 const u=await q`SELECT id FROM kr_users WHERE id=${target} AND active=true`;if(!u.length)return out(404,{error:'Empfänger fehlt'});
 await q`INSERT INTO kr60_wallets(owner_key) VALUES (${'user:'+target}) ON CONFLICT DO NOTHING`;
 const ok=await transfer(q,key,'user:'+target,amount,'Überweisung von '+me.username,crypto.randomUUID());return ok?out(201,{ok:true}):out(409,{error:'Zu wenig Guthaben'});
 }
 if(path==='company/send'&&method==='POST'){
 if(!lead)return fail();const amount=Number(body.amount),target=String(body.user_id||'');if(!id(target)||!Number.isSafeInteger(amount)||amount<=0||amount>10000000)return out(400,{error:'Ungültiger Betrag'});
 const u=await q`SELECT id FROM kr_users WHERE id=${target} AND active=true`;if(!u.length)return out(404,{error:'Empfänger fehlt'});
 await q`INSERT INTO kr60_wallets(owner_key) VALUES (${'user:'+target}) ON CONFLICT DO NOTHING`;
 const ok=await transfer(q,'company','user:'+target,amount,'Firmenüberweisung',crypto.randomUUID());return ok?out(201,{ok:true}):out(409,{error:'Firmenkonto nicht ausreichend gedeckt'});
 }
 if(path==='shop/buy'&&method==='POST'){
 const itemId=Number(body.item_id);if(!Number.isInteger(itemId))return out(400,{error:'Artikel ungültig'});
 const rows=await q`SELECT id,title,price FROM kr60_catalog WHERE id=${itemId} AND active=true`;if(!rows.length)return out(404,{error:'Artikel fehlt'});const p=rows[0];
 // One atomic statement, debit guarded by balance, item purchase only if debit succeeded.
 const purchased=await q`WITH debit AS (UPDATE kr60_wallets SET balance=balance-${p.price} WHERE owner_key=${key} AND balance>=${p.price} RETURNING owner_key), purchase AS (INSERT INTO kr60_orders(buyer_id,item_id,price) SELECT ${me.id},${p.id},${p.price} FROM debit RETURNING id), ledger AS (INSERT INTO kr60_ledger(owner_key,delta,reason,ref) SELECT ${key},-${p.price},${'Shop: '+p.title},id::text FROM purchase RETURNING id) SELECT id FROM purchase`;
 return purchased.length?out(201,{ok:true,order_id:purchased[0].id}):out(409,{error:'Nicht genug Guthaben'});
 }
 if(path==='shop/orders'&&method==='GET')return out(200,{orders:await q`SELECT o.id,c.title,c.category,o.price,o.created_at FROM kr60_orders o JOIN kr60_catalog c ON c.id=o.item_id WHERE o.buyer_id=${me.id} ORDER BY o.created_at DESC LIMIT 200`});
 if(path==='shop/favorite'&&method==='POST'){const itemId=Number(body.item_id);if(!Number.isInteger(itemId))return out(400,{error:'Artikel ungültig'});await q`INSERT INTO kr60_favorites(user_id,item_id) SELECT ${me.id},id FROM kr60_catalog WHERE id=${itemId} ON CONFLICT DO NOTHING`;return out(200,{ok:true})}
 if(path==='shop/favorites'&&method==='GET')return out(200,{items:await q`SELECT c.* FROM kr60_favorites f JOIN kr60_catalog c ON c.id=f.item_id WHERE f.user_id=${me.id}`});
 if(path==='cases'&&method==='POST'){
 if(me.role!=='Mandant')return fail();const name=txt(body.name,120),incident=txt(body.incident,6000),fee=Number(body.service_fee);
 if(name.length<2||incident.length<15||!Number.isSafeInteger(fee)||fee<0||fee>100000000)return out(400,{error:'Name, Beschreibung (mind. 15 Zeichen) und Vergütung erforderlich'});
 await q`INSERT INTO kr60_cases(client_id,client_name,incident,service_fee) VALUES (${me.id},${name},${incident},${fee})`;
 return out(201,{ok:true});
 }
 if(path==='cases'&&method==='GET')return out(200,{cases:staff?await q`SELECT c.*,u.username FROM kr60_cases c JOIN kr_users u ON u.id=c.client_id ORDER BY c.created_at DESC LIMIT 300`:await q`SELECT * FROM kr60_cases WHERE client_id=${me.id} ORDER BY created_at DESC LIMIT 100`});
 if(path.startsWith('cases/')&&method==='PATCH'){
 if(!staff)return fail();const cid=path.split('/')[1];if(!id(cid)||!['Eingereicht','In Prüfung','Angenommen','Abgelehnt','Abgeschlossen'].includes(body.status))return out(400,{error:'Status ungültig'});
 const rows=await q`UPDATE kr60_cases SET status=${body.status},staff_note=${txt(body.note,3000)} WHERE id=${cid} RETURNING client_id`;if(!rows.length)return out(404,{error:'Fall fehlt'});
 await q`INSERT INTO kr60_notifications(user_id,message) VALUES (${rows[0].client_id},${'Fallstatus: '+body.status})`;return out(200,{ok:true});
 }
 if(path==='payroll/config'&&method==='POST'){
 if(!lead)return fail();const uid=String(body.user_id||''),amount=Number(body.weekly_amount);if(!id(uid)||!Number.isSafeInteger(amount)||amount<0||amount>10000000)return out(400,{error:'Daten ungültig'});
 const u=await q`SELECT id FROM kr_users WHERE id=${uid} AND role IN ('Anwalt','Bürokraft')`;if(!u.length)return out(400,{error:'Nur Mitarbeiter'});
 await q`INSERT INTO kr60_payroll(user_id,weekly_amount,enabled) VALUES (${uid},${amount},${Boolean(body.enabled)}) ON CONFLICT(user_id) DO UPDATE SET weekly_amount=EXCLUDED.weekly_amount,enabled=EXCLUDED.enabled`;return out(200,{ok:true});
 }
 if(path==='payroll/config'&&method==='GET'){if(!lead)return fail();return out(200,{staff:await q`SELECT u.id,u.username,u.role,COALESCE(p.weekly_amount,0) weekly_amount,COALESCE(p.enabled,false) enabled FROM kr_users u LEFT JOIN kr60_payroll p ON p.user_id=u.id WHERE u.role IN ('Anwalt','Bürokraft') AND u.active=true ORDER BY u.username`})}
 if(path==='payroll/receipts'&&method==='GET')return out(200,{receipts:lead?await q`SELECT r.*,u.username FROM kr60_receipts r JOIN kr_users u ON u.id=r.user_id ORDER BY r.created_at DESC LIMIT 300`:await q`SELECT * FROM kr60_receipts WHERE user_id=${me.id} ORDER BY created_at DESC LIMIT 100`});
 if(path==='payroll/receipt'&&method==='POST'){
 if(!lead)return fail();const uid=String(body.user_id||''),amount=Number(body.amount),memo=txt(body.memo,500);if(!id(uid)||!Number.isSafeInteger(amount)||amount<0||!memo)return out(400,{error:'Belegangaben fehlen'});
 const r=await q`INSERT INTO kr60_receipts(user_id,amount,memo) SELECT id,${amount},${memo} FROM kr_users WHERE id=${uid} RETURNING id`;return r.length?out(201,{ok:true,id:r[0].id}):out(404,{error:'Benutzer fehlt'});
 }
 if(path==='payroll/runs'&&method==='GET'){if(!lead)return fail();return out(200,{runs:await q`SELECT p.*,u.username FROM kr60_payruns p JOIN kr_users u ON u.id=p.user_id ORDER BY p.created_at DESC LIMIT 100`})}
 if(path==='notifications'&&method==='GET')return out(200,{notifications:await q`SELECT * FROM kr60_notifications WHERE user_id=${me.id} ORDER BY created_at DESC LIMIT 100`});
 if(path==='notifications/read'&&method==='POST'){await q`UPDATE kr60_notifications SET read=true WHERE user_id=${me.id}`;return out(200,{ok:true})}
 if(path==='profile'&&method==='POST'){await q`INSERT INTO kr60_profiles(user_id,display_name,bio) VALUES (${me.id},${txt(body.display_name,100)},${txt(body.bio,1000)}) ON CONFLICT(user_id) DO UPDATE SET display_name=EXCLUDED.display_name,bio=EXCLUDED.bio`;return out(200,{ok:true})}
 if(path==='announcements'&&method==='GET')return out(200,{announcements:await q`SELECT a.title,a.body,a.created_at,u.username FROM kr60_announcements a JOIN kr_users u ON u.id=a.author_id ORDER BY a.created_at DESC LIMIT 50`});
 if(path==='announcements'&&method==='POST'){if(!lead)return fail();await q`INSERT INTO kr60_announcements(author_id,title,body) VALUES (${me.id},${txt(body.title,150)},${txt(body.body,3000)})`;return out(201,{ok:true})}
 if(path==='feedback'&&method==='POST'){if(txt(body.body,2000).length<5)return out(400,{error:'Feedback zu kurz'});await q`INSERT INTO kr60_feedback(user_id,body) VALUES (${me.id},${txt(body.body,2000)})`;return out(201,{ok:true})}
 if(path==='feedback'&&method==='GET'){if(!lead)return fail();return out(200,{feedback:await q`SELECT f.*,u.username FROM kr60_feedback f JOIN kr_users u ON u.id=f.user_id ORDER BY f.created_at DESC LIMIT 100`})}
 if(path==='directory'&&method==='GET')return out(200,{users:await q`SELECT id,username,role FROM kr_users WHERE active=true AND deleted_at IS NULL ORDER BY username LIMIT 300`});
 if(path==='stats'&&method==='GET'){if(!lead)return fail();const [users,cases,orders,payments]=await Promise.all([q`SELECT count(*)::int n FROM kr_users`,q`SELECT count(*)::int n FROM kr60_cases`,q`SELECT count(*)::int n FROM kr60_orders`,q`SELECT count(*)::int n FROM kr60_payruns`]);return out(200,{users:users[0].n,cases:cases[0].n,orders:orders[0].n,payments:payments[0].n})}
 return out(404,{error:'Funktion nicht gefunden'});
 }catch(e){console.error(e);return out(500,{error:'Serverfehler – Protokolle prüfen'})}
};
