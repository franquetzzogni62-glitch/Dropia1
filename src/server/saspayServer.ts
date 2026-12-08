import type { IncomingMessage, ServerResponse } from 'http';
import crypto from 'crypto';

const SASPAY_BASE_URL = 'https://api.saspay.me/api/v1';

// Cache serveur borné pour l'idempotence des webhooks et l'état vérifié des paiements
const processedWebhookEvents = new Map<string, { event: string; processedAt: string }>();
const verifiedPaymentsStore = new Map<
  string,
  {
    id: string;
    status: 'PENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED';
    amount?: string;
    charged?: string;
    net_amount?: string;
    fee_charge_mode?: 'ADD_ON' | 'DEDUCTED';
    currency?: string;
    delivered: boolean;
    deliveredAt?: string;
    updatedAt: string;
  }
>();

const MAX_CACHE_SIZE = 5000;
function trimMapIfNeeded<K, V>(map: Map<K, V>) {
  if (map.size > MAX_CACHE_SIZE) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
}

const COUNTRY_CURRENCIES: Record<string, string[]> = {
  CI: ['XOF'],
  SN: ['XOF'],
  BJ: ['XOF'],
  TG: ['XOF'],
  BF: ['XOF'],
  ML: ['XOF'],
  NE: ['XOF'],
  GW: ['XOF'],
  CM: ['XAF'],
  CG: ['XAF'],
  GA: ['XAF'],
  TD: ['XAF'],
  CF: ['XAF'],
  GQ: ['XAF'],
  GN: ['GNF'],
  CD: ['CDF', 'USD'],
};

function getSaspayApiKey(): string {
  return (process.env.SASPAY_API_KEY || process.env.SASPAY_SECRET_KEY || '').trim();
}

function getSaspayWebhookSecret(): string {
  return (process.env.SASPAY_WEBHOOK_SECRET || '').trim();
}

function getAppUrl(req?: IncomingMessage): string {
  const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl) return envUrl;
  const host = req?.headers['x-forwarded-host'] || req?.headers.host || '';
  const proto = (req?.headers['x-forwarded-proto'] as string) || 'https';
  return host ? `${proto}://${host}` : '';
}

function readRawBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', (err) => reject(err));
  });
}

async function parseJsonFromReq(req: IncomingMessage): Promise<{ raw: Buffer; json: any }> {
  try {
    const raw = await readRawBody(req);
    if (!raw.length) return { raw, json: {} };
    try {
      return { raw, json: JSON.parse(raw.toString('utf8')) };
    } catch {
      return { raw, json: {} };
    }
  } catch {
    return { raw: Buffer.alloc(0), json: {} };
  }
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Idempotency-Key, X-Requested-With'
  );
  res.end(JSON.stringify(data));
}

function formatDecimalAmount(input: unknown): string | null {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input <= 0) return null;
    return input.toFixed(2);
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) return null;
    return num.toFixed(2);
  }
  return null;
}

function inferCountry(phone: string, fallback = 'CI'): string {
  const clean = (phone || '').replace(/[\s\-\(\)]/g, '');
  if (clean.startsWith('+225') || clean.startsWith('225')) return 'CI';
  if (clean.startsWith('+221') || clean.startsWith('221')) return 'SN';
  if (clean.startsWith('+229') || clean.startsWith('229')) return 'BJ';
  if (clean.startsWith('+237') || clean.startsWith('237')) return 'CM';
  if (clean.startsWith('+228') || clean.startsWith('228')) return 'TG';
  if (clean.startsWith('+226') || clean.startsWith('226')) return 'BF';
  if (clean.startsWith('+242') || clean.startsWith('242')) return 'CG';
  if (clean.startsWith('+243') || clean.startsWith('243')) return 'CD';
  if (clean.startsWith('+224') || clean.startsWith('224')) return 'GN';
  return fallback;
}

function mapNetworkCode(operator: string, country: string): string {
  const op = (operator || 'wave').toLowerCase().trim();
  const c = country.toUpperCase();

  // Si l'appelant passe déjà un code réseau complet SasPay (ex: mtn_bj, wave_sn)
  if (/^[a-z0-9]+_[a-z]{2}$/.test(op)) {
    return op;
  }

  if (op.includes('wave')) return c === 'SN' ? 'wave_sn' : 'wave_ci';
  if (op.includes('orange')) {
    if (c === 'SN') return 'orange_sn';
    if (c === 'CM') return 'orange_cm';
    if (c === 'BF') return 'orange_bf';
    if (c === 'CD') return 'orange_cd';
    return 'orange_ci';
  }
  if (op.includes('mtn')) {
    if (c === 'BJ') return 'mtn_bj';
    if (c === 'CM') return 'mtn_cm';
    if (c === 'CG') return 'mtn_cg';
    return 'mtn_ci';
  }
  if (op.includes('moov')) {
    if (c === 'BJ') return 'moov_bj';
    if (c === 'TG') return 'moov_tg';
    if (c === 'BF') return 'moov_bf';
    return 'moov_ci';
  }
  if (op.includes('airtel')) {
    if (c === 'CD') return 'airtel_cd';
    if (c === 'GA') return 'airtel_ga';
    return 'airtel_cg';
  }
  return `${op}_${c.toLowerCase()}`;
}

function normalizePaymentStatus(rawStatus: unknown): 'PENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED' {
  const s = String(rawStatus || 'PENDING').toUpperCase();
  if (s === 'SUCCESS') return 'SUCCESS';
  if (s === 'FAILED') return 'FAILED';
  if (s === 'CANCELLED') return 'CANCELLED';
  return 'PENDING';
}

export interface ClassifiedSaspayError {
  httpStatus: number;
  code: string;
  message: string;
  retryable: boolean;
  fieldErrors?: Record<string, string[]>;
  ipNotWhitelisted?: boolean;
  currencyCountryMismatch?: boolean;
  insufficientBalance?: boolean;
  prepaymentOtpMissing?: boolean;
  idempotencyConflict?: boolean;
}

