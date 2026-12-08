import * as admin from 'firebase-admin';

if (!admin.apps.length) {
  admin.initializeApp();
}

export { whatsappWebhook } from './whatsappWebhook';
export { saspayWebhook } from './saspayWebhook';
