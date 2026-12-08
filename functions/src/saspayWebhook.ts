import * as functions from 'firebase-functions';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Transaction } from 'firebase-admin/firestore';
import * as crypto from 'crypto';

if (!getApps().length) {
  initializeApp();
}

const db = getFirestore();

function verifySaspaySignature(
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
  if (Math.abs(Math.floor(Date.now() / 1000) - tsSec) > 300) {
    return { valid: false, reason: 'TIMESTAMP_EXPIRED' };
  }

  const signed = Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody]);
  const expectedHex = crypto.createHmac('sha256', secret).update(signed).digest('hex');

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

export const saspayWebhook = functions.https.onRequest(async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  const secret = (process.env.SASPAY_WEBHOOK_SECRET || '').trim();
  const signature = String(req.headers['x-webhook-signature'] || '');
  const timestamp = String(req.headers['x-webhook-timestamp'] || '');

  // Toujours vérifier sur les octets bruts reçus (req.rawBody fourni par Cloud Functions)
  const rawBody = Buffer.isBuffer(req.rawBody)
    ? req.rawBody
    : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}), 'utf8');

  const check = verifySaspaySignature(rawBody, signature, timestamp, secret);
  if (!check.valid) {
    const code = check.reason === 'SASPAY_WEBHOOK_SECRET_NOT_CONFIGURED' ? 500 : 401;
    res.status(code).json({ success: false, error: check.reason });
    return;
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const eventName = String(body.event || req.headers['x-webhook-event'] || 'unknown');
  const eventData = body.data && typeof body.data === 'object' ? body.data : {};

  // Clé d'idempotence déterministe pour éviter le double traitement
  const eventId = crypto
    .createHash('sha256')
    .update(`${timestamp}.${signature}.`)
    .update(rawBody)
    .digest('hex');

  const eventRef = db.collection('saspay_webhook_events').doc(eventId);
  const existing = await eventRef.get();
  if (existing.exists) {
    res.status(200).json({ success: true, received: true, duplicate: true, event: eventName });
    return;
  }

  await eventRef.set({
    eventId,
    event: eventName,
    timestamp,
    signatureHash: eventId.slice(0, 16),
    processedAt: new Date().toISOString(),
  });

  // Mise à jour atomique pour transaction.* (note: ne pas dépendre de la structure exacte de settlement.*)
  const paymentId = String(
    eventData.id || eventData.payment_id || eventData.checkout_session_id || ''
  );

  if (eventName.startsWith('transaction.') && paymentId) {
    let status: 'PENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED' = 'PENDING';
    if (eventName === 'transaction.success') status = 'SUCCESS';
    else if (eventName === 'transaction.failed') status = 'FAILED';
    else if (eventName === 'transaction.cancelled') status = 'CANCELLED';

    const paymentRef = db.collection('saspay_payments').doc(paymentId);
    await db.runTransaction(async (tx: Transaction) => {
      const snap = await tx.get(paymentRef);
      const prev = snap.exists ? snap.data() : {};
      tx.set(
        paymentRef,
        {
          id: paymentId,
          status: prev?.status === 'SUCCESS' ? 'SUCCESS' : status,
          amount: eventData.amount ? String(eventData.amount) : prev?.amount || '0.00',
          charged: eventData.charged ? String(eventData.charged) : prev?.charged || null,
          net_amount: eventData.net_amount ? String(eventData.net_amount) : prev?.net_amount || null,
          fee_charge_mode: eventData.fee_charge_mode || prev?.fee_charge_mode || null,
          currency: eventData.currency || prev?.currency || 'XOF',
          delivered: Boolean(prev?.delivered),
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
    });
  }

  res.status(200).json({ success: true, received: true, duplicate: false, event: eventName });
});