export function classifySaspayError(httpStatus: number, payload: any): ClassifiedSaspayError {
  // Enveloppe métier SasPay : {"success": false, "error": {"message": "...", "code": "..."}, "code": 422}
  const errObj = payload?.error;
  let code = typeof errObj?.code === 'string' ? errObj.code : '';
  let message = typeof errObj?.message === 'string' ? errObj.message : '';
  let fieldErrors: Record<string, string[]> | undefined;

  // Erreur de validation DRF : {"champ": ["message"]}
  if (!message && payload && typeof payload === 'object' && !('success' in payload)) {
    const entries = Object.entries(payload).filter(
      ([, v]) => Array.isArray(v) || typeof v === 'string'
    );
    if (entries.length > 0) {
      fieldErrors = {};
      const parts: string[] = [];
      for (const [k, v] of entries) {
        const arr = Array.isArray(v) ? v.map(String) : [String(v)];
        fieldErrors[k] = arr;
        parts.push(`${k}: ${arr.join(', ')}`);
      }
      message = parts.join(' | ');
      code = code || 'validation_error';
    }
  }

  if (!message) {
    message = typeof errObj === 'string' ? errObj : payload?.detail || `Erreur SasPay HTTP ${httpStatus}`;
  }

  switch (httpStatus) {
    case 400:
      return {
        httpStatus: 400,
        code: code || 'bad_request',
        message,
        retryable: false,
        fieldErrors,
      };
    case 401:
      return {
        httpStatus: 401,
        code: code || 'unauthorized',
        message: 'Clé API SasPay absente, invalide ou expirée. Vérifiez SASPAY_API_KEY côté serveur.',
        retryable: false,
      };
    case 403:
      return {
        httpStatus: 403,
        code: code || 'forbidden',
        message:
          code === 'ip_not_whitelisted'
            ? "IP serveur non whitelistée sur SasPay (403 ip_not_whitelisted). Ajoutez l'IP sortante dans app.saspay.me."
            : message,
        retryable: false,
        ipNotWhitelisted: code === 'ip_not_whitelisted',
      };
    case 404:
      return {
        httpStatus: 404,
        code: code || 'not_found',
        message: 'Ressource SasPay introuvable.',
        retryable: false,
      };
    case 409:
      return {
        httpStatus: 409,
        code: code || 'idempotency_conflict',
        message:
          "Conflit d'idempotence ou appel déjà en cours (409). Vérifiez le statut de la transaction avant toute nouvelle tentative.",
        retryable: false,
        idempotencyConflict: true,
      };
    case 410:
      return {
        httpStatus: 410,
        code: code || 'expired',
        message: 'Lien ou session de paiement expiré (410). Veuillez générer une nouvelle session.',
        retryable: false,
      };
    case 422:
      return {
        httpStatus: 422,
        code: code || 'unprocessable_entity',
        message,
        retryable: false,
        currencyCountryMismatch: code === 'currency_country_mismatch',
        insufficientBalance: code === 'insufficient_balance',
        prepaymentOtpMissing: code === 'prepayment_otp_missing',
      };
    case 429:
      return {
        httpStatus: 429,
        code: code || 'rate_limited',
        message: 'Limite de débit SasPay atteinte (300 req/min). Veuillez patienter avant de réessayer.',
        retryable: true,
      };
    default:
      return {
        httpStatus: httpStatus >= 400 ? httpStatus : 502,
        code: code || 'gateway_error',
        message,
        retryable: httpStatus >= 500,
      };
  }
}

export function verifySaspayWebhookSignature(
  rawBody: Buffer,
  signature: string,
  timestamp: string,
  secret: string
): { valid: boolean; reason?: string } {
  if (!secret) {
    return { valid: false, reason: 'SASPAY_WEBHOOK_SECRET_NOT_CONFIGURED' };
  }
  if (!signature || !timestamp) {
    return { valid: false, reason: 'MISSING_SIGNATURE_OR_TIMESTAMP' };
  }
  const tsSec = Number(timestamp);
  if (!Number.isInteger(tsSec)) {
    return { valid: false, reason: 'INVALID_TIMESTAMP' };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsSec) > 300) {
    return { valid: false, reason: 'TIMESTAMP_EXPIRED' };
  }

  const signedPayload = Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody]);
  const expectedHex = crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');

  const sigClean = signature.trim().toLowerCase();
  if (sigClean.length !== expectedHex.length || !/^[0-9a-f]+$/.test(sigClean)) {
    return { valid: false, reason: 'SIGNATURE_FORMAT_INVALID' };
  }

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(sigClean, 'hex');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH' };
  }

  return { valid: true };
}

async function fetchSaspayJson(
  path: string,
  options: {
    method?: 'GET' | 'POST';
    apiKey?: string;
    idempotencyKey?: string;
    body?: unknown;
  } = {}
): Promise<{ ok: boolean; status: number; data: any }> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (options.apiKey) {
    headers['Authorization'] = `Bearer ${options.apiKey}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey;
  }

  const response = await fetch(`${SASPAY_BASE_URL}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await response.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  return { ok: response.ok, status: response.status, data };
}

