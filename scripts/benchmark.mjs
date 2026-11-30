import { createBackend } from './backend-fixture.mjs';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
const source = process.argv[2] ? execFileSync('git', ['show', `${process.argv[2]}:google-apps-script.gs`], { encoding: 'utf8' }) : undefined;
const b = createBackend({ source });
const club = b.account('club@example.com', 'club'), student = b.account('student@example.com');
let role;
for (let i = 0; i < 240; i++) role = b.role('club@example.com', { 'Role title': `Role ${i}` });
for (let i = 0; i < 120; i++) b.seed('Applications', { 'Application ID': `app-${i}`, 'Role ID': role, 'Candidate email': 'student@example.com', 'Club email': 'club@example.com', Status: 'Accepted', 'Applied at': new Date() });
for (let i = 0; i < 200; i++) b.seed('Messages', { 'Message ID': `msg-${i}`, 'Application ID': 'app-0', 'Sender email': 'club@example.com', 'Recipient email': 'student@example.com', 'Sent at': new Date(), Body: 'Fixture message', Read: 'No' });
const output = {};
for (const [name, run] of Object.entries({ roles: () => b.get('roles_list', { query: 'role' }), dashboard: () => b.post('dashboard_data', { token: club }), conversation: () => b.post('messages_list', { token: student, application_id: 'app-0' }), notifications: () => b.post('notifications_list', { token: student }), profile_write: () => b.post('profile_save', { token: student, display_name: 'Student', availability: 'open', profile_visibility: 'private' }) })) {
  run(); b.resetMetrics(); const timings = [];
  for (let i = 0; i < 20; i++) { const start = performance.now(); const result = run(); timings.push(performance.now() - start); if (!result.ok) { output[name] = { available: false }; break; } }
  output[name] ||= { ...Object.fromEntries(Object.entries(b.metrics).map(([k,v]) => [k, v/20])), median_ms: Number(timings.sort((a,b)=>a-b)[10].toFixed(2)) };
}
console.log(JSON.stringify({ fixture: '240 roles, 120 applications, 200 messages, 2 accounts; 20 warm requests; in-memory services', results: output }, null, 2));
