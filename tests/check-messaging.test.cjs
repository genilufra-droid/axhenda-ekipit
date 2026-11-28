const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');

const loadTs = (slug) =>
  stripTypeScriptTypes(
    fs.readFileSync(path.join(__dirname, '../supabase/functions/' + slug + '/index.ts'), 'utf8'),
  );

const jsonRes = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

function harness({ env = {}, onFetch = null } = {}) {
  const calls = [];
  const vars = {
    SUPABASE_URL: 'https://ruwxxypntyhxdwegkmkl.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret',
    ...env,
  };

  const fetchMock = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (onFetch) return onFetch(String(url), options);
    return jsonRes({ ok: true });
  };

  let handler;
  const sandbox = {
    Deno: { env: { get: (k) => vars[k] }, serve: (fn) => { handler = fn; } },
    fetch: fetchMock,
    Request,
    Response,
    URL,
    JSON,
    String,
    Number,
    Boolean,
    Array,
    Object,
    Date,
    Math,
    Promise,
    AbortSignal,
    console: { error() {}, log() {}, warn() {} },
  };
  vm.runInNewContext(loadTs('check-messaging'), sandbox);
  return { handler, calls };
}

const getReq = (qs = '') =>
  new Request('https://x.supabase.co/functions/v1/check-messaging' + qs, { method: 'GET' });

test('check-messaging masks secrets and reports missing TextBee configuration', async () => {
  const h = harness();
  const res = await h.handler(getReq());
  assert.equal(res.status, 200);
  const report = await res.json();

  // Nuk zbulon asnjë sekret real
  const raw = JSON.stringify(report);
  assert.ok(!raw.includes('service-role-secret'), 'service role key must never be leaked');
  assert.match(report.sekretet_baze.SUPABASE_SERVICE_ROLE_KEY, /ekziston/);
  assert.match(report.sms_textbee.TEXTBEE_API_KEY, /MUNGON/);

  assert.ok(Array.isArray(report.perfundimi) && report.perfundimi.length, 'must always return a verdict list');
  assert.ok(
    report.perfundimi.some((line) => /TEXTBEE_API_KEY/.test(line)),
    'verdict must name the missing secret: ' + JSON.stringify(report.perfundimi),
  );
  assert.ok(report.perfundimi.some((line) => /BREVO_API_KEY|RESEND_API_KEY/.test(line)));
});

test('check-messaging detects offline TextBee gateway and device-id mismatch', async () => {
  const h = harness({
    env: { TEXTBEE_API_KEY: 'tb-key', TEXTBEE_DEVICE_ID: 'device-in-supabase' },
    onFetch: (url) => {
      if (url.includes('/gateway/devices')) {
        return jsonRes({ data: [{ _id: 'real-device-id', status: 'offline', model: 'SM-A10' }] });
      }
      return jsonRes({ ok: true });
    },
  });
  const report = await (await h.handler(getReq())).json();

  assert.equal(report.sms_textbee.devicesFound, 1);
  assert.equal(report.sms_textbee.activeDevice.status, 'offline');
  assert.ok(report.perfundimi.some((l) => /NUK përputhet/.test(l)), 'must flag device id mismatch');
  assert.ok(report.perfundimi.some((l) => /ONLINE/i.test(l)), 'must flag offline gateway');
});

test('check-messaging treats a fresh lastSeen heartbeat as ONLINE even when TextBee omits status', async () => {
  const h = harness({
    env: { TEXTBEE_API_KEY: 'tb-key', TEXTBEE_DEVICE_ID: 'dev-fresh' },
    onFetch: (url) =>
      url.includes('/gateway/devices')
        ? jsonRes({ data: [{ _id: 'dev-fresh', status: '', lastSeen: new Date(Date.now() - 4 * 60000).toISOString(), model: 'SM-A165F' }] })
        : jsonRes({ ok: true }),
  });
  const report = await (await h.handler(getReq())).json();

  assert.equal(report.sms_textbee.activeDevice.online, true);
  assert.equal(report.sms_textbee.activeDevice.heartbeatMinutesAgo, 4);
  assert.ok(
    report.perfundimi.some((l) => /gateway-i është ONLINE/.test(l)),
    'fresh heartbeat must not be reported as offline: ' + JSON.stringify(report.perfundimi),
  );
});