export async function handleSaspayRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  const url = req.url || '';
  if (!url.startsWith('/api/saspay')) {
    return false;
  }

  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {});
    return true;
  }

  const [rawPath, queryString] = url.split('?');
  const pathname = rawPath.replace(/\/+$/, '') || '/';
  const query = new URLSearchParams(queryString || '');

  // 1. Healthcheck (ne retourne jamais de secret)
  if (pathname === '/api/saspay/health' && req.method === 'GET') {
    const apiKey = getSaspayApiKey();
    const webhookSecret = getSaspayWebhookSecret();
    const appUrl = getAppUrl(req);
    sendJson(res, 200, {
      success: true,
      service: 'SasPay Gateway Bridge (Dropia)',
      apiEndpoint: SASPAY_BASE_URL,
      status: apiKey ? 'ONLINE' : 'UNCONFIGURED',
      mode: !apiKey
        ? 'UNCONFIGURED'
        : apiKey.startsWith('sk_live_')
          ? 'LIVE_PRODUCTION'
          : 'TEST_SANDBOX',
      hasApiKey: Boolean(apiKey),
      hasWebhookSecret: Boolean(webhookSecret),
      appUrlConfigured: Boolean((process.env.APP_URL || '').trim()),
      effectiveAppUrl: appUrl,
      keyPrefix: apiKey ? `${apiKey.slice(0, 8)}...` : null,
    });
    return true;
  }

  // 2. Webhook SasPay (DOIT lire le corps brut AVANT tout parsing JSON)
  if (pathname === '/api/saspay/webhook' && req.method === 'POST') {
    const { raw: rawBody, json: body } = await parseJsonFromReq(req);
    const signature = String(req.headers['x-webhook-signature'] || '');
    const timestamp = String(req.headers['x-webhook-timestamp'] || '');
    const headerEvent = String(req.headers['x-webhook-event'] || '');
    const webhookSecret = getSaspayWebhookSecret();

    const check = verifySaspayWebhookSignature(rawBody, signature, timestamp, webhookSecret);
    if (!check.valid) {
      const status = check.reason === 'SASPAY_WEBHOOK_SECRET_NOT_CONFIGURED' ? 500 : 401;
      sendJson(res, status, {
        success: false,
        error: check.reason || 'Webhook verification failed',
      });
      return true;
    }

    const eventName = String(body?.event || headerEvent || 'unknown');
    const eventData = body?.data && typeof body.data === 'object' ? body.data : {};

    // Clé d'idempotence d'événement pour éviter tout double traitement lors des retries webhook
    const dedupHash = crypto
      .createHash('sha256')
      .update(`${timestamp}.${signature}.`)
      .update(rawBody)
      .digest('hex');

    if (processedWebhookEvents.has(dedupHash)) {
      sendJson(res, 200, {
        success: true,
        received: true,
        duplicate: true,
        event: eventName,
      });
      return true;
    }

    trimMapIfNeeded(processedWebhookEvents);
    processedWebhookEvents.set(dedupHash, {
      event: eventName,
      processedAt: new Date().toISOString(),
    });

    // Traitement léger en arrière-plan après accusé de réception rapide 200 OK
    queueMicrotask(() => {
      try {
        const paymentId = String(
          eventData?.id || eventData?.payment_id || eventData?.checkout_session_id || ''
        );
        if (eventName.startsWith('transaction.') && paymentId) {
          let nextStatus: 'PENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED' = 'PENDING';
          if (eventName === 'transaction.success') nextStatus = 'SUCCESS';
          else if (eventName === 'transaction.failed') nextStatus = 'FAILED';
          else if (eventName === 'transaction.cancelled') nextStatus = 'CANCELLED';

          const prev = verifiedPaymentsStore.get(paymentId);
          trimMapIfNeeded(verifiedPaymentsStore);
          verifiedPaymentsStore.set(paymentId, {
            id: paymentId,
            status: prev?.status === 'SUCCESS' ? 'SUCCESS' : nextStatus,
            amount: eventData?.amount ? String(eventData.amount) : prev?.amount,
            charged: eventData?.charged ? String(eventData.charged) : prev?.charged,
            net_amount: eventData?.net_amount ? String(eventData.net_amount) : prev?.net_amount,
            fee_charge_mode: eventData?.fee_charge_mode || prev?.fee_charge_mode,
            currency: eventData?.currency || prev?.currency,
            delivered: prev?.delivered || false,
            deliveredAt: prev?.deliveredAt,
            updatedAt: new Date().toISOString(),
          });
        }
        // Note: pour settlement.*, ne pas dépendre de la forme exacte de eventData
      } catch (err) {
        console.error('[SasPay Webhook] background handling error:', err);
      }
    });

    sendJson(res, 200, {
      success: true,
      received: true,
      duplicate: false,
      event: eventName,
      receivedAt: new Date().toISOString(),
    });
    return true;
  }

  // 3. Routes publiques SasPay : GET /countries/
  if (pathname === '/api/saspay/countries' && req.method === 'GET') {
    try {
      const result = await fetchSaspayJson('/countries/');
      if (!result.ok) {
        const classified = classifySaspayError(result.status, result.data);
        sendJson(res, classified.httpStatus, { success: false, error: classified });
        return true;
      }
      sendJson(res, 200, {
        success: true,
        countries: result.data?.data || result.data?.results || result.data || [],
      });
      return true;
    } catch (err: any) {
      sendJson(res, 502, {
        success: false,
        error: { code: 'network_error', message: err?.message || 'Erreur réseau SasPay' },
      });
      return true;
    }
  }

  // Vérification de la clé API côté serveur pour toutes les routes authentifiées ci-dessous
  const apiKey = getSaspayApiKey();
  if (!apiKey) {
    sendJson(res, 503, {
      success: false,
      error: {
        httpStatus: 503,
        code: 'missing_api_key',
        message: 'SASPAY_API_KEY non configurée sur le serveur.',
        retryable: false,
      },
    });
    return true;
  }

  // 4. Vérification de configuration complète (env + /countries/ + /pricing/my-rates/)
  if (pathname === '/api/saspay/config-check' && req.method === 'GET') {
    try {
      const [countriesRes, ratesRes] = await Promise.all([
        fetchSaspayJson('/countries/'),
        fetchSaspayJson('/pricing/my-rates/', { apiKey }),
      ]);

      const ratesError = !ratesRes.ok ? classifySaspayError(ratesRes.status, ratesRes.data) : null;
      const countriesList = countriesRes.data?.data || countriesRes.data?.results || countriesRes.data;
      const ratesData = ratesRes.data?.data || ratesRes.data;

      sendJson(res, ratesRes.ok ? 200 : ratesError?.httpStatus || 502, {
        success: countriesRes.ok && ratesRes.ok,
        env: {
          hasApiKey: true,
          mode: apiKey.startsWith('sk_live_') ? 'LIVE_PRODUCTION' : 'TEST_SANDBOX',
          hasWebhookSecret: Boolean(getSaspayWebhookSecret()),
          appUrlConfigured: Boolean((process.env.APP_URL || '').trim()),
        },
        countriesOk: countriesRes.ok,
        countriesCount: Array.isArray(countriesList) ? countriesList.length : 0,
        ratesOk: ratesRes.ok,
        rates: ratesRes.ok ? ratesData : undefined,
        error: ratesError || undefined,
      });
      return true;
    } catch (err: any) {
      sendJson(res, 502, {
        success: false,
        error: { code: 'network_error', message: err?.message || 'Erreur réseau SasPay' },
      });
      return true;
    }
  }

  // 5. Tarifs et exigences OTP : GET /pricing/my-rates/
  if (pathname === '/api/saspay/rates' && req.method === 'GET') {
    try {
      const result = await fetchSaspayJson('/pricing/my-rates/', { apiKey });
      if (!result.ok) {
        const classified = classifySaspayError(result.status, result.data);
        sendJson(res, classified.httpStatus, { success: false, error: classified });
        return true;
      }
      sendJson(res, 200, {
        success: true,
        data: result.data?.data || result.data,
      });
      return true;
    } catch (err: any) {
      sendJson(res, 502, { success: false, error: { message: err?.message } });
      return true;
    }
  }

  // 6. Encaissement : Softpay (POST /payments/softpay/) ou Checkout Hébergé (POST /checkout-sessions/)
  if (
    (pathname === '/api/saspay/create-payment' ||
      pathname === '/api/saspay/softpay' ||
      pathname === '/api/saspay/checkout') &&
    req.method === 'POST'
  ) {
    const { json: body } = await parseJsonFromReq(req);
    const amountStr = formatDecimalAmount(body.amount ?? body.montant);
    if (!amountStr) {
      sendJson(res, 400, {
        success: false,
        error: {
          httpStatus: 400,
          code: 'invalid_amount',
          message: 'Montant invalide. Fournissez un montant positif (ex: "2500.00").',
          retryable: false,
        },
      });
      return true;
    }

    const currency = String(body.currency || 'XOF').toUpperCase().trim();
    const telephone = String(body.customerPhone || body.telephone || body.customer?.phone || '').trim();
    const country = String(body.country || inferCountry(telephone)).toUpperCase().trim();
    const operateur = String(body.network || body.operateur || 'wave').toLowerCase().trim();
    const description = String(body.description || 'Paiement Dropia').trim();
    const customerName = String(body.customerName || 'Client Dropia').trim();
    const customerEmail = String(body.customerEmail || body.customer?.email || '').trim();
    const mode =
      pathname === '/api/saspay/softpay'
        ? 'softpay'
        : pathname === '/api/saspay/checkout'
          ? 'checkout'
          : body.mode === 'softpay'
            ? 'softpay'
            : 'checkout';

    // Flux A : Softpay (POST /payments/softpay/) avec Idempotency-Key obligatoire
    if (mode === 'softpay') {
      const idempotencyKey = String(
        req.headers['idempotency-key'] || body.idempotencyKey || ''
      ).trim();

      if (!idempotencyKey) {
        sendJson(res, 400, {
          success: false,
          error: {
            httpStatus: 400,
            code: 'idempotency_key_required',
            message: "L'en-tête Idempotency-Key est obligatoire pour les paiements Softpay.",
            retryable: false,
          },
        });
        return true;
      }

      if (!customerEmail) {
        sendJson(res, 400, {
          success: false,
          error: {
            httpStatus: 400,
            code: 'customer_email_required',
            message: 'Email client requis pour Softpay.',
            retryable: false,
          },
        });
        return true;
      }

      const network = mapNetworkCode(operateur, country);
      const customerPayload = {
        email: customerEmail,
        first_name: String(body.customer?.first_name || customerName.split(' ')[0] || 'Client'),
        last_name: String(
          body.customer?.last_name || customerName.split(' ').slice(1).join(' ') || 'Dropia'
        ),
        phone: telephone.startsWith('+') ? telephone : `+${telephone.replace(/^\+/, '')}`,
      };

      const softpayBody: Record<string, unknown> = {
        amount: amountStr,
        currency,
        country,
        network,
        description,
        customer: customerPayload,
      };
      if (body.fee_charge_mode) softpayBody.fee_charge_mode = body.fee_charge_mode;
      if (body.preferred_gateway) softpayBody.preferred_gateway = body.preferred_gateway;
      if (body.metadata) softpayBody.metadata = body.metadata;
      if (body.merchant) softpayBody.merchant = body.merchant;
      if (body.otp) softpayBody.otp = String(body.otp).trim();

      try {
        const softRes = await fetchSaspayJson('/payments/softpay/', {
          method: 'POST',
          apiKey,
          idempotencyKey,
          body: softpayBody,
        });

        if (!softRes.ok || softRes.data?.success === false) {
          const classified = classifySaspayError(softRes.status, softRes.data);
          sendJson(res, classified.httpStatus, { success: false, error: classified });
          return true;
        }

        const pData = softRes.data?.data || softRes.data || {};
        const paymentId = String(pData.id || '');
        const normalizedStatus = normalizePaymentStatus(pData.status);
        const checkoutUrl = String(pData.checkout_url || '');

        if (paymentId) {
          trimMapIfNeeded(verifiedPaymentsStore);
          verifiedPaymentsStore.set(paymentId, {
            id: paymentId,
            status: normalizedStatus,
            amount: pData.amount ? String(pData.amount) : amountStr,
            charged: pData.charged ? String(pData.charged) : undefined,
            net_amount: pData.net_amount ? String(pData.net_amount) : undefined,
            fee_charge_mode: pData.fee_charge_mode,
            currency: pData.currency || currency,
            delivered: false,
            updatedAt: new Date().toISOString(),
          });
        }

        sendJson(res, 201, {
          success: true,
          mode: 'softpay',
          paymentId,
          sessionId: paymentId,
          reference: paymentId,
          status: normalizedStatus,
          checkoutUrl,
          paymentUrl: checkoutUrl,
          requiresRedirect: Boolean(checkoutUrl),
          requiresOtpConfirmation: Boolean(pData.requires_otp || pData.otp_required),
          amount: pData.amount ? String(pData.amount) : amountStr,
          charged: pData.charged ? String(pData.charged) : undefined,
          net_amount: pData.net_amount ? String(pData.net_amount) : undefined,
          fee_charge_mode: pData.fee_charge_mode,
          currency: pData.currency || currency,
          instructions:
            pData.instructions?.[0] ||
            (checkoutUrl
              ? 'Redirection requise vers la page de validation SasPay.'
              : 'Demande de paiement envoyée sur le téléphone du client.'),
        });
        return true;
      } catch (err: any) {
        sendJson(res, 502, {
          success: false,
          error: {
            httpStatus: 502,
            code: 'network_error',
            message: err?.message || 'Erreur réseau vers SasPay Softpay.',
            retryable: true,
          },
        });
        return true;
      }
    }

    // Flux B : Checkout hébergé (POST /checkout-sessions/)
    if (!customerEmail) {
      sendJson(res, 400, {
        success: false,
        error: {
          httpStatus: 400,
          code: 'customer_email_required',
          message: 'customer_email est requis pour créer une session Checkout.',
          retryable: false,
        },
      });
      return true;
    }

    const baseAppUrl = getAppUrl(req);
    const defaultReturn = baseAppUrl ? `${baseAppUrl}/paiement` : '';
    const checkoutBody: Record<string, unknown> = {
      amount: amountStr,
      currency,
      customer_email: customerEmail,
      customer_name: customerName,
      description,
    };
    if (country) checkoutBody.country = country;
    if (telephone) checkoutBody.customer_phone = telephone;
    if (body.returnUrl || body.return_url || defaultReturn) {
      checkoutBody.return_url = body.returnUrl || body.return_url || defaultReturn;
    }
    if (body.metadata) checkoutBody.metadata = body.metadata;
    if (body.fee_charge_mode) checkoutBody.fee_charge_mode = body.fee_charge_mode;
    if (body.expires_at) checkoutBody.expires_at = body.expires_at;

    try {
      const checkoutRes = await fetchSaspayJson('/checkout-sessions/', {
        method: 'POST',
        apiKey,
        body: checkoutBody,
      });

      if (!checkoutRes.ok || checkoutRes.data?.success === false || !checkoutRes.data?.data?.checkout_url) {
        const classified = classifySaspayError(checkoutRes.status, checkoutRes.data);
        sendJson(res, classified.httpStatus, { success: false, error: classified });
        return true;
      }

      const cData = checkoutRes.data.data;
      const sessionId = String(cData.id || '');
      const status = normalizePaymentStatus(cData.status);

      if (sessionId) {
        trimMapIfNeeded(verifiedPaymentsStore);
        verifiedPaymentsStore.set(sessionId, {
          id: sessionId,
          status,
          amount: cData.amount ? String(cData.amount) : amountStr,
          charged: cData.charged ? String(cData.charged) : undefined,
          net_amount: cData.net_amount ? String(cData.net_amount) : undefined,
          fee_charge_mode: cData.fee_charge_mode,
          currency: cData.currency || currency,
          delivered: false,
          updatedAt: new Date().toISOString(),
        });
      }

      sendJson(res, 201, {
        success: true,
        mode: 'checkout',
        sessionId,
        slug: cData.slug || '',
        reference: cData.slug || sessionId,
        checkoutUrl: cData.checkout_url,
        paymentUrl: cData.checkout_url,
        status,
        amount: cData.amount ? String(cData.amount) : amountStr,
        charged: cData.charged ? String(cData.charged) : undefined,
        net_amount: cData.net_amount ? String(cData.net_amount) : undefined,
        fee_charge_mode: cData.fee_charge_mode,
        currency: cData.currency || currency,
        instructions: 'Session sécurisée SasPay créée. Redirection en cours...',
      });
      return true;
    } catch (err: any) {
      sendJson(res, 502, {
        success: false,
        error: {
          httpStatus: 502,
          code: 'network_error',
          message: err?.message || 'Erreur réseau vers SasPay Checkout.',
          retryable: true,
        },
      });
      return true;
    }
  }

  // 7. Confirmation OTP post-push : POST /payments/{payment_id}/confirm-otp/
  if (pathname === '/api/saspay/confirm-otp' && req.method === 'POST') {
    const { json: body } = await parseJsonFromReq(req);
    const paymentId = String(body.paymentId || '').trim();
    const otp = String(body.otp || '').trim();

    if (!paymentId || !otp) {
      sendJson(res, 400, {
        success: false,
        error: { httpStatus: 400, code: 'missing_fields', message: 'paymentId et otp sont requis.' },
      });
      return true;
    }

    try {
      const otpRes = await fetchSaspayJson(`/payments/${encodeURIComponent(paymentId)}/confirm-otp/`, {
        method: 'POST',
        apiKey,
        body: { otp },
      });
      if (!otpRes.ok || otpRes.data?.success === false) {
        const classified = classifySaspayError(otpRes.status, otpRes.data);
        sendJson(res, classified.httpStatus, { success: false, error: classified });
        return true;
      }
      const pData = otpRes.data?.data || otpRes.data || {};
      sendJson(res, 200, {
        success: true,
        status: normalizePaymentStatus(pData.status),
        data: pData,
      });
      return true;
    } catch (err: any) {
      sendJson(res, 502, { success: false, error: { message: err?.message } });
      return true;
    }
  }

  // 8. Retry d'un paiement échoué : POST /payments/{payment_id}/retry/ (avec Idempotency-Key)
  if (pathname === '/api/saspay/retry' && req.method === 'POST') {
    const { json: body } = await parseJsonFromReq(req);
    const paymentId = String(body.paymentId || '').trim();
    const idempotencyKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();

    if (!paymentId || !idempotencyKey) {
      sendJson(res, 400, {
        success: false,
        error: {
          httpStatus: 400,
          code: 'missing_params',
          message: 'paymentId et Idempotency-Key sont obligatoires pour relancer un paiement.',
        },
      });
      return true;
    }

    try {
      const retryRes = await fetchSaspayJson(`/payments/${encodeURIComponent(paymentId)}/retry/`, {
        method: 'POST',
        apiKey,
        idempotencyKey,
        body: {},
      });
      if (!retryRes.ok || retryRes.data?.success === false) {
        const classified = classifySaspayError(retryRes.status, retryRes.data);
        sendJson(res, classified.httpStatus, { success: false, error: classified });
        return true;
      }
      const pData = retryRes.data?.data || retryRes.data || {};
      sendJson(res, 200, {
        success: true,
        status: normalizePaymentStatus(pData.status),
        checkoutUrl: pData.checkout_url || '',
        data: pData,
      });
      return true;
    } catch (err: any) {
      sendJson(res, 502, { success: false, error: { message: err?.message } });
      return true;
    }
  }

  // 9. Annulation d'une checkout session : POST /checkout-sessions/{id}/cancel/
  if (pathname === '/api/saspay/checkout-cancel' && req.method === 'POST') {
    const { json: body } = await parseJsonFromReq(req);
    const sessionId = String(body.sessionId || '').trim();
    if (!sessionId) {
      sendJson(res, 400, {
        success: false,
        error: { httpStatus: 400, code: 'missing_session_id', message: 'sessionId requis.' },
      });
      return true;
    }
    try {
      const cancelRes = await fetchSaspayJson(
        `/checkout-sessions/${encodeURIComponent(sessionId)}/cancel/`,
        { method: 'POST', apiKey, body: {} }
      );
      if (!cancelRes.ok || cancelRes.data?.success === false) {
        const classified = classifySaspayError(cancelRes.status, cancelRes.data);
        sendJson(res, classified.httpStatus, { success: false, error: classified });
        return true;
      }
      sendJson(res, 200, { success: true, data: cancelRes.data?.data || cancelRes.data });
      return true;
    } catch (err: any) {
      sendJson(res, 502, { success: false, error: { message: err?.message } });
      return true;
    }
  }

  // 10. Vérification stricte avant livraison : GET /payments/{id}/verify/ ou /checkout-sessions/{id}/status/
  if (
    (pathname === '/api/saspay/verify' ||
      pathname.startsWith('/api/saspay/status') ||
      pathname.startsWith('/api/saspay/checkout-status')) &&
    req.method === 'GET'
  ) {
    const lastSegment = pathname.split('/').filter(Boolean).pop() || '';
    const paymentId = query.get('paymentId') || '';
    const sessionId = query.get('sessionId') || '';
    const genericId =
      query.get('id') ||
      (lastSegment !== 'verify' && lastSegment !== 'status' && lastSegment !== 'checkout-status'
        ? lastSegment
        : '');
    const preferredType = query.get('type') || (paymentId ? 'payment' : sessionId ? 'checkout_session' : 'auto');
    const targetId = (paymentId || sessionId || genericId).trim();

    if (!targetId) {
      sendJson(res, 400, {
        success: false,
        error: { httpStatus: 400, code: 'missing_id', message: 'paymentId ou sessionId manquant.' },
      });
      return true;
    }

    // Si un webhook déjà vérifié a confirmé SUCCESS, on garde aussi la vérification API active
    const cached = verifiedPaymentsStore.get(targetId);

    const tryVerifyPayment = async (id: string) => {
      const r = await fetchSaspayJson(`/payments/${encodeURIComponent(id)}/verify/`, { apiKey });
      return r;
    };

    const tryCheckoutStatus = async (id: string) => {
      const r = await fetchSaspayJson(`/checkout-sessions/${encodeURIComponent(id)}/status/`, { apiKey });
      return r;
    };

    try {
      let resolved: any = null;
      let resolvedType: 'payment' | 'checkout_session' = 'payment';
      let lastFailure: { status: number; data: any } | null = null;

      if (preferredType === 'payment') {
        const payRes = await tryVerifyPayment(targetId);
        if (payRes.ok && payRes.data?.success !== false) {
          resolved = payRes.data?.data || payRes.data;
          resolvedType = 'payment';
        } else {
          lastFailure = { status: payRes.status, data: payRes.data };
        }
      } else {
        const checkRes = await tryCheckoutStatus(targetId);
        if (checkRes.ok && checkRes.data?.success !== false) {
          resolved = checkRes.data?.data || checkRes.data;
          resolvedType = 'checkout_session';

          // Si la session contient un payment_id lié, vérifier également /payments/{payment_id}/verify/
          const linkedPaymentId = resolved?.payment_id || resolved?.transaction_id;
          if (linkedPaymentId) {
            const payRes = await tryVerifyPayment(String(linkedPaymentId));
            if (payRes.ok && payRes.data?.success !== false) {
              resolved = { ...resolved, ...(payRes.data?.data || payRes.data) };
            }
          }
        } else if (preferredType === 'auto') {
          const payRes = await tryVerifyPayment(targetId);
          if (payRes.ok && payRes.data?.success !== false) {
            resolved = payRes.data?.data || payRes.data;
            resolvedType = 'payment';
          } else {
            lastFailure = { status: payRes.status, data: payRes.data };
          }
        } else {
          lastFailure = { status: checkRes.status, data: checkRes.data };
        }
      }

      if (!resolved && lastFailure) {
        // Si le webhook a déjà reçu SUCCESS pour cet ID, ne pas masquer
        if (cached?.status === 'SUCCESS') {
          sendJson(res, 200, {
            success: true,
            type: 'webhook_verified',
            id: targetId,
            status: 'SUCCESS',
            canDeliver: !cached.delivered,
            alreadyDelivered: cached.delivered,
            amount: cached.amount,
            charged: cached.charged,
            net_amount: cached.net_amount,
            fee_charge_mode: cached.fee_charge_mode,
            currency: cached.currency || 'XOF',
          });
          return true;
        }
        const classified = classifySaspayError(lastFailure.status, lastFailure.data);
        sendJson(res, classified.httpStatus, { success: false, error: classified });
        return true;
      }

      const status = normalizePaymentStatus(
        cached?.status === 'SUCCESS' ? 'SUCCESS' : resolved?.status
      );
      const alreadyDelivered = Boolean(cached?.delivered);

      trimMapIfNeeded(verifiedPaymentsStore);
      verifiedPaymentsStore.set(targetId, {
        id: targetId,
        status,
        amount: resolved?.amount ? String(resolved.amount) : cached?.amount,
        charged: resolved?.charged ? String(resolved.charged) : cached?.charged,
        net_amount: resolved?.net_amount ? String(resolved.net_amount) : cached?.net_amount,
        fee_charge_mode: resolved?.fee_charge_mode || cached?.fee_charge_mode,
        currency: resolved?.currency || cached?.currency || 'XOF',
        delivered: alreadyDelivered,
        deliveredAt: cached?.deliveredAt,
        updatedAt: new Date().toISOString(),
      });

      sendJson(res, 200, {
        success: true,
        type: resolvedType,
        id: targetId,
        status,
        canDeliver: status === 'SUCCESS' && !alreadyDelivered,
        alreadyDelivered,
        amount: resolved?.amount ? String(resolved.amount) : cached?.amount,
        charged: resolved?.charged ? String(resolved.charged) : cached?.charged,
        net_amount: resolved?.net_amount ? String(resolved.net_amount) : cached?.net_amount,
        fee_charge_mode: resolved?.fee_charge_mode || cached?.fee_charge_mode,
        currency: resolved?.currency || cached?.currency || 'XOF',
        data: resolved,
      });
      return true;
    } catch (err: any) {
      sendJson(res, 502, {
        success: false,
        error: { httpStatus: 502, code: 'network_error', message: err?.message, retryable: true },
      });
      return true;
    }
  }

  // 11. Verrou serveur d'unicité de livraison après vérification SUCCESS
  if (pathname === '/api/saspay/mark-delivered' && req.method === 'POST') {
    const { json: body } = await parseJsonFromReq(req);
    const id = String(body.id || body.paymentId || body.sessionId || '').trim();
    if (!id) {
      sendJson(res, 400, {
        success: false,
        error: { httpStatus: 400, code: 'missing_id', message: 'Identifiant paiement requis.' },
      });
      return true;
    }

    const entry = verifiedPaymentsStore.get(id);
    if (!entry || entry.status !== 'SUCCESS') {
      sendJson(res, 409, {
        success: false,
        error: {
          httpStatus: 409,
          code: 'not_verified_success',
          message: 'La livraison est refusée : le statut vérifié SasPay doit être SUCCESS.',
          retryable: false,
        },
      });
      return true;
    }

    if (entry.delivered) {
      sendJson(res, 200, {
        success: true,
        alreadyDelivered: true,
        deliveredAt: entry.deliveredAt,
      });
      return true;
    }

    entry.delivered = true;
    entry.deliveredAt = new Date().toISOString();
    entry.updatedAt = entry.deliveredAt;
    verifiedPaymentsStore.set(id, entry);

    sendJson(res, 200, {
      success: true,
      alreadyDelivered: false,
      deliveredAt: entry.deliveredAt,
      accounting: {
        amount: entry.amount,
        charged: entry.charged,
        net_amount: entry.net_amount,
        fee_charge_mode: entry.fee_charge_mode,
        currency: entry.currency,
      },
    });
    return true;
  }

  // 12. Retraits : POST /payouts/initialize/ (Idempotency-Key + contrainte pays/devise + IP whitelist)
  if (pathname === '/api/saspay/payout' && req.method === 'POST') {
    const { json: body } = await parseJsonFromReq(req);
    const idempotencyKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();

    if (!idempotencyKey) {
      sendJson(res, 400, {
        success: false,
        error: {
          httpStatus: 400,
          code: 'idempotency_key_required',
          message: "L'en-tête Idempotency-Key est obligatoire pour éviter un double retrait.",
          retryable: false,
        },
      });
      return true;
    }

    const amountStr = formatDecimalAmount(body.amount ?? body.montant);
    if (!amountStr) {
      sendJson(res, 400, {
        success: false,
        error: { httpStatus: 400, code: 'invalid_amount', message: 'Montant de retrait invalide.' },
      });
      return true;
    }

    const telephone = String(body.recipient?.msisdn || body.telephone || '').trim();
    const cleanPhone = telephone.replace(/[\s\-\+]/g, '');
    if (!cleanPhone || cleanPhone.length < 8) {
      sendJson(res, 400, {
        success: false,
        error: { httpStatus: 400, code: 'invalid_phone', message: 'Numéro bénéficiaire invalide.' },
      });
      return true;
    }

    const country = String(body.country || inferCountry(telephone)).toUpperCase().trim();
    const currency = String(body.currency || 'XOF').toUpperCase().trim();

    // Retrait : pas de conversion automatique (422 currency_country_mismatch)
    const allowedCurrencies = COUNTRY_CURRENCIES[country];
    if (allowedCurrencies && !allowedCurrencies.includes(currency)) {
      sendJson(res, 422, {
        success: false,
        error: {
          httpStatus: 422,
          code: 'currency_country_mismatch',
          message: `Devise ${currency} incompatible avec le pays ${country}. Devises autorisées pour ${country} : ${allowedCurrencies.join(', ')}.`,
          retryable: false,
          currencyCountryMismatch: true,
        },
      });
      return true;
    }

    const operateur = String(body.method || body.operateur || 'wave').toLowerCase().trim();
    const method = mapNetworkCode(operateur, country);

    const payoutBody: Record<string, unknown> = {
      amount: amountStr,
      currency,
      country,
      method,
      recipient: { msisdn: cleanPhone },
      customer: body.customer || {
        email: body.customerEmail || 'beneficiaire@dropia.com',
        first_name: body.firstName || 'Bénéficiaire',
        last_name: body.lastName || 'Dropia',
        phone: telephone.startsWith('+') ? telephone : `+${cleanPhone}`,
      },
      description: String(body.description || 'Retrait solde Dropia'),
    };
    if (body.merchant) payoutBody.merchant = body.merchant;
    if (body.metadata) payoutBody.metadata = body.metadata;
    if (body.fee_charge_mode) payoutBody.fee_charge_mode = body.fee_charge_mode;
    if (body.preferred_gateway) payoutBody.preferred_gateway = body.preferred_gateway;

    try {
      const payoutRes = await fetchSaspayJson('/payouts/initialize/', {
        method: 'POST',
        apiKey,
        idempotencyKey,
        body: payoutBody,
      });

      if (!payoutRes.ok || payoutRes.data?.success === false) {
        const classified = classifySaspayError(payoutRes.status, payoutRes.data);
        sendJson(res, classified.httpStatus, {
          success: false,
          error: classified,
          serverIpNotice: classified.ipNotWhitelisted
            ? "L'IP sortante du serveur n'est pas autorisée dans votre tableau de bord SasPay (Développeur -> IP Whitelist)."
            : undefined,
        });
        return true;
      }

      const pData = payoutRes.data?.data || payoutRes.data || {};
      sendJson(res, 200, {
        success: true,
        payoutId: pData.id,
        status: normalizePaymentStatus(pData.status),
        amount: pData.amount ? String(pData.amount) : amountStr,
        charged: pData.charged ? String(pData.charged) : undefined,
        net_amount: pData.net_amount ? String(pData.net_amount) : undefined,
        currency: pData.currency || currency,
        data: pData,
        message: 'Retrait Mobile Money initié avec succès.',
      });
      return true;
    } catch (err: any) {
      sendJson(res, 502, {
        success: false,
        error: {
          httpStatus: 502,
          code: 'network_error',
          message: err?.message || 'Erreur lors du décaissement SasPay.',
          retryable: true,
        },
      });
      return true;
    }
  }

  // 13. Vérification d'un retrait : GET /payouts/{payout_id}/verify/
  if (pathname === '/api/saspay/payout-verify' && req.method === 'GET') {
    const payoutId = (query.get('payoutId') || query.get('id') || '').trim();
    if (!payoutId) {
      sendJson(res, 400, {
        success: false,
        error: { httpStatus: 400, code: 'missing_payout_id', message: 'payoutId manquant.' },
      });
      return true;
    }
    try {
      const verifyRes = await fetchSaspayJson(`/payouts/${encodeURIComponent(payoutId)}/verify/`, {
        apiKey,
      });
      if (!verifyRes.ok || verifyRes.data?.success === false) {
        const classified = classifySaspayError(verifyRes.status, verifyRes.data);
        sendJson(res, classified.httpStatus, { success: false, error: classified });
        return true;
      }
      const pData = verifyRes.data?.data || verifyRes.data || {};
      sendJson(res, 200, {
        success: true,
        status: normalizePaymentStatus(pData.status),
        data: pData,
      });
      return true;
    } catch (err: any) {
      sendJson(res, 502, { success: false, error: { message: err?.message } });
      return true;
    }
  }

  // 14. Transfert Wallet : POST /wallet-transfers/ (Idempotency-Key obligatoire)
  if (pathname === '/api/saspay/wallet-transfer' && req.method === 'POST') {
    const { json: body } = await parseJsonFromReq(req);
    const idempotencyKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();
    if (!idempotencyKey) {
      sendJson(res, 400, {
        success: false,
        error: {
          httpStatus: 400,
          code: 'idempotency_key_required',
          message: "L'en-tête Idempotency-Key est obligatoire pour les transferts wallet.",
        },
      });
      return true;
    }

    const amountStr = formatDecimalAmount(body.amount);
    if (!amountStr) {
      sendJson(res, 400, {
        success: false,
        error: { httpStatus: 400, code: 'invalid_amount', message: 'Montant invalide.' },
      });
      return true;
    }

    try {
      const wtRes = await fetchSaspayJson('/wallet-transfers/', {
        method: 'POST',
        apiKey,
        idempotencyKey,
        body: { ...body, amount: amountStr },
      });
      if (!wtRes.ok || wtRes.data?.success === false) {
        const classified = classifySaspayError(wtRes.status, wtRes.data);
        sendJson(res, classified.httpStatus, { success: false, error: classified });
        return true;
      }
      sendJson(res, 200, { success: true, data: wtRes.data?.data || wtRes.data });
      return true;
    } catch (err: any) {
      sendJson(res, 502, { success: false, error: { message: err?.message } });
      return true;
    }
  }

  // 15. Soldes Marchand : GET /merchant-balances/
  if (pathname === '/api/saspay/balances' && req.method === 'GET') {
    try {
      const balRes = await fetchSaspayJson('/merchant-balances/', { apiKey });
      if (!balRes.ok) {
        const classified = classifySaspayError(balRes.status, balRes.data);
        sendJson(res, classified.httpStatus, { success: false, error: classified });
        return true;
      }
      sendJson(res, 200, {
        success: true,
        balances: balRes.data?.data?.results || balRes.data?.results || balRes.data?.data || [],
      });
      return true;
    } catch (err: any) {
      sendJson(res, 502, { success: false, error: { message: err?.message } });
      return true;
    }
  }

  // 16. Historique des transactions : GET /transactions/
  if (pathname === '/api/saspay/transactions' && req.method === 'GET') {
    try {
      const txRes = await fetchSaspayJson('/transactions/', { apiKey });
      if (!txRes.ok) {
        const classified = classifySaspayError(txRes.status, txRes.data);
        sendJson(res, classified.httpStatus, { success: false, error: classified });
        return true;
      }
      sendJson(res, 200, {
        success: true,
        transactions: txRes.data?.data?.results || txRes.data?.results || txRes.data?.data || [],
      });
      return true;
    } catch (err: any) {
      sendJson(res, 502, { success: false, error: { message: err?.message } });
      return true;
    }
  }

  // 17. Lecture des webhooks configurés dans le tableau de bord SasPay
  if (pathname === '/api/saspay/webhooks-info' && req.method === 'GET') {
    try {
      const [hooksRes, subsRes, logsRes] = await Promise.all([
        fetchSaspayJson('/merchant-webhooks/', { apiKey }),
        fetchSaspayJson('/merchant-webhook-subscriptions/', { apiKey }),
        fetchSaspayJson('/webhook-logs/', { apiKey }),
      ]);
      sendJson(res, 200, {
        success: hooksRes.ok,
        webhooks: hooksRes.data?.data || hooksRes.data?.results || hooksRes.data || [],
        subscriptions: subsRes.data?.data || subsRes.data?.results || subsRes.data || [],
        logs: logsRes.data?.data || logsRes.data?.results || logsRes.data || [],
      });
      return true;
    } catch (err: any) {
      sendJson(res, 502, { success: false, error: { message: err?.message } });
      return true;
    }
  }

  sendJson(res, 404, {
    success: false,
    error: { httpStatus: 404, code: 'route_not_found', message: `Route SasPay ${pathname} non trouvée` },
  });
  return true;
}
