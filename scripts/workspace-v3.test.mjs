import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackend } from './backend-fixture.mjs';
export function fixture() {
  const b = createBackend(), club = b.account('club@example.com','club'), student=b.account('student@example.com'), other=b.account('other@example.com');
  const role=b.role('club@example.com');
  b.post('application_create',{token:student,role_id:role,request_id:'application-1'});
  const application=b.post('applications_list',{token:student}).applications[0].application_id;
  return {b,club,student,other,role,application};
}
test('notifications are recipient-scoped, decisions persist once, and retries do not duplicate',()=>{
  const {b,club,student,other,role,application}=fixture();
  const first=b.post('notifications_list',{token:club}); assert.equal(first.unread,1);
  assert.equal(b.post('notifications_read',{token:other,notification_id:first.notifications[0].notification_id}).ok,false);
  assert.equal(b.post('application_create',{token:student,role_id:role,request_id:'application-1'}).ok,true);
  for(const status of ['Shortlisted','Shortlisted','Accepted']) assert.equal(b.post('application_status_update',{token:club,application_id:application,status}).ok,true);
  assert.equal(b.post('notifications_list',{token:student}).unread,2);
  assert.equal(b.post('application_open',{token:other,application_id:application}).ok,false);
  b.post('application_open',{token:student,application_id:application}); assert.equal(b.post('notifications_list',{token:student}).unread,0);
  assert.equal(b.post('notifications_list',{token:club}).total,1);
});
test('messages become read only on explicit recipient acknowledgement of displayed messages',()=>{
  const {b,club,student,other,application}=fixture();
  b.post('application_status_update',{token:club,application_id:application,status:'Accepted'});
  for(let i=0;i<2;i++) b.post('message_send',{token:club,application_id:application,body:'Private text',request_id:'message-001'});
  const messages=b.post('messages_list',{token:student,application_id:application}); assert.equal(messages.total,1);
  const id=messages.messages[0].message_id;
  assert.equal(b.context.appRows(b.sheets.get('Messages'))[0].Read,'No');
  b.post('notifications_read',{token:student,all:'yes'}); assert.equal(b.context.appRows(b.sheets.get('Messages'))[0].Read,'No');
  assert.equal(b.post('messages_read',{token:other,application_id:application,message_ids:id}).ok,false);
  b.post('messages_read',{token:club,application_id:application,message_ids:id}); assert.equal(b.context.appRows(b.sheets.get('Messages'))[0].Read,'No');
  b.post('messages_read',{token:student,application_id:application,message_ids:id}); assert.equal(b.context.appRows(b.sheets.get('Messages'))[0].Read,'Yes');
  assert.equal(JSON.stringify(b.post('notifications_list',{token:student})).includes('Private text'),false);
});
test('saved roles persist privately and unavailable roles reveal only saved historical labels',()=>{
  const {b,club,student,other,role}=fixture();
  for(let i=0;i<2;i++) assert.equal(b.post('saved_role_set',{token:student,role_id:role,saved:'yes'}).ok,true);
  assert.equal(b.post('saved_roles_list',{token:student}).total,1); assert.equal(b.post('saved_roles_list',{token:other}).total,0);
  b.post('role_status_update',{token:club,role_id:role,status:'Closed'});
  const saved=b.post('saved_roles_list',{token:student}).roles[0]; assert.equal(saved.available,false); assert.equal('description' in saved,false);
  assert.equal(b.get('role_detail',{role_id:role}).ok,false); assert.equal(b.post('saved_role_set',{token:other,role_id:role,saved:'yes'}).ok,false);
  b.post('saved_role_set',{token:student,role_id:role,saved:'no'}); assert.equal(b.post('saved_roles_list',{token:student}).total,0);
});
test('combined filters precede pagination, preserve unknown legacy values, and sort deadlines',()=>{
  const b=createBackend();
  for(let i=0;i<30;i++) b.role('club@example.com',{'Work arrangement':'remote','Hours per week':i%2?4:12,Deadline:i%2?'2099-01-02':'2099-01-01'});
  b.role('club@example.com',{Location:'Remote',Commitment:'2 hours'});
  const result=b.get('roles_list',{work_arrangement:'remote',max_hours:'5',deadline_before:'2099-01-03',category:'Creative',query:'Developer',sort:'closing'});
  assert.equal(result.total,15); assert.equal(result.pages,2); assert.equal(result.roles.length,12);
  assert.equal(b.get('roles_list',{work_arrangement:'remote',max_hours:'5',page:2}).roles.length,3);
  assert.equal(b.get('roles_list',{max_hours:'garbage'}).ok,false);
  assert.equal(b.get('roles_list',{sort:'closing'}).roles[0].deadline,'2099-01-01');
});
test('failed message writes are retryable with one durable message and notification',()=>{
  const {b,club,student,application}=fixture(); b.post('application_status_update',{token:club,application_id:application,status:'Accepted'});
  b.post('messages_list',{token:student,application_id:application});
  const p={token:club,application_id:application,body:'Retry safely',request_id:'message-retry'};
  b.failWrite(); assert.equal(b.post('message_send',p).ok,false); assert.equal(b.post('message_send',p).ok,true); assert.equal(b.post('message_send',p).ok,true);
  assert.equal(b.post('messages_list',{token:student,application_id:application}).total,1);
  assert.equal(b.post('notifications_list',{token:student}).notifications.filter(n=>n.kind==='message').length,1);
});

