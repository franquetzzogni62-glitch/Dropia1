import type { WhatsAppConfig, Colis } from '../types';

export class DropiaWhatsAppService {
  private static LOCAL_STORAGE_KEY = 'dropia_whatsapp_config';

  /**
   * Récupère la configuration actuelle de WhatsApp Business
   */
  static async getConfig(): Promise<WhatsAppConfig> {
    try {
      const res = await fetch('/api/whatsapp/status');
      if (res.ok) {
        const json = await res.json();
        if (json?.data) {
          localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(json.data));
          return json.data;
        }
      }
    } catch {}

    // Fallback local
    try {
      const saved = localStorage.getItem(this.LOCAL_STORAGE_KEY);
      if (saved) return JSON.parse(saved);
    } catch {}

    return {
      connected: false,
      displayPhoneNumber: '+221 77 845 12 90',
      businessName: 'Dropia Logistics Express',
      phoneNumberId: '109283746501928',
      wabaId: '987654321012345',
      autoCaptureOrders: true,
      sendTrackingLink: true,
      sendOtpOnDelivery: true,
      status: 'disconnected',
      qualityRating: 'GREEN',
      mode: 'embedded',
      totalMessagesSent: 42,
      totalOrdersCaptured: 18
    };
  }

  /**
   * Statut en temps réel
   */
  static async getStatus(): Promise<{ success: boolean; data?: WhatsAppConfig }> {
    try {
      const cfg = await this.getConfig();
      return { success: true, data: cfg };
    } catch {
      return { success: false };
    }
  }

  /**
   * Connexion à l'API Meta Cloud / WhatsApp Business
   */
  static async connect(params: {
    mode?: 'embedded' | 'api_key' | 'managed';
    phone?: string;
    name?: string;
    phoneNumberId?: string;
    wabaId?: string;
    accessToken?: string;
    autoCaptureOrders?: boolean;
    sendTrackingLink?: boolean;
    sendOtpOnDelivery?: boolean;
  }): Promise<{ success: boolean; data?: WhatsAppConfig; error?: string }> {
    try {
      const res = await fetch('/api/whatsapp/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params)
      });
      const json = await res.json();
      if (json?.success && json?.data) {
        localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(json.data));
        return { success: true, data: json.data };
      }
      return { success: false, error: json?.error || 'Échec de connexion Meta Cloud API' };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Erreur réseau vers Meta API' };
    }
  }

  /**
   * Déconnexion de l'API WhatsApp
   */
  static async disconnect(): Promise<boolean> {
    try {
      await fetch('/api/whatsapp/disconnect', { method: 'POST' });
      const current = await this.getConfig();
      current.connected = false;
      current.status = 'disconnected';
      localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(current));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Envoi d'un message test de validation
   */
  static async sendTestMessage(telephone: string): Promise<{ success: boolean; messageId?: string; error?: string }> {
    try {
      const res = await fetch('/api/whatsapp/send-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: telephone,
          message: `👋 Bonjour ! Ceci est un message test envoyé depuis votre compte WhatsApp Business officiel connecté à Dropia Logistics.\n\n✓ Webhooks Dropia : Actifs\n✓ Envoi des liens de suivi : Opérationnel\n✓ Codes OTP Anti-fraude : Activés`
        })
      });
      const json = await res.json();
      return { success: json?.success, messageId: json?.messageId, error: json?.error };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Erreur d\'envoi' };
    }
  }

  /**
   * Envoi automatique du lien de suivi GPS WhatsApp
   */
  static async sendTrackingNotification(colis: Colis, trackingUrl: string): Promise<boolean> {
    try {
      const message = `🚚 *DROPIA LOGISTICS - SUIVI DE COMMANDE*\n\nBonjour *${colis.nomClient}*,\nVotre colis n° *${colis.trackingNumber}* (${colis.nomBoutique || 'Boutique Partenaire'}) est en cours de livraison.\n\n📍 *Suivez votre livreur en direct sur la carte :*\n${trackingUrl}\n\n💵 Montant à payer à la livraison : *${colis.montantCOD.toLocaleString('fr-FR')} FCFA*.\nMerci pour votre confiance !`;

      await fetch('/api/whatsapp/send-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: colis.telephoneClient,
          type: 'tracking',
          message
        })
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Envoi automatique du code OTP Anti-Fraude
   */
  static async sendDeliveryOtp(colis: Colis, otpCode: string): Promise<boolean> {
    try {
      const message = `🔐 *DROPIA - CODE DE CONFIRMATION DE LIVRAISON*\n\nBonjour *${colis.nomClient}*,\nVotre livreur est à votre adresse pour le colis n° *${colis.trackingNumber}*.\n\n👉 Votre code secret de réception : *${otpCode}*\n\nNe communiquez ce code au livreur qu'après avoir inspecté et reçu votre colis.`;

      await fetch('/api/whatsapp/send-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: colis.telephoneClient,
          type: 'otp',
          message
        })
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Simulation de capture automatique d'une commande WhatsApp
   */
  static async simulateIncomingOrder(payload?: {
    clientName?: string;
    clientPhone?: string;
    address?: string;
    item?: string;
    amount?: number;
  }): Promise<any> {
    const res = await fetch('/api/whatsapp/simulate-incoming', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {})
    });
    return res.json();
  }
}
