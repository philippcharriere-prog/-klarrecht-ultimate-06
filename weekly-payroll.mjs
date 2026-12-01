import {neon} from '@neondatabase/serverless';
import {init} from './v6.mjs';
// Netlify scheduled function. Monday UTC; week uses ISO year/week via PostgreSQL.
export const handler=async()=>{
 if(!process.env.DATABASE_URL)return {statusCode:503,body:'DATABASE_URL missing'};
 const q=neon(process.env.DATABASE_URL);await init(q);
 const staff=await q`SELECT p.user_id,p.weekly_amount,u.username,to_char(now() AT TIME ZONE 'Europe/Berlin','IYYY-"W"IW') AS week FROM kr60_payroll p JOIN kr_users u ON u.id=p.user_id WHERE p.enabled=true AND p.weekly_amount>0 AND u.active=true AND u.deleted_at IS NULL AND u.role IN ('Anwalt','Bürokraft')`;
 let paid=0,skipped=0;
 for(const s of staff){
  await q`INSERT INTO kr60_wallets(owner_key) VALUES (${'user:'+s.user_id}) ON CONFLICT DO NOTHING`;
  // Single statement: unique weekly payment, company debit, employee credit, ledger, receipt, notification.
  const r=await q`WITH newrun AS (INSERT INTO kr60_payruns(user_id,week,amount) SELECT ${s.user_id},${s.week},${s.weekly_amount} WHERE (SELECT balance FROM kr60_wallets WHERE owner_key='company')>=${s.weekly_amount} ON CONFLICT(user_id,week) DO NOTHING RETURNING id), debit AS (UPDATE kr60_wallets SET balance=balance-${s.weekly_amount} WHERE owner_key='company' AND balance>=${s.weekly_amount} AND EXISTS(SELECT 1 FROM newrun) RETURNING owner_key), credit AS (UPDATE kr60_wallets SET balance=balance+${s.weekly_amount} WHERE owner_key=${'user:'+s.user_id} AND EXISTS(SELECT 1 FROM debit) RETURNING owner_key), l1 AS (INSERT INTO kr60_ledger(owner_key,delta,reason,ref) SELECT 'company',-${s.weekly_amount},${'Wochenlohn '+s.week},${'pay:'+s.user_id+':'+s.week+':out'} FROM debit WHERE EXISTS(SELECT 1 FROM credit) RETURNING id), l2 AS (INSERT INTO kr60_ledger(owner_key,delta,reason,ref) SELECT ${'user:'+s.user_id},${s.weekly_amount},${'Wochenlohn '+s.week},${'pay:'+s.user_id+':'+s.week+':in'} FROM credit WHERE EXISTS(SELECT 1 FROM l1) RETURNING id), receipt AS (INSERT INTO kr60_receipts(user_id,amount,memo,week) SELECT ${s.user_id},${s.weekly_amount},'Automatische virtuelle Wochenvergütung',${s.week} FROM l2 RETURNING id), notice AS (INSERT INTO kr60_notifications(user_id,message) SELECT ${s.user_id},${'Deine virtuelle Wochenvergütung ('+s.week+') wurde überwiesen: '+s.weekly_amount+' Credits.'} FROM receipt RETURNING id) SELECT count(*)::int AS n FROM notice`;
  if(r[0].n)paid++;else skipped++;
 }
 return {statusCode:200,body:JSON.stringify({paid,skipped})};
};
