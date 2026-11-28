// Axhenda — DIAGNOSTIKË (vetëm lexim) për SMS (TextBee) dhe Email (Brevo / Resend).
// Hape në shfletues: https://<project-ref>.supabase.co/functions/v1/check-messaging
// Test real (opsional): ...check-messaging?test_sms=+35569xxxxxxx  ose  ?test_email=ti@gmail.com
// Kjo funksion NUK ndryshon asgjë në databazë dhe NUK shfaq sekretet (vetëm 3 shenjat e fundit).

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' },
  });

const env = (name: string): string => (Deno.env.get(name) || '').trim();

// Tregon nëse sekreti ekziston, pa e zbuluar vlerën.
function maskSecret(value: string): string {
  if (!value) return '❌ MUNGON';
  return `✅ ekziston (${value.length} shenja, fundi: …${value.slice(-3)})`;
}

async function probe(url: string, init: RequestInit = {}) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
    const text = await res.text();
    let parsed: any = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    return { status: res.status, ok: res.ok, text: text.slice(0, 600), json: parsed };
  } catch (error) {
    return { status: 0, ok: false, text: String(error).slice(0, 300), json: null };
  }
}

function normalizePhone(raw: unknown): string {
  let s = String(raw ?? '').trim().replace(/[\s\-().]/g, '');
  if (!s) return '';
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (s.startsWith('+')) {
    const digits = s.slice(1).replace(/\D/g, '');
    return digits.length >= 8 ? '+' + digits : '';
  }
  const digits = s.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('355') && digits.length >= 11) return '+' + digits;
  if (digits.startsWith('0') && digits.length >= 9) return '+355' + digits.slice(1);
  if (/^[67]\d{7,8}$/.test(digits)) return '+355' + digits;
  return digits.length >= 8 ? '+' + digits : '';
}