test('check-messaging reports a stale heartbeat as not online with minutes elapsed', async () => {
  const h = harness({
    env: { TEXTBEE_API_KEY: 'tb-key', TEXTBEE_DEVICE_ID: 'dev-old' },
    onFetch: (url) =>
      url.includes('/gateway/devices')
        ? jsonRes({ data: [{ _id: 'dev-old', lastSeen: new Date(Date.now() - 120 * 60000).toISOString() }] })
        : jsonRes({ ok: true }),
  });
  const report = await (await h.handler(getReq())).json();

  assert.equal(report.sms_textbee.activeDevice.online, false);
  assert.equal(report.sms_textbee.activeDevice.heartbeatMinutesAgo, 120);
  assert.ok(report.perfundimi.some((l) => /para 120 minutash/.test(l)));
});

test('check-messaging flags unverified Brevo sender and offers the verified one', async () => {
  const h = harness({
    env: { BREVO_API_KEY: 'brevo-key', BREVO_SENDER_EMAIL: 'biobes89@gmail.com' },
    onFetch: (url) => {
      if (url.includes('/v3/account')) return jsonRes({ email: 'owner@gmail.com', plan: [{ type: 'prepaid', credits: 100 }] });
      if (url.includes('/v3/senders')) {
        return jsonRes({ senders: [{ email: 'noreply@axhenda.al', name: 'Axhenda', active: true }] });
      }
      return jsonRes({ ok: true });
    },
  });
  const report = await (await h.handler(getReq())).json();

  assert.deepEqual(report.email_brevo.verifiedSenders, [{ email: 'noreply@axhenda.al', name: 'Axhenda', active: true }]);
  assert.ok(
    report.perfundimi.some((l) => /NUK është i verifikuar/.test(l) && /noreply@axhenda\.al/.test(l)),
    'must explain the unverified sender and suggest the verified one: ' + JSON.stringify(report.perfundimi),
  );
});

test('check-messaging explains Resend free-tier limit when no domain is verified', async () => {
  const h = harness({
    env: { RESEND_API_KEY: 'resend-key' },
    onFetch: (url) => (url.includes('/domains') ? jsonRes({ data: [] }) : jsonRes({ ok: true })),
  });
  const report = await (await h.handler(getReq())).json();

  assert.deepEqual(report.email_resend.domains, []);
  assert.ok(
    report.perfundimi.some((l) => /domain të verifikuar/i.test(l)),
    'must tell the user Resend needs a verified domain',
  );
});

test('check-messaging performs opt-in live SMS test with normalized Albanian number', async () => {
  const h = harness({
    env: { TEXTBEE_API_KEY: 'tb-key', TEXTBEE_DEVICE_ID: 'dev-1' },
    onFetch: (url, opts) => {
      if (url.includes('/send-sms')) return jsonRes({ ok: true, data: { _id: 'sms-1' } });
      if (url.includes('/gateway/devices')) return jsonRes({ data: [{ _id: 'dev-1', status: 'online' }] });
      return jsonRes({ ok: true });
    },
  });
  const report = await (await h.handler(getReq('?test_sms=0694045441'))).json();

  assert.equal(report.test_sms.to, '+355694045441');
  assert.equal(report.test_sms.status, 200);
  const sent = h.calls.find((c) => c.url.includes('/send-sms'));
  assert.deepEqual(JSON.parse(sent.options.body).recipients, ['+355694045441']);
  assert.ok(report.perfundimi.some((l) => /SMS test u pranua/.test(l)));
});
