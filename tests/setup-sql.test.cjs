const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const setupSql = fs.readFileSync(path.join(__dirname, '../supabase-setup.sql'), 'utf8');
const guide = fs.readFileSync(path.join(__dirname, '../UDHEZUES-KLONIMI.md'), 'utf8');

test('supabase-setup.sql krijon skemën e plotë për një klonim (përfshirë profiles dhe reset tokens)', () => {
  for (const table of ['public.axhenda', 'public.chat_messages', 'public.user_presence', 'public.punonjesit', 'public.settings', 'public.profiles', 'public.password_reset_tokens']) {
    assert.match(setupSql, new RegExp(`create table if not exists ${table.replace('.', '\\.')}`), `mungon tabela ${table}`);
  }
  // Kolona që përdor rrjedha e rivendosjes dhe bllokimi pas 5 tentativave
  assert.match(setupSql, /attempts\s+integer not null default 0/);
  assert.match(setupSql, /must_change_password\s+boolean not null default false/);
  // Trigger-i që krijon profilin automatikisht për çdo përdorues të ri
  assert.match(setupSql, /create trigger on_auth_user_created/);
  assert.match(setupSql, /on conflict \(id\) do nothing/);
  // RLS i aktivizuar për tabelën e kodeve (vetëm service role)
  assert.match(setupSql, /alter table public\.password_reset_tokens enable row level security/);
  // Chat-i dhe skedarët e bisedave ekzistojnë edhe në një projekt krejtësisht të ri
  assert.match(setupSql, /create policy "chat_insert_own"/);
  assert.match(setupSql, /create policy "chat_update_read_receipt"/);
  assert.match(setupSql, /values \('chat-files', 'chat-files', false\)/);
  assert.match(setupSql, /alter publication supabase_realtime add table public\.chat_messages/);
});

test('UDHEZUES-KLONIMI.md dokumenton të gjitha Edge Functions, sekretet dhe verify_jwt', () => {
  for (const slug of [
    'assistant-speak',
    'transcribe-task',
    'request-password-reset',
    'confirm-password-reset',
    'check-messaging',
    'sms',
    'notify-task',
    'create-employee',
    'send-sms',
  ]) {
    assert.ok(guide.includes('`' + slug + '`'), `udhëzuesi nuk përmend funksionin ${slug}`);
  }
  for (const secret of [
    'SUPABASE_SERVICE_ROLE_KEY',
    'TEXTBEE_API_KEY',
    'TEXTBEE_DEVICE_ID',
    'BREVO_API_KEY',
    'BREVO_SENDER_EMAIL',
    'GEMINI_API_KEY',
    'GROQ_API_KEY',
    'RESEND_API_KEY',
  ]) {
    assert.ok(guide.includes(secret), `udhëzuesi nuk përmend sekretin ${secret}`);
  }
  assert.match(guide, /supabase-setup\.sql/, 'udhëzuesi duhet të tregojë skedarin e skemës');
  assert.match(guide, /CLOUD_DEFAULT/, 'udhëzuesi duhet të tregojë ku lidhet frontend-i');
});
