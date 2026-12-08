/**
 * Client SasPay Dropia — communique exclusivement avec les routes serveur `/api/saspay/*`.
 * Aucune clé API secrète (`sk_test_...` / `sk_live_...`) n'est stockée ni transmise depuis le navigateur.
 */

export type SaspayPaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED';

export interface SaspayApiError {
  httpStatus?: number;
  code?: string;
  message: string;
  retryable?: boolean;
  fieldErrors?: Record<string, string[]>;
  ipNotWhitelisted?: boolean;
  currencyCountryMismatch?: boolean;
  insufficientBalance?: boolean;
  prepaymentOtpMissing?: boolean;
  idempotencyConflict?: boolean;
}

export interface CreateSaspaySessionParams {
  amount: number;
  currency?: string;
  country?: string;
  description: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  returnUrl?: string;
  fee_charge_mode?: 'ADD_ON' | 'DEDUCTED';
  metadata?: Record<string, any>;
}

export interface CreateSaspaySoftpayParams {
  amount: number;
  currency?: string;
  country: string;
  network: string;
  description: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  otp?: string;
  fee_charge_mode?: 'ADD_ON' | 'DEDUCTED';
  metadata?: Record<string, any>;
  idempotencyKey: string;
}

export interface SaspaySessionResult {
  success: boolean;
  mode?: 'checkout' | 'softpay';
  checkoutUrl: string;
  sessionId: string;
  paymentId?: string;
  reference?: string;
  status?: SaspayPaymentStatus;
  requiresRedirect?: boolean;
  requiresOtpConfirmation?: boolean;
  instructions?: string;
  charged?: string;
  net_amount?: string;
  currency?: string;
  error?: string;
  apiError?: SaspayApiError;
}

export interface SaspayVerifyResult {
  success: boolean;
  status: SaspayPaymentStatus;
  canDeliver: boolean;
  alreadyDelivered?: boolean;
  amount?: string;
  charged?: string;
  net_amount?: string;
  fee_charge_mode?: 'ADD_ON' | 'DEDUCTED';
  currency?: string;
  raw?: any;
  error?: SaspayApiError;
}

export interface SaspayPayoutParams {
  amount: number;
  currency: string;
  country: string;
  method: string;
  phone: string;
  description: string;
  customerEmail?: string;
  firstName?: string;
  lastName?: string;
  idempotencyKey: string;
}

export function generateIdempotencyKey(prefix = 'dropia'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
}

function normalizeError(httpStatus: number, json: any, fallback: string): SaspayApiError {
  if (json?.error && typeof json.error === 'object') {
    return {
      httpStatus: json.error.httpStatus || httpStatus,
      code: json.error.code,
      message: json.error.message || fallback,
      retryable: Boolean(json.error.retryable),
      fieldErrors: json.error.fieldErrors,
      ipNotWhitelisted: Boolean(json.error.ipNotWhitelisted),
      currencyCountryMismatch: Boolean(json.error.currencyCountryMismatch),
      insufficientBalance: Boolean(json.error.insufficientBalance),
      prepaymentOtpMissing: Boolean(json.error.prepaymentOtpMissing),
      idempotencyConflict: Boolean(json.error.idempotencyConflict),
    };
  }
  return {
    httpStatus,
    message: typeof json?.error === 'string' ? json.error : fallback,
    retryable: httpStatus === 429,
  };
}