async function checkTextBee(verdict: string[]) {
  const apiKey = env('TEXTBEE_API_KEY');
  const deviceId = env('TEXTBEE_DEVICE_ID');
  const out: Record<string, unknown> = {
    TEXTBEE_API_KEY: maskSecret(apiKey),
    TEXTBEE_DEVICE_ID: deviceId ? `✅ "${deviceId}"` : '❌ MUNGON',
  };

  if (!apiKey) {
    verdict.push('SMS: mungon sekreti TEXTBEE_API_KEY → Supabase → Edge Functions → Secrets (merr key-in te textbee.dev → API Keys).');
    return out;
  }
  if (!deviceId) {
    verdict.push('SMS: mungon sekreti TEXTBEE_DEVICE_ID → kopjoje te textbee.dev → Gateway → Device ID.');
  }

  // Lista e pajisjeve (gateway) në llogarinë TextBee
  const list = await probe('https://api.textbee.dev/api/v1/gateway/devices', {
    headers: { 'x-api-key': apiKey, Accept: 'application/json' },
  });
  out.devicesApiStatus = list.status;

  if (list.status === 401 || list.status === 403) {
    verdict.push(`SMS: TEXTBEE_API_KEY është i pavlefshëm ose i skaduar (HTTP ${list.status}). Gjenero një key të ri te textbee.dev → API Keys dhe zëvendësoje sekretin.`);
    out.devicesApiError = list.text;
    return out;
  }
  if (!list.ok) {
    verdict.push(`SMS: TextBee API nuk u përgjigj (HTTP ${list.status}). Provo sërish pas pak ose kontrollo internetin e telefonit-gateway.`);
    out.devicesApiError = list.text;
    return out;
  }

  const devices: any[] = Array.isArray(list.json?.data) ? list.json.data : [];
  out.devicesFound = devices.length;
  out.devices = devices.map((d: any) => ({
    _id: String(d?._id || d?.id || ''),
    status: d?.status ?? 'e panjohur',
    lastSeen: d?.lastSeen || d?.updatedAt || '',
    brand: d?.brand || '',
    model: d?.model || '',
  }));

  if (!devices.length) {
    verdict.push('SMS: nuk ka asnjë pajisje (gateway) të regjistruar te TextBee → instalo aplikacionin TextBee në një telefon Android me SIM, hape dhe bëj login me të njëjtën llogari.');
    return out;
  }

  const target = devices.find((d: any) => String(d?._id || d?.id || '') === deviceId) || devices[0];
  const targetId = String(target?._id || target?.id || '');
  const targetStatus = String(target?.status ?? '');
  // TextBee ndonjëherë nuk kthen fushën "status"; atëherë gjykojmë nga "lastSeen" (heartbeat).
  const lastSeenRaw = String(target?.lastSeen || target?.updatedAt || '');
  const lastSeenMs = lastSeenRaw ? Date.parse(lastSeenRaw) : 0;
  const minutesAgo = lastSeenMs ? Math.max(0, Math.round((Date.now() - lastSeenMs) / 60000)) : -1;
  const onlineByHeartbeat = lastSeenMs > 0 && Date.now() - lastSeenMs <= 15 * 60000;
  const online = /online/i.test(targetStatus) || (targetStatus === '' && onlineByHeartbeat);
  out.activeDevice = {
    id: targetId,
    status: targetStatus || (online ? 'online (nga lastSeen)' : 'offline'),
    model: target?.model || target?.brand || '',
    lastSeen: lastSeenRaw,
    heartbeatMinutesAgo: minutesAgo,
    online,
  };

  if (deviceId && deviceId !== targetId) {
    verdict.push(`SMS: TEXTBEE_DEVICE_ID në Supabase ("${deviceId}") NUK përputhet me pajisjen reale ("${targetId}") → zëvendësoje sekretin me id-në e saktë.`);
  }
  if (online) {
    verdict.push(
      minutesAgo >= 0
        ? `SMS: gateway-i është ONLINE ✅ (telefoni u pa para ${minutesAgo} min) — nëse SMS prapë nuk shkon, problemi është te SIM/krediti ose te lejet e SMS në telefon.`
        : 'SMS: gateway-i është ONLINE ✅ — nëse SMS prapë nuk shkon, problemi është te SIM/krediti ose te numri i marrësit.',
    );
  } else if (minutesAgo >= 0) {
    verdict.push(`SMS: telefoni-gateway nuk raportohet online — u pa për herë të fundit para ${minutesAgo} minutash. Hap aplikacionin TextBee në telefon, lidhu me internet, jepi leje SMS dhe çaktivizo "battery optimization" për të.`);
  } else {
    verdict.push(`SMS: telefoni-gateway është "${targetStatus || 'i panjohur'}" — duhet ONLINE. Hap aplikacionin TextBee në telefon, lidhu me internet, jepi leje SMS dhe lëre të hapur.`);
  }
  return out;
}

