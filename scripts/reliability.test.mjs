import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackend } from './backend-fixture.mjs';
test('Signups migration is additive, repeatable and preserves custom/unnamed columns and formulas', () => {
  const b = createBackend(); const s = b.context.appSheet('Signups', ['Email', 'Source', 'Custom']);
  s.cells.push(['person@example.com', 'old', '=SUM(1,2)', 'unnamed value']);
  b.context.ensureHeaders(s); const first = structuredClone(s.cells); b.context.ensureHeaders(s);
  assert.deepEqual(s.cells, first); assert.deepEqual(s.cells[1], ['person@example.com', 'old', '=SUM(1,2)', 'unnamed value']);
  const col = b.context.getHeaderColumnMap(s); assert.equal(col.Email, 1); assert.ok(col.Status > 4);
  b.context.appendStatusRow(s, {}, 'other@example.com', 'waitlist', '', 'pending');
  assert.equal(s.cells[2][0], 'other@example.com'); assert.equal(s.cells[2][col.Status - 1], 'pending');
});
test('duplicate headers fail before writing and wide schemas grow safely', () => {
  const b = createBackend(); const s = b.context.appSheet('Custom', Array.from({length:30},(_,i)=>'C'+i));
  assert.ok(s.maxColumns >= 30); s.cells[0][1] = 'C0'; const before = structuredClone(s.cells);
  assert.throws(()=>b.context.appSheet('Custom',['New']), /Duplicate/); assert.deepEqual(s.cells,before);
});
test('batched updates preserve custom formulas and lock contention performs no writes', () => {
  const b = createBackend(); const token=b.account('a@example.com'); const s=b.sheets.get('Accounts');
  s.cells[0].push('Formula'); s.cells[1].push('=SUM(1,2)');
  b.post('profile_save',{token,display_name:'A',availability:'open',profile_visibility:'private'});
  assert.equal(s.cells[1].at(-1),'=SUM(1,2)');
  b.resetMetrics(); b.holdLock(true); assert.equal(b.post('account_signout',{token}).ok,false); assert.equal(b.metrics.writes,0); b.holdLock(false);
});
test('recovery validates relationships, revokes every session, preserves formulas and honors the external deletion ledger',()=>{
  const b=createBackend();const token=b.account('deleted@example.com');b.account('kept@example.com');b.role('deleted@example.com');
  const snapshot=Object.fromEntries([...b.sheets].map(([name,s])=>[name,structuredClone(s.cells)]));
  snapshot.Accounts[0].push('Custom');snapshot.Accounts[2].push('=SUM(1,2)');
  b.properties.set(b.context.appDeletionKey('deleted@example.com'),new Date(b.now()+1).toISOString());
  const plan=b.context.appRecoveryPlan(snapshot);
  assert.equal(plan.changes.deleted_accounts,1);assert.equal(plan.changes.revoked_sessions,1);
  const data=JSON.stringify(plan.tables);assert.equal(data.includes('deleted@example.com'),false);assert.ok(data.includes('=SUM(1,2)'));
  assert.equal(b.post('session_profile',{token}).ok,false);
  const restored=createBackend();for(const [name,cells]of Object.entries(plan.tables)){const sheet=restored.context.appSheet(name,cells[0]);sheet.cells=structuredClone(cells);}
  assert.equal(restored.get('roles_list').total,0);assert.equal(restored.post('session_profile',{token}).ok,false);
  const broken=structuredClone(snapshot);broken.Applications=[['Application ID','Role ID','Candidate email','Club email'],['bad','missing','a','b']];assert.throws(()=>b.context.appRecoveryPlan(broken),/without its role/);
  const twice=b.context.appRecoveryPlan(plan.tables);assert.deepEqual(JSON.parse(JSON.stringify(twice.tables)),JSON.parse(JSON.stringify(plan.tables)));
});
test('interest-list duplicates, exhausted quota and failed writes do not duplicate rows or send mail',()=>{
  const b=createBackend();b.context.appSheet('Signups',['Email','Source','Custom']);b.setQuota(0);
  const p={email:'waitlist@example.com',intent:'waitlist'};
  const first=b.post('waitlist',p);assert.equal(first.ok,true);assert.equal(first.email_sent,false);assert.equal(b.emails.length,0);
  assert.equal(b.post('waitlist',p).duplicate,true);assert.equal(b.context.appRows(b.sheets.get('Signups')).length,1);
  b.failWrite();assert.equal(b.post('waitlist',{...p,email:'other@example.com'}).ok,false);assert.equal(b.locks().locked,false);
});