export class SaspayClientService {
  /**
   * Création d'une session de paiement hébergée SasPay (POST /checkout-sessions/)
   */
  static async createCheckoutSession(params: CreateSaspaySessionParams): Promise<SaspaySessionResult> {
    const formattedAmount = Number(params.amount).toFixed(2);
    const currency = params.currency || 'XOF';
    const customerName = params.customerName?.trim() || 'Client Dropia';
    const customerEmail = params.customerEmail?.trim() || 'contact@dropia.com';

    try {
      const res = await fetch('/api/saspay/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: formattedAmount,
          currency,
          country: params.country,
          description: params.description,
          customerName,
          customerEmail,
          customerPhone: params.customerPhone || '',
          returnUrl: params.returnUrl,
          fee_charge_mode: params.fee_charge_mode,
          metadata: params.metadata,
        }),
      });

      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success && json?.checkoutUrl) {
        return {
          success: true,
          mode: 'checkout',
          checkoutUrl: json.checkoutUrl,
          sessionId: json.sessionId || json.reference || '',
          reference: json.reference || json.slug,
          status: json.status || 'PENDING',
          requiresRedirect: true,
          charged: json.charged,
          net_amount: json.net_amount,
          currency: json.currency || currency,
          instructions: json.instructions,
        };
      }

      const apiError = normalizeError(res.status, json, "Impossible d'initialiser le paiement SasPay.");
      return {
        success: false,
        checkoutUrl: '',
        sessionId: '',
        error: apiError.message,
        apiError,
      };
    } catch (err: any) {
      return {
        success: false,
        checkoutUrl: '',
        sessionId: '',
        error: err?.message || 'Erreur réseau lors de la communication avec le serveur Dropia.',
      };
    }
  }

  /**
   * Initiation d'un paiement Softpay (POST /payments/softpay/) avec Idempotency-Key obligatoire.
   * Attention : checkoutUrl peut être vide (push USSD direct) ou non vide (Wave/Orange/Djamo/Carte).
   */
  static async createSoftpayPayment(params: CreateSaspaySoftpayParams): Promise<SaspaySessionResult> {
    const formattedAmount = Number(params.amount).toFixed(2);

    try {
      const res = await fetch('/api/saspay/softpay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': params.idempotencyKey,
        },
        body: JSON.stringify({
          amount: formattedAmount,
          currency: params.currency || 'XOF',
          country: params.country,
          network: params.network,
          description: params.description,
          customerName: params.customerName,
          customerEmail: params.customerEmail,
          customerPhone: params.customerPhone,
          otp: params.otp,
          fee_charge_mode: params.fee_charge_mode,
          metadata: params.metadata,
          idempotencyKey: params.idempotencyKey,
        }),
      });

      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        return {
          success: true,
          mode: 'softpay',
          paymentId: json.paymentId,
          sessionId: json.paymentId || json.sessionId || '',
          reference: json.reference || json.paymentId,
          checkoutUrl: json.checkoutUrl || '',
          status: json.status || 'PENDING',
          requiresRedirect: Boolean(json.checkoutUrl),
          requiresOtpConfirmation: Boolean(json.requiresOtpConfirmation),
          instructions: json.instructions,
          charged: json.charged,
          net_amount: json.net_amount,
          currency: json.currency || params.currency || 'XOF',
        };
      }

      const apiError = normalizeError(res.status, json, "Échec de l'initialisation Softpay.");
      return {
        success: false,
        checkoutUrl: '',
        sessionId: '',
        error: apiError.message,
        apiError,
      };
    } catch (err: any) {
      return {
        success: false,
        checkoutUrl: '',
        sessionId: '',
        error: err?.message || 'Erreur réseau lors du paiement Softpay.',
      };
    }
  }

  /**
   * Confirmation OTP après push Softpay (POST /payments/{payment_id}/confirm-otp/)
   */
  static async confirmSoftpayOtp(
    paymentId: string,
    otp: string
  ): Promise<{ success: boolean; status?: SaspayPaymentStatus; error?: SaspayApiError }> {
    const res = await fetch('/api/saspay/confirm-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentId, otp }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.success) {
      return { success: true, status: json.status || 'PENDING' };
    }
    return {
      success: false,
      error: normalizeError(res.status, json, 'Échec de validation du code OTP.'),
    };
  }

  /**
   * Relance d'un paiement échoué sans créer de nouvelle transaction (POST /payments/{payment_id}/retry/)
   */
  static async retryPayment(
    paymentId: string,
    idempotencyKey: string
  ): Promise<{ success: boolean; status?: SaspayPaymentStatus; checkoutUrl?: string; error?: SaspayApiError }> {
    const res = await fetch('/api/saspay/retry', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({ paymentId, idempotencyKey }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.success) {
      return {
        success: true,
        status: json.status || 'PENDING',
        checkoutUrl: json.checkoutUrl || '',
      };
    }
    return {
      success: false,
      error: normalizeError(res.status, json, 'Impossible de relancer ce paiement.'),
    };
  }

  /**
   * Vérification stricte avant livraison via GET /api/saspay/verify
   */
  static async verifyPayment(
    id: string,
    type: 'payment' | 'checkout_session' | 'auto' = 'auto'
  ): Promise<SaspayVerifyResult> {
    if (!id) {
      return {
        success: false,
        status: 'PENDING',
        canDeliver: false,
        error: { message: 'Identifiant de paiement manquant.' },
      };
    }

    try {
      const res = await fetch(
        `/api/saspay/verify?id=${encodeURIComponent(id)}&type=${encodeURIComponent(type)}`
      );
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        return {
          success: true,
          status: json.status || 'PENDING',
          canDeliver: Boolean(json.canDeliver),
          alreadyDelivered: Boolean(json.alreadyDelivered),
          amount: json.amount,
          charged: json.charged,
          net_amount: json.net_amount,
          fee_charge_mode: json.fee_charge_mode,
          currency: json.currency,
          raw: json.data,
        };
      }
      return {
        success: false,
        status: 'PENDING',
        canDeliver: false,
        error: normalizeError(res.status, json, 'Erreur lors de la vérification du paiement.'),
      };
    } catch (err: any) {
      return {
        success: false,
        status: 'PENDING',
        canDeliver: false,
        error: { message: err?.message || 'Erreur réseau lors de la vérification.' },
      };
    }
  }

  /**
   * Compatibilité checkStatus -> s'appuie désormais sur verifyPayment
   */
  static async checkStatus(sessionId: string): Promise<{ success: boolean; status: string; raw?: any }> {
    const res = await this.verifyPayment(sessionId, 'auto');
    return { success: res.success, status: res.status, raw: res };
  }

  /**
   * Verrouillage serveur de livraison unique après statut SUCCESS
   */
  static async markDelivered(id: string): Promise<{ success: boolean; alreadyDelivered?: boolean; error?: SaspayApiError }> {
    try {
      const res = await fetch('/api/saspay/mark-delivered', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        return { success: true, alreadyDelivered: Boolean(json.alreadyDelivered) };
      }
      return {
        success: false,
        error: normalizeError(res.status, json, 'Livraison refusée par le serveur.'),
      };
    } catch (err: any) {
      return { success: false, error: { message: err?.message || 'Erreur réseau.' } };
    }
  }

  /**
   * Initialisation d'un retrait (POST /payouts/initialize/) avec Idempotency-Key
   */
  static async initializePayout(params: SaspayPayoutParams): Promise<{
    success: boolean;
    payoutId?: string;
    status?: SaspayPaymentStatus;
    charged?: string;
    net_amount?: string;
    serverIpNotice?: string;
    data?: any;
    error?: SaspayApiError;
  }> {
    try {
      const res = await fetch('/api/saspay/payout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': params.idempotencyKey,
        },
        body: JSON.stringify({
          amount: Number(params.amount).toFixed(2),
          currency: params.currency,
          country: params.country,
          method: params.method,
          telephone: params.phone,
          description: params.description,
          customerEmail: params.customerEmail,
          firstName: params.firstName,
          lastName: params.lastName,
          idempotencyKey: params.idempotencyKey,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        return {
          success: true,
          payoutId: json.payoutId || json.data?.id,
          status: json.status || 'PENDING',
          charged: json.charged,
          net_amount: json.net_amount,
          data: json.data,
        };
      }
      return {
        success: false,
        serverIpNotice: json?.serverIpNotice,
        error: normalizeError(res.status, json, 'Échec lors de l’initialisation du retrait.'),
      };
    } catch (err: any) {
      return {
        success: false,
        error: { message: err?.message || 'Erreur réseau lors du retrait.' },
      };
    }
  }

  /**
   * Vérification d'un retrait (GET /payouts/{payout_id}/verify/)
   */
  static async verifyPayout(payoutId: string): Promise<{
    success: boolean;
    status?: SaspayPaymentStatus;
    data?: any;
    error?: SaspayApiError;
  }> {
    const res = await fetch(`/api/saspay/payout-verify?payoutId=${encodeURIComponent(payoutId)}`);
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.success) {
      return { success: true, status: json.status, data: json.data };
    }
    return {
      success: false,
      error: normalizeError(res.status, json, 'Impossible de vérifier le retrait.'),
    };
  }

  /**
   * Vérification de configuration serveur SasPay (/api/saspay/config-check)
   */
  static async checkConfig(): Promise<any> {
    const res = await fetch('/api/saspay/config-check');
    return res.json().catch(() => ({ success: false }));
  }
}