async function checkBrevo(verdict: string[]) {
  const apiKey = env('BREVO_API_KEY');
  const sender = env('BREVO_SENDER_EMAIL');
  const out: Record<string, unknown> = {
    BREVO_API_KEY: maskSecret(apiKey),
    BREVO_SENDER_EMAIL: sender ? `✅ "${sender}"` : '⚠️ e pavendosur (përdoret "biobes89@gmail.com" si parazgjedhje)',
  };

  if (!apiKey) {
    verdict.push('Email/Brevo: mungon BREVO_API_KEY (nuk është problem nëse përdor Resend).');
    return out;
  }

  const account = await probe('https://api.brevo.com/v3/account', {
    headers: { 'api-key': apiKey, Accept: 'application/json' },
  });
  out.accountStatus = account.status;
  if (account.status === 401 || account.status === 403) {
    verdict.push(`Email/Brevo: API key i pavlefshëm ose i bllokuar (HTTP ${account.status}). Kontrollo te Brevo → SMTP & API → API keys (v3).`);
    out.accountError = account.text;
    return out;
  }
  if (account.ok) {
    out.accountEmail = account.json?.email || '';
    out.credits = Array.isArray(account.json?.plan) ? account.json.plan.map((p: any) => `${p.type}: ${p.credits}`) : [];
  }

  const senders = await probe('https://api.brevo.com/v3/senders', {
    headers: { 'api-key': apiKey, Accept: 'application/json' },
  });
  out.sendersStatus = senders.status;
  const list: any[] = Array.isArray(senders.json?.senders) ? senders.json.senders : [];
  out.verifiedSenders = list
    .filter((s: any) => s?.active !== false)
    .map((s: any) => ({ email: s.email, name: s.name || '', active: s.active }));

  if (!list.length) {
    verdict.push('Email/Brevo: nuk ka asnjë dërgues të verifikuar → Brevo → Senders & Domains → shto dhe verifiko një adresë (p.sh. noreply@domaini-yt).');
  } else {
    const configured = (sender || 'biobes89@gmail.com').toLowerCase();
    const isVerified = list.some((s: any) => String(s?.email || '').toLowerCase() === configured);
    if (!isVerified) {
      verdict.push(
        `Email/Brevo: dërguesi i konfiguruar "${configured}" NUK është i verifikuar në Brevo → ky është shkaku që email-i refuzohet. ` +
          `Vendos sekretin BREVO_SENDER_EMAIL = "${list[0]?.email}" (dërgues i verifikuar) ose verifikoje adresën tënde te Senders & Domains.`,
      );
    } else {
      verdict.push(`Email/Brevo: dërguesi "${configured}" është i verifikuar ✅`);
    }
  }
  return out;
}

async function checkResend(verdict: string[]) {
  const apiKey = env('RESEND_API_KEY');
  const from = env('RESEND_FROM_EMAIL');
  const out: Record<string, unknown> = {
    RESEND_API_KEY: maskSecret(apiKey),
    RESEND_FROM_EMAIL: from ? `✅ "${from}"` : '⚠️ e pavendosur (përdoret "onboarding@resend.dev", e cila dërgon VETËM te email-i i pronarit të llogarisë)',
  };

  if (!apiKey) {
    verdict.push('Email/Resend: mungon RESEND_API_KEY (nuk është problem nëse përdor Brevo).');
    return out;
  }

  const domains = await probe('https://api.resend.com/domains', {
    headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
  });
  out.domainsStatus = domains.status;
  if (domains.status === 401 || domains.status === 403) {
    verdict.push(`Email/Resend: API key i pavlefshëm (HTTP ${domains.status}) → Resend → API Keys.`);
    out.domainsError = domains.text;
    return out;
  }

  const list: any[] = Array.isArray(domains.json?.data) ? domains.json.data : [];
  out.domains = list.map((d: any) => ({ name: d.name, status: d.status }));
  const verified = list.find((d: any) => d?.status === 'verified' && d?.name);

  if (!verified) {
    verdict.push(
      'Email/Resend: nuk ka domain të verifikuar → me planin falas Resend dërgon VETËM te email-i yt, prandaj punonjësit nuk marrin gjë. ' +
        'Zgjidhja: Resend → Domains → shto domainin dhe vendos rekordet DNS (SPF/DKIM), pastaj RESEND_FROM_EMAIL = "Axhenda Online <noreply@domaini-yt>".',
    );
  } else {
    verdict.push(`Email/Resend: domain i verifikuar ✅ "${verified.name}"`);
    if (!from) {
      verdict.push(`Email/Resend: vendos sekretin RESEND_FROM_EMAIL = "Axhenda Online <noreply@${verified.name}>" që dërgimi të mos bjerë te onboarding@resend.dev.`);
    }
  }
  return out;
}