test('export allowlist excludes secrets, other profiles, message bodies and moderation records',()=>{
  const {b,club,student,other,application}=fixture();b.post('application_status_update',{token:club,application_id:application,status:'Accepted'});
  b.post('message_send',{token:club,application_id:application,body:'Third-party private text'});b.post('message_send',{token:student,application_id:application,body:'My own message'});
  const data=b.post('account_export',{token:student}).data,text=JSON.stringify(data);
  assert.ok(text.includes('My own message'));for(const secret of ['Third-party private text','club@example.com','Session token','Verification code',student,club])assert.equal(text.includes(secret),false);
  assert.equal(b.post('account_export',{token:other}).data.applications.length,0);assert.equal(b.post('account_export',{}).ok,false);
});
function deletionCode(b,token){assert.equal(b.post('account_delete_start',{token}).ok,true);return b.emails.at(-1).body.match(/code is (\d{6})/)[1];}
test('deletion requires scoped fresh code, explicit confirmation, valid session and only erases the owner',()=>{
  const {b,club,student,other,application}=fixture(); b.post('application_status_update',{token:club,application_id:application,status:'Accepted'});
  b.post('message_send',{token:student,application_id:application,body:'Remove my text'});
  const code=deletionCode(b,student);
  assert.equal(b.post('account_verify',{email:'student@example.com',code}).ok,false);
  assert.equal(b.post('account_delete',{token:other,code,confirm:'DELETE'}).ok,false);
  assert.equal(b.post('account_delete',{token:student,code,confirm:'no'}).ok,false);
  assert.equal(b.post('account_delete',{token:student,code,confirm:'DELETE'}).deleted,true);
  assert.equal(b.post('session_profile',{token:student}).ok,false);
  const msgs=b.post('messages_list',{token:club,application_id:application});assert.equal(msgs.ok,true);assert.equal(msgs.can_send,false);assert.equal(msgs.messages[0].body,'[Message removed by account deletion]');
  assert.equal(JSON.stringify([...b.sheets.values()].map(s=>s.cells)).includes('student@example.com'),false);
  assert.equal(b.post('applications_list',{token:club}).applications[0].candidate_name,'Deleted account');
  assert.equal(b.post('session_profile',{token:other}).ok,true);
});
test('deletion expiry, failed attempts, quota and interrupted erasure fail safely and resume',()=>{
  let f=fixture();let code=deletionCode(f.b,f.student);f.b.advance(11*60000);assert.equal(f.b.post('account_delete',{token:f.student,code,confirm:'DELETE'}).ok,false);
  f=fixture();code=deletionCode(f.b,f.student);for(let i=0;i<5;i++)f.b.post('account_delete',{token:f.student,code:'000000',confirm:'DELETE'});assert.equal(f.b.post('account_delete',{token:f.student,code,confirm:'DELETE'}).ok,false);
  f=fixture();f.b.setQuota(1);assert.equal(f.b.post('account_delete_start',{token:f.student}).ok,false);assert.equal(f.b.emails.length,0);
  f.b.setQuota(20);code=deletionCode(f.b,f.student);f.b.failWrite();assert.equal(f.b.post('account_delete',{token:f.student,code,confirm:'DELETE'}).ok,false);
  assert.equal(f.b.post('session_profile',{token:f.student}).ok,false);assert.equal(f.b.post('account_start',{email:'student@example.com'}).ok,false);
  assert.equal(JSON.parse(f.b.context.resumeAccountDeletions().getContent()).completed,1);
  assert.equal(JSON.stringify([...f.b.sheets.values()].map(s=>s.cells)).includes('student@example.com'),false);
});
test('club deletion closes and anonymizes roles and removes historical saved labels',()=>{
  const {b,club,student,role}=fixture();b.post('saved_role_set',{token:student,role_id:role,saved:'yes'});
  const code=deletionCode(b,club);assert.equal(b.post('account_delete',{token:club,code,confirm:'DELETE'}).ok,true);
  assert.equal(b.get('roles_list').total,0);const saved=b.post('saved_roles_list',{token:student}).roles[0];assert.equal(saved.title,'Removed role');assert.equal(saved.available,false);
});
test('block restrictions apply in both directions and across conversations while history remains accessible',()=>{
  const {b,club,student,other,application}=fixture();b.post('application_status_update',{token:club,application_id:application,status:'Accepted'});
  assert.equal(b.post('block_set',{token:other,application_id:application,blocked:'yes'}).ok,false);
  assert.equal(b.post('block_set',{token:student,application_id:application,blocked:'yes'}).ok,true);
  for(const token of [club,student])assert.equal(b.post('message_send',{token,application_id:application,body:'Blocked'}).ok,false);
  assert.equal(b.post('messages_list',{token:club,application_id:application}).ok,true);
  assert.equal(b.post('blocks_list',{token:student}).total,1);assert.equal(b.post('blocks_list',{token:club}).total,0);
  b.post('block_set',{token:student,application_id:application,blocked:'no'});assert.equal(b.post('message_send',{token:club,application_id:application,body:'Allowed'}).ok,true);
});
test('reports deduplicate, validate authorized targets, and moderation is server-owned and reversible',()=>{
  const {b,club,student,other,role,application}=fixture();const operator=b.account('clubyclub.ops@gmail.com');
  assert.equal(b.post('report_create',{token:student,type:'message',target_id:'unknown',reason:'spam'}).ok,false);
  for(let i=0;i<2;i++)assert.equal(b.post('report_create',{token:student,type:'role',target_id:role,reason:'misleading',details:'Review the listing.'}).ok,true);
  assert.equal(b.post('moderation_list',{token:student,operator:true}).ok,false);
  const reports=b.post('moderation_list',{token:operator});assert.equal(reports.total,1);const report_id=reports.reports[0].report_id;
  assert.equal(b.post('moderation_action',{token:other,report_id,decision:'hide',note:'Invalid',request_id:'invalid-001'}).ok,false);
  for(const [decision,expected] of [['hide',0],['restore',1],['restrict',0],['unrestrict',1]]){
    const p={token:operator,report_id,decision,note:'Reviewed fixture evidence',request_id:'action-'+decision};
    assert.equal(b.post('moderation_action',p).ok,true);assert.equal(b.post('moderation_action',p).ok,true);assert.equal(b.get('roles_list').total,expected);
    if(decision==='hide')assert.equal(b.post('application_create',{token:other,role_id:role}).ok,false);
    if(decision==='restrict'){assert.equal(b.post('role_status_update',{token:club,role_id:role,status:'Open'}).ok,false);assert.equal(b.post('account_export',{token:club}).ok,true);}
  }
  assert.equal(b.context.appRows(b.sheets.get('ModerationAudit')).length,4);
  assert.equal(b.post('applications_list',{token:student}).total,1);
});
test('regular accounts cannot call any protected endpoints anonymously',()=>{
  const {b}=fixture();for(const action of ['notifications_list','notifications_read','application_open','messages_read','saved_role_set','saved_roles_list','saved_status','account_export','account_delete_start','account_delete','block_set','blocks_list','report_create','moderation_list','moderation_action'])assert.equal(b.post(action,{}).ok,false,action);
});
