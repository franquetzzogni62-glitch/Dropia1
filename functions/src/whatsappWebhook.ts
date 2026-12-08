import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import * as crypto from 'crypto';

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

// ⚠️ Le jeton doit correspondre à ce que tu mettras sur le site de Meta
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || 'dropia_whatsapp_verify_2026';

export const whatsappWebhook = functions.https.onRequest(async (req, res) => {
  // 1. VÉRIFICATION (GET) - Meta envoie une requête pour valider l'URL
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === VERIFY_TOKEN) {
      console.log('✅ Webhook vérifié par Meta');
      res.status(200).send(challenge);
    } else {
      console.error('❌ Échec de la vérification du webhook');
      res.status(403).send('Forbidden');
    }
    return;
  }

  // 2. RÉCEPTION DES MESSAGES (POST)
  if (req.method === 'POST') {
    // Vérification de la signature (Sécurité)
    const signature = req.headers['x-hub-signature-256'] as string;
    const APP_SECRET = process.env.META_APP_SECRET;

    if (signature && APP_SECRET) {
      const expected = 'sha256=' + crypto
        .createHmac('sha256', APP_SECRET)
        .update(JSON.stringify(req.body))
        .digest('hex');

      if (signature !== expected) {
        console.error('❌ Signature invalide');
        res.status(401).send('Invalid signature');
        return;
      }
    }

    const body = req.body;

    if (body.object === 'whatsapp_business_account') {
      for (const entry of body.entry || []) {
        const wabaId = entry.id;

        // Trouver l'agence liée à ce WABA dans Firestore
        const agencesSnap = await db.collection('agences')
          .where('whatsapp.wabaId', '==', wabaId)
          .limit(1)
          .get();

        if (!agencesSnap.empty) {
          const agenceId = agencesSnap.docs[0].id;

          for (const change of entry.changes || []) {
            if (change.field === 'messages') {
              const messages = change.value?.messages || [];
              for (const msg of messages) {
                // Sauvegarder le message entrant
                await db.collection('whatsapp_messages').add({
                  agenceId,
                  wabaId,
                  from: msg.from,
                  type: msg.type,
                  text: msg.text?.body || null,
                  timestamp: msg.timestamp,
                  dateCreation: admin.firestore.FieldValue.serverTimestamp(),
                });
                console.log('📩 Message WhatsApp reçu et sauvegardé');
              }
            }
          }
        }
      }
    }
    res.status(200).send('OK');
    return;
  }

  res.status(405).send('Method not allowed');
});