async function liveSmsTest(to: string, verdict: string[]) {
  const apiKey = env('TEXTBEE_API_KEY');
  const deviceId = env('TEXTBEE_DEVICE_ID');
  const phone = normalizePhone(to);
  if (!phone) return { skipped: 'Numri i pavlefshëm — përdor formatin +35569xxxxxxx' };
  if (!apiKey || !deviceId) return { skipped: 'Mungojnë TEXTBEE_API_KEY / TEXTBEE_DEVICE_ID' };

  const res = await probe(
    `https://api.textbee.dev/api/v1/gateway/devices/${encodeURIComponent(deviceId)}/send-sms`,
    {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipients: [phone], message: 'Axhenda Online: test diagnostik SMS ✅' }),
    },
  );
  if (res.ok) verdict.push(`SMS test u pranua nga TextBee ✅ për ${phone} — nëse nuk të erdhi, problemi është te operatori/SIM.`);
  else verdict.push(`SMS test DËSHTOI (HTTP ${res.status}): ${res.text}`);
  return { to: phone, status: res.status, response: res.text };
}

async function liveEmailTest(to: string, verdict: string[]) {
  const brevoKey = env('BREVO_API_KEY');
  const resendKey = env('RESEND_API_KEY');
  const senderEmail = env('BREVO_SENDER_EMAIL') || env('RESEND_REPLY_TO') || 'biobes89@gmail.com';
  const result: Record<string, unknown> = { to };

  if (brevoKey) {
    const res = await probe('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': brevoKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: 'Axhenda Online', email: senderEmail },
        to: [{ email: to }],
        subject: 'Axhenda Online — test diagnostik',
        textContent: 'Nëse e lexon këtë, Brevo punon ✅',
      }),
    });
    result.brevo = { status: res.status, response: res.text };
    verdict.push(res.ok ? `Email test (Brevo) u pranua ✅ për ${to}` : `Email test (Brevo) DËSHTOI (${res.status}): ${res.text}`);
  }

  if (!brevoKey || !(result.brevo as any)?.status || (result.brevo as any)?.status >= 400) {
    if (resendKey) {
      const from = env('RESEND_FROM_EMAIL') || 'Axhenda Online <onboarding@resend.dev>';
      const res = await probe('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + resendKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [to], reply_to: senderEmail, subject: 'Axhenda Online — test diagnostik', text: 'Nëse e lexon këtë, Resend punon ✅' }),
      });
      result.resend = { status: res.status, response: res.text };
      verdict.push(res.ok ? `Email test (Resend) u pranua ✅ për ${to}` : `Email test (Resend) DËSHTOI (${res.status}): ${res.text}`);
    }
  }

  if (!brevoKey && !resendKey) verdict.push('Email test u anashkalua: mungojnë BREVO_API_KEY dhe RESEND_API_KEY.');
  return result;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const verdict: string[] = [];
    const url = new URL(req.url);
    const report: Record<string, unknown> = {
      ora: new Date().toISOString(),
      projekti: env('SUPABASE_URL') || 'i panjohur',
      sekretet_baze: {
        SUPABASE_URL: maskSecret(env('SUPABASE_URL')),
        SUPABASE_SERVICE_ROLE_KEY: maskSecret(env('SUPABASE_SERVICE_ROLE_KEY')),
      },
    };

    report.sms_textbee = await checkTextBee(verdict);
    report.email_brevo = await checkBrevo(verdict);
    report.email_resend = await checkResend(verdict);

    const testSms = url.searchParams.get('test_sms') || '';
    if (testSms) report.test_sms = await liveSmsTest(testSms, verdict);

    const testEmail = url.searchParams.get('test_email') || '';
    if (testEmail) report.test_email = await liveEmailTest(testEmail, verdict);

    if (!verdict.length) verdict.push('Të gjitha kontrollet kaluan ✅');
    report.perfundimi = verdict;

    return json(report);
  } catch (error) {
    return json({ gabim: String(error) }, 500);
  }
});
