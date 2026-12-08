import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { doc, runTransaction } from 'firebase/firestore';
import { db } from '../firebase/config';
import { useAuth } from '../context/AuthContext';
import { DropiaDatabaseService } from '../services/dropiaService';
import {
  SaspayClientService,
  generateIdempotencyKey,
  type SaspayVerifyResult,
  type SaspayPaymentStatus,
} from '../services/saspayClient';
import {
  ShieldCheck,
  ExternalLink,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Lock,
  ArrowRight,
  Sparkles,
  Smartphone,
  RefreshCw,
  CreditCard,
  KeyRound,
  RotateCcw,
} from 'lucide-react';
import type { TransactionFinanciere } from '../types';

const PENDING_TX_STORAGE_KEY = 'dropia_pending_saspay_tx';

const SOFTPAY_NETWORKS = [
  { country: 'CI', network: 'wave_ci', label: 'Wave Côte d\'Ivoire' },
  { country: 'CI', network: 'orange_ci', label: 'Orange Money CI' },
  { country: 'CI', network: 'mtn_ci', label: 'MTN MoMo CI' },
  { country: 'CI', network: 'moov_ci', label: 'Moov Money CI' },
  { country: 'SN', network: 'wave_sn', label: 'Wave Sénégal' },
  { country: 'SN', network: 'orange_sn', label: 'Orange Money SN' },
  { country: 'BJ', network: 'mtn_bj', label: 'MTN MoMo Bénin' },
  { country: 'BJ', network: 'moov_bj', label: 'Moov Money Bénin' },
];

export default function PaiementPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { profile, updateProfile } = useAuth();

  const planId = (searchParams.get('plan') || 'pro').toLowerCase();
  const cycle = searchParams.get('cycle') || 'mensuel';
  const type = searchParams.get('type') || 'abonnement';
  const statusParam = searchParams.get('status');
  const sessionIdParam =
    searchParams.get('session_id') || searchParams.get('payment_id') || searchParams.get('id');

  const getTarifStrict = () => {
    if (type === 'recharge') {
      const montantParam = parseInt(searchParams.get('montant') || '20000', 10);
      return Math.max(montantParam || 20000, 200);
    }
    if (planId === 'starter') {
      return cycle === 'annuel' ? 50000 : 5000;
    }
    if (planId === 'business') {
      return cycle === 'annuel' ? 102000 : 10200;
    }
    return cycle === 'annuel' ? 55000 : 5500;
  };

  const montantStrict = getTarifStrict();

  const getNomPlan = () => {
    if (planId === 'starter') return 'Starter Agence';
    if (planId === 'business') return 'Business Scale';
    return 'Pro Agence';
  };

  const [paymentFlow, setPaymentFlow] = useState<'checkout' | 'softpay'>('checkout');
  const [etat, setEtat] = useState<'chargement' | 'pret' | 'succes' | 'echec' | 'erreur'>('chargement');
  const [checkoutUrl, setCheckoutUrl] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [sessionRef, setSessionRef] = useState('');
  const [paymentStatus, setPaymentStatus] = useState<SaspayPaymentStatus>('PENDING');
  const [messageErreur, setMessageErreur] = useState('');
  const [dateExpiration, setDateExpiration] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [accountingInfo, setAccountingInfo] = useState<{
    charged?: string;
    net_amount?: string;
    currency?: string;
  }>({});

  // Softpay inputs & OTP state
  const [softpayNetwork, setSoftpayNetwork] = useState('wave_ci');
  const [softpayPhone, setSoftpayPhone] = useState(profile?.telephone || '+225');
  const [prepaymentOtp, setPrepaymentOtp] = useState('');
  const [postPushOtp, setPostPushOtp] = useState('');
  const [needsOtpConfirm, setNeedsOtpConfirm] = useState(false);
  const [softpayInstructions, setSoftpayInstructions] = useState('');
  const [softpaySubmitting, setSoftpaySubmitting] = useState(false);

  // Une clé d'idempotence par intention (conservée sur les retries réseau)
  const softpayIdempotencyRef = useRef<string>(generateIdempotencyKey('sp'));
  const retryIdempotencyRef = useRef<string>(generateIdempotencyKey('retry'));
  const pollingRef = useRef<NodeJS.Timeout | null>(null);
  const pollingDelayRef = useRef<number>(4000);
  const deliveringRef = useRef<boolean>(false);

  // 1. Détection d'un retour depuis return_url : TOUJOURS vérifier via GET /verify avant de livrer !
  useEffect(() => {
    let pendingId = sessionIdParam || '';
    let pendingType: 'payment' | 'checkout_session' | 'auto' = 'auto';

    if (!pendingId) {
      try {
        const stored = sessionStorage.getItem(PENDING_TX_STORAGE_KEY);
        if (stored) {
          const parsed = JSON.parse(stored);
          pendingId = parsed.id || '';
          pendingType = parsed.flow === 'softpay' ? 'payment' : 'checkout_session';
        }
      } catch {}
    }

    if (statusParam && pendingId) {
      // Retour de redirection : ne JAMAIS livrer sur la foi du paramètre URL `status=success`
      setSessionId(pendingId);
      setSessionRef(pendingId);
      setEtat('pret');
      verifyAndMaybeDeliver(pendingId, pendingType);
      return () => {
        if (pollingRef.current) clearInterval(pollingRef.current);
      };
    }

    if (paymentFlow === 'checkout') {
      initierPortailSaspay();
    }

    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current);
    };
  }, [statusParam]);

  // 2. Polling résilient du statut vérifié (respecte 429 backoff et stoppe sur états finaux)
  useEffect(() => {
    if (!sessionId || etat !== 'pret') return;

    const runPoll = async () => {
      const flowType = paymentFlow === 'softpay' ? 'payment' : 'auto';
      const check = await SaspayClientService.verifyPayment(sessionId, flowType);

      if (check.error?.httpStatus === 429) {
        // Espacer les appels sur 429 sans boucler
        if (pollingRef.current) clearInterval(pollingRef.current);
        pollingDelayRef.current = Math.min(pollingDelayRef.current * 2, 30000);
        pollingRef.current = setInterval(runPoll, pollingDelayRef.current);
        return;
      }

      if (check.error?.httpStatus === 401 || check.error?.httpStatus === 403 || check.error?.httpStatus === 410) {
        if (pollingRef.current) clearInterval(pollingRef.current);
        setMessageErreur(check.error.message);
        setEtat('erreur');
        return;
      }

      if (!check.success) return;
      setPaymentStatus(check.status);

      if (check.status === 'SUCCESS') {
        if (pollingRef.current) clearInterval(pollingRef.current);
        await finaliserPaiementSaspay(sessionId, check);
      } else if (check.status === 'FAILED' || check.status === 'CANCELLED') {
        if (pollingRef.current) clearInterval(pollingRef.current);
        setEtat('echec');
      }
    };

    pollingRef.current = setInterval(runPoll, pollingDelayRef.current);
    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current);
    };
  }, [sessionId, etat, paymentFlow]);

  const verifyAndMaybeDeliver = async (
    targetId: string,
    targetType: 'payment' | 'checkout_session' | 'auto' = 'auto'
  ) => {
    setIsVerifying(true);
    try {
      const check = await SaspayClientService.verifyPayment(targetId, targetType);
      if (!check.success) {
        if (check.error?.httpStatus === 410 || check.error?.httpStatus === 401 || check.error?.httpStatus === 403) {
          setMessageErreur(check.error.message);
          setEtat('erreur');
        }
        return;
      }

      setPaymentStatus(check.status);
      if (check.status === 'SUCCESS') {
        await finaliserPaiementSaspay(targetId, check);
      } else if (check.status === 'FAILED' || check.status === 'CANCELLED') {
        setEtat('echec');
      }
    } finally {
      setIsVerifying(false);
    }
  };

  // Initialisation Checkout Hébergé (POST /checkout-sessions/)
  const initierPortailSaspay = async () => {
    setEtat('chargement');
    setMessageErreur('');

    try {
      const returnUrl = `${window.location.origin}/paiement?status=return&type=${type}&plan=${planId}&cycle=${cycle}&montant=${montantStrict}`;
      const description =
        type === 'abonnement'
          ? `Abonnement Dropia Plan ${getNomPlan()} (${cycle === 'annuel' ? 'Annuel' : 'Mensuel'})`
          : `Rechargement Portefeuille Dropia (${montantStrict.toLocaleString('fr-FR')} FCFA)`;

      const result = await SaspayClientService.createCheckoutSession({
        amount: montantStrict,
        currency: 'XOF',
        description,
        customerName: profile?.nom || profile?.nomBoutique || profile?.nomAgence || 'Client Dropia',
        customerEmail: profile?.email || 'contact@dropia.com',
        customerPhone: profile?.telephone || '',
        returnUrl,
        metadata: {
          planId,
          cycle,
          type,
          userId: profile?.uid || 'anon',
        },
      });

      if (!result.success || !result.checkoutUrl) {
        throw new Error(result.error || "Impossible d'initialiser la session Checkout SasPay.");
      }

      setCheckoutUrl(result.checkoutUrl);
      setSessionId(result.sessionId);
      setSessionRef(result.reference || result.sessionId);
      setPaymentStatus('PENDING');
      setEtat('pret');

      try {
        sessionStorage.setItem(
          PENDING_TX_STORAGE_KEY,
          JSON.stringify({ id: result.sessionId, flow: 'checkout' })
        );
      } catch {}

      const isInIframe = typeof window !== 'undefined' && window.self !== window.top;
      if (!isInIframe) {
        window.location.href = result.checkoutUrl;
      }
    } catch (err: any) {
      setMessageErreur(err.message || 'Erreur lors de la création de la session SasPay.');
      setEtat('erreur');
    }
  };

  // Initiation Softpay Direct Push (POST /payments/softpay/)
  const handleInitSoftpay = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessageErreur('');
    setSoftpaySubmitting(true);

    const netObj = SOFTPAY_NETWORKS.find((n) => n.network === softpayNetwork) || SOFTPAY_NETWORKS[0];
    const description =
      type === 'abonnement'
        ? `Abonnement Dropia ${getNomPlan()} (${cycle})`
        : `Rechargement Portefeuille Dropia (${montantStrict} FCFA)`;

    try {
      const result = await SaspayClientService.createSoftpayPayment({
        amount: montantStrict,
        currency: 'XOF',
        country: netObj.country,
        network: netObj.network,
        description,
        customerName: profile?.nom || profile?.nomBoutique || profile?.nomAgence || 'Client Dropia',
        customerEmail: profile?.email || 'contact@dropia.com',
        customerPhone: softpayPhone,
        otp: prepaymentOtp.trim() || undefined,
        metadata: { planId, cycle, type, userId: profile?.uid || 'anon' },
        idempotencyKey: softpayIdempotencyRef.current,
      });

      if (!result.success) {
        if (result.apiError?.prepaymentOtpMissing) {
          setMessageErreur('Ce réseau exige un code OTP généré au préalable par le client.');
        } else if (result.apiError?.idempotencyConflict) {
          setMessageErreur(result.apiError.message);
        } else {
          setMessageErreur(result.error || "Échec de l'envoi Softpay.");
        }
        return;
      }

      const id = result.paymentId || result.sessionId;
      setSessionId(id);
      setSessionRef(result.reference || id);
      setCheckoutUrl(result.checkoutUrl || '');
      setNeedsOtpConfirm(Boolean(result.requiresOtpConfirmation));
      setSoftpayInstructions(result.instructions || '');
      setPaymentStatus(result.status || 'PENDING');
      setEtat('pret');

      try {
        sessionStorage.setItem(PENDING_TX_STORAGE_KEY, JSON.stringify({ id, flow: 'softpay' }));
      } catch {}

      // Si checkout_url non vide (Wave, Orange Money, Djamo, Carte), redirection obligatoire
      if (result.checkoutUrl) {
        const isInIframe = typeof window !== 'undefined' && window.self !== window.top;
        if (!isInIframe) {
          window.location.href = result.checkoutUrl;
        }
      }
    } finally {
      setSoftpaySubmitting(false);
    }
  };

  const handleConfirmPostPushOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionId || !postPushOtp.trim()) return;
    setIsVerifying(true);
    setMessageErreur('');
    try {
      const res = await SaspayClientService.confirmSoftpayOtp(sessionId, postPushOtp.trim());
      if (!res.success) {
        setMessageErreur(res.error?.message || 'Code OTP invalide.');
        return;
      }
      await verifyAndMaybeDeliver(sessionId, 'payment');
    } finally {
      setIsVerifying(false);
    }
  };

  const handleRetryFailedPayment = async () => {
    if (!sessionId) {
      softpayIdempotencyRef.current = generateIdempotencyKey('sp');
      setEtat('pret');
      return;
    }
    setIsVerifying(true);
    setMessageErreur('');
    try {
      const res = await SaspayClientService.retryPayment(sessionId, retryIdempotencyRef.current);
      if (res.success) {
        setPaymentStatus(res.status || 'PENDING');
        if (res.checkoutUrl) setCheckoutUrl(res.checkoutUrl);
        setEtat('pret');
      } else {
        setMessageErreur(res.error?.message || 'Relance impossible. Veuillez créer un nouveau paiement.');
      }
    } finally {
      setIsVerifying(false);
    }
  };

  // Livraison strictement conditionnée à `status === 'SUCCESS'` + unicité atomique en base
  const finaliserPaiementSaspay = async (txId: string, verified: SaspayVerifyResult) => {
    if (verified.status !== 'SUCCESS') {
      return;
    }
    if (deliveringRef.current) return;
    deliveringRef.current = true;

    try {
      // 1. Verrou serveur (vérifie que le statut côté SasPay est bien SUCCESS et non déjà livré)
      const serverLock = await SaspayClientService.markDelivered(txId);
      if (!serverLock.success) {
        throw new Error(serverLock.error?.message || 'Livraison refusée : paiement non confirmé.');
      }

      // 2. Contrôle d'unicité côté Firestore via transaction atomique
      const paymentDocRef = doc(db, 'saspay_payments', txId);
      const alreadyDeliveredInDb = await runTransaction(db, async (tx) => {
        const snap = await tx.get(paymentDocRef);
        if (snap.exists() && snap.data()?.delivered === true) {
          return true;
        }
        tx.set(
          paymentDocRef,
          {
            id: txId,
            referenceId: sessionRef || txId,
            flow: paymentFlow,
            status: 'SUCCESS',
            amount: verified.amount || montantStrict.toFixed(2),
            charged: verified.charged || verified.amount || montantStrict.toFixed(2),
            net_amount: verified.net_amount || verified.amount || montantStrict.toFixed(2),
            fee_charge_mode: verified.fee_charge_mode || 'ADD_ON',
            currency: verified.currency || 'XOF',
            delivered: true,
            deliveredAt: new Date().toISOString(),
            userId: profile?.uid || 'anon',
            type,
            planId,
            cycle,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
        return false;
      });

      setAccountingInfo({
        charged: verified.charged || verified.amount || montantStrict.toFixed(2),
        net_amount: verified.net_amount || verified.amount || montantStrict.toFixed(2),
        currency: verified.currency || 'XOF',
      });

      // Nettoyer la session en attente
      try {
        sessionStorage.removeItem(PENDING_TX_STORAGE_KEY);
      } catch {}

      if (alreadyDeliveredInDb || serverLock.alreadyDelivered) {
        // Déjà livré précédemment : afficher le succès sans créditer/activer une seconde fois
        setEtat('succes');
        return;
      }

      // 3. Activer le service ou créditer le portefeuille (1 seule fois)
      if (type === 'abonnement') {
        const validPlan = planId === 'business' ? 'business' : planId === 'starter' ? 'starter' : 'pro';
        const resMaj = await DropiaDatabaseService.updatePlanAbonnement(
          profile?.uid || '',
          validPlan,
          cycle === 'annuel' ? 'annuel' : 'mensuel'
        );
        setDateExpiration(resMaj.dateExpiration);

        if (profile) {
          await updateProfile({
            plan: validPlan,
            planStatut: 'actif',
          });
        }
      } else if (type === 'recharge') {
        const netCredit = Number(verified.net_amount || verified.amount || montantStrict);
        if (profile) {
          const nouveauSolde = (profile.soldeWallet || 0) + netCredit;
          await updateProfile({ soldeWallet: nouveauSolde });
        }
      }

      // 4. Enregistrer la écriture comptable avec `net_amount` / `charged`
      const montantComptable = Number(verified.net_amount || verified.amount || montantStrict);
      const txRecord: Omit<TransactionFinanciere, 'id'> = {
        type: type === 'abonnement' ? 'abonnement_saas' : 'frais_livraison',
        montant: montantComptable,
        devise: 'XOF',
        destinataireType: profile?.role === 'ecommercant' ? 'ecommercant' : 'agence',
        destinataireId: profile?.uid || 'user_anon',
        referencePaiement: txId,
        date: new Date().toISOString(),
        statut: 'complete',
      };
      await DropiaDatabaseService.creerTransaction(txRecord).catch(() => {});

      setEtat('succes');
    } catch (err: any) {
      deliveringRef.current = false;
      setMessageErreur(err.message || "Erreur lors de la validation du paiement.");
      setEtat('erreur');
    }
  };

  // 1. ÉCRAN DE SUCCÈS (uniquement après vérification SUCCESS)
  if (etat === 'succes') {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4">
        <div className="bg-white border border-slate-200 rounded-3xl p-8 max-w-md w-full text-center shadow-xl space-y-6">
          <div className="w-16 h-16 bg-emerald-50 rounded-2xl flex items-center justify-center mx-auto border border-emerald-200 text-emerald-600">
            <CheckCircle2 className="w-9 h-9" strokeWidth={2} />
          </div>

          <div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-bold mb-2">
              <ShieldCheck className="w-4 h-4" />
              Statut Vérifié SasPay : SUCCESS
            </div>
            <h1 className="text-xl font-black text-slate-900 tracking-tight">
              {type === 'abonnement' ? 'Abonnement Activé avec Succès !' : 'Portefeuille Rechargé !'}
            </h1>
            <p className="text-xs text-slate-500 mt-1">
              {type === 'abonnement'
                ? `Votre plan ${getNomPlan()} est désormais actif et opérationnel.`
                : `Votre solde a été crédité de ${Number(accountingInfo.net_amount || montantStrict).toLocaleString('fr-FR')} FCFA.`}
            </p>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 text-xs text-left space-y-2">
            <div className="flex justify-between items-center">
              <span className="text-slate-500">Déboursé client (charged) :</span>
              <strong className="text-slate-900 font-mono">
                {accountingInfo.charged || montantStrict.toFixed(2)} {accountingInfo.currency || 'XOF'}
              </strong>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-slate-500">Net crédité (net_amount) :</span>
              <strong className="text-emerald-700 font-mono">
                {accountingInfo.net_amount || montantStrict.toFixed(2)} {accountingInfo.currency || 'XOF'}
              </strong>
            </div>
            {type === 'abonnement' && (
              <>
                <div className="flex justify-between items-center">
                  <span className="text-slate-500">Formule :</span>
                  <span className="font-bold text-slate-900">{getNomPlan()}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-500">Cycle :</span>
                  <span className="capitalize text-slate-800 font-medium">{cycle}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-500">Statut :</span>
                  <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px] flex items-center gap-1">
                    <Sparkles className="w-3 h-3" />
                    ACTIF
                  </span>
                </div>
                {dateExpiration && (
                  <div className="flex justify-between items-center pt-2 border-t border-slate-200 text-[11px]">
                    <span className="text-slate-500">Valable jusqu&apos;au :</span>
                    <span className="font-mono text-slate-700 font-semibold">
                      {new Date(dateExpiration).toLocaleDateString('fr-FR', {
                        day: '2-digit',
                        month: 'long',
                        year: 'numeric',
                      })}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>

          <button
            onClick={() => navigate(profile?.role === 'ecommercant' ? '/portail' : '/dashboard')}
            className="w-full py-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs transition shadow-md flex items-center justify-center gap-2 cursor-pointer"
          >
            <span>Accéder à mon tableau de bord</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  // 2. ÉCRAN D'ÉCHEC OU ANNULATION (FAILED / CANCELLED)
  if (etat === 'echec') {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4">
        <div className="bg-white border border-slate-200 rounded-3xl p-8 max-w-md w-full text-center shadow-xl space-y-6">
          <div className="w-16 h-16 bg-amber-50 rounded-2xl flex items-center justify-center mx-auto border border-amber-200 text-amber-600">
            <AlertCircle className="w-9 h-9" strokeWidth={2} />
          </div>

          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              Paiement non abouti ({paymentStatus})
            </h1>
            <p className="text-xs text-slate-600 mt-2">
              La transaction n&apos;a pas atteint le statut SUCCESS. Aucun abonnement ou crédit n&apos;a été activé.
            </p>
            {messageErreur && (
              <p className="text-xs text-red-600 mt-2 bg-red-50 p-3 rounded-xl border border-red-200 text-left">
                {messageErreur}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            {paymentFlow === 'softpay' && paymentStatus === 'FAILED' && (
              <button
                onClick={handleRetryFailedPayment}
                disabled={isVerifying}
                className="w-full py-3 rounded-xl bg-[#1E40AF] hover:bg-blue-800 text-white font-bold text-xs transition cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <RotateCcw className="w-4 h-4" />
                Relancer le paiement existant
              </button>
            )}
            <button
              onClick={() => {
                softpayIdempotencyRef.current = generateIdempotencyKey('sp');
                retryIdempotencyRef.current = generateIdempotencyKey('retry');
                setSessionId('');
                setCheckoutUrl('');
                if (paymentFlow === 'checkout') initierPortailSaspay();
                else setEtat('pret');
              }}
              className="w-full py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs transition cursor-pointer flex items-center justify-center gap-2"
            >
              <RefreshCw className="w-4 h-4" />
              Nouveau paiement
            </button>
            <button
              onClick={() => navigate(-1)}
              className="w-full py-2.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs transition cursor-pointer"
            >
              Retourner
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 3. ÉCRAN D'ERREUR TECHNIQUE / CONFIGURATION
  if (etat === 'erreur') {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4">
        <div className="bg-white border border-slate-200 rounded-3xl p-8 max-w-md w-full text-center shadow-xl space-y-6">
          <div className="w-16 h-16 bg-red-50 rounded-2xl flex items-center justify-center mx-auto border border-red-200 text-red-600">
            <AlertCircle className="w-9 h-9" strokeWidth={2} />
          </div>

          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              Portail de paiement SasPay
            </h1>
            <p className="text-xs text-red-600 mt-2 bg-red-50 p-3 rounded-xl border border-red-200 text-left font-mono">
              {messageErreur || "Impossible d'établir la connexion avec SasPay."}
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <button
              onClick={() => {
                if (paymentFlow === 'checkout') initierPortailSaspay();
                else setEtat('pret');
              }}
              className="w-full py-3 rounded-xl bg-[#1E40AF] hover:bg-blue-800 text-white font-bold text-xs transition cursor-pointer flex items-center justify-center gap-2"
            >
              <RefreshCw className="w-4 h-4" />
              Réessayer
            </button>
            <button
              onClick={() => navigate(-1)}
              className="w-full py-2.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs transition cursor-pointer"
            >
              Retourner
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 4. ÉCRAN PRINCIPAL DE PAIEMENT (CHOIX CHECKOUT HÉBERGÉ vs SOFTPAY PUSH)
  return (
    <div className="min-h-screen bg-[#0d162a] text-slate-100 flex items-center justify-center p-4 selection:bg-blue-600 selection:text-white">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 max-w-lg w-full text-center shadow-2xl space-y-5 relative overflow-hidden">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-950/80 text-blue-400 border border-blue-800/80 text-xs font-bold uppercase tracking-wider">
            <Lock className="w-3.5 h-3.5 text-blue-400" />
            Passerelle Officielle SasPay
          </div>
          <h1 className="text-2xl font-black text-white tracking-tight">Finalisez votre Paiement</h1>
          <p className="text-xs text-slate-400 max-w-sm mx-auto">
            La livraison est activée uniquement après confirmation vérifiée du statut{' '}
            <span className="font-mono text-emerald-400">SUCCESS</span>.
          </p>
        </div>

        {/* Sélecteur Checkout hébergé vs Softpay direct */}
        <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-950 border border-slate-800 text-xs">
          <button
            type="button"
            onClick={() => {
              setPaymentFlow('checkout');
              setMessageErreur('');
              if (!checkoutUrl) initierPortailSaspay();
            }}
            className={`py-2 px-3 rounded-lg font-bold transition cursor-pointer flex items-center justify-center gap-1.5 ${
              paymentFlow === 'checkout'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <CreditCard className="w-3.5 h-3.5" />
            <span>Page Hébergée</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setPaymentFlow('softpay');
              setMessageErreur('');
              setEtat('pret');
            }}
            className={`py-2 px-3 rounded-lg font-bold transition cursor-pointer flex items-center justify-center gap-1.5 ${
              paymentFlow === 'softpay'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span>Push Mobile (Softpay)</span>
          </button>
        </div>

        {/* Récapitulatif */}
        <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 text-xs text-left space-y-2">
          <div className="flex justify-between items-center">
            <span className="text-slate-400">Prestation :</span>
            <strong className="text-white font-semibold">
              {type === 'abonnement' ? `Abonnement Dropia ${getNomPlan()}` : 'Rechargement de portefeuille'}
            </strong>
          </div>
          <div className="flex justify-between items-center pt-2 border-t border-slate-800">
            <span className="text-slate-400 font-medium">Montant à régler :</span>
            <span className="font-mono font-black text-emerald-400 text-lg">
              {montantStrict.toLocaleString('fr-FR')} FCFA
            </span>
          </div>
        </div>

        {messageErreur && (
          <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-300 text-xs text-left">
            {messageErreur}
          </div>
        )}

        {/* Contenu Checkout Hébergé */}
        {paymentFlow === 'checkout' && (
          <div className="space-y-3 pt-1">
            {etat === 'chargement' ? (
              <div className="py-8 flex flex-col items-center justify-center gap-3">
                <Loader2 className="w-8 h-8 animate-spin text-[#1E40AF]" />
                <span className="text-xs text-slate-400 font-medium">
                  Génération de votre session sécurisée SasPay...
                </span>
              </div>
            ) : (
              <>
                {checkoutUrl && (
                  <a
                    href={checkoutUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full py-4 px-6 rounded-2xl bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-700 hover:from-blue-500 hover:to-indigo-600 text-white font-black text-sm tracking-wide shadow-xl shadow-blue-900/40 flex items-center justify-center gap-3 transition cursor-pointer"
                  >
                    <span>Ouvrir la Page de Paiement SasPay</span>
                    <ExternalLink className="w-4 h-4 shrink-0" />
                  </a>
                )}

                <div className="p-3 rounded-xl bg-blue-950/40 border border-blue-900/40 text-xs text-slate-300 space-y-2">
                  <div className="flex items-center justify-center gap-2 text-blue-400 font-semibold">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                    <span>Statut actuel : {paymentStatus}</span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Après validation sur SasPay, cliquez ci-dessous pour vérifier le statut officiel.
                  </p>
                  <button
                    type="button"
                    onClick={() => sessionId && verifyAndMaybeDeliver(sessionId, 'checkout_session')}
                    disabled={isVerifying || !sessionId}
                    className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs transition inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isVerifying ? 'animate-spin' : ''}`} />
                    <span>{isVerifying ? 'Vérification...' : 'Vérifier le paiement'}</span>
                  </button>
                </div>

                {sessionRef && (
                  <div className="text-[10px] text-slate-500 font-mono">
                    Réf. Session SasPay : {sessionRef}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Contenu Softpay Push Direct */}
        {paymentFlow === 'softpay' && (
          <div className="space-y-4 text-left">
            <form onSubmit={handleInitSoftpay} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Réseau Mobile Money
                </label>
                <select
                  value={softpayNetwork}
                  onChange={(e) => {
                    setSoftpayNetwork(e.target.value);
                    softpayIdempotencyRef.current = generateIdempotencyKey('sp');
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white text-xs"
                >
                  {SOFTPAY_NETWORKS.map((n) => (
                    <option key={n.network} value={n.network}>
                      {n.label} ({n.network})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Numéro Mobile Money (format international)
                </label>
                <input
                  type="text"
                  value={softpayPhone}
                  onChange={(e) => {
                    setSoftpayPhone(e.target.value);
                    softpayIdempotencyRef.current = generateIdempotencyKey('sp');
                  }}
                  placeholder="+2250700000000"
                  required
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Code OTP préalable (si requis par votre réseau)
                </label>
                <input
                  type="text"
                  value={prepaymentOtp}
                  onChange={(e) => setPrepaymentOtp(e.target.value)}
                  placeholder="Optionnel selon réseau"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono text-xs"
                />
              </div>

              <button
                type="submit"
                disabled={softpaySubmitting}
                className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs transition cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {softpaySubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Envoi de la demande Softpay...</span>
                  </>
                ) : (
                  <span>Envoyer la demande Mobile Money</span>
                )}
              </button>
            </form>

            {sessionId && (
              <div className="p-3 rounded-xl bg-blue-950/40 border border-blue-900/40 text-xs space-y-2.5 text-center">
                <div className="text-blue-400 font-semibold">
                  Statut : {paymentStatus} ({sessionId})
                </div>
                {softpayInstructions && (
                  <p className="text-[11px] text-slate-300">{softpayInstructions}</p>
                )}

                {checkoutUrl && (
                  <a
                    href={checkoutUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs inline-flex items-center justify-center gap-2"
                  >
                    <span>Finaliser sur le lien SasPay</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}

                {needsOtpConfirm && (
                  <form onSubmit={handleConfirmPostPushOtp} className="flex gap-2 pt-1">
                    <input
                      type="text"
                      value={postPushOtp}
                      onChange={(e) => setPostPushOtp(e.target.value)}
                      placeholder="Code OTP reçu"
                      className="flex-1 px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-white text-xs font-mono"
                    />
                    <button
                      type="submit"
                      disabled={isVerifying}
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs flex items-center gap-1"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>Valider OTP</span>
                    </button>
                  </form>
                )}

                <button
                  type="button"
                  onClick={() => verifyAndMaybeDeliver(sessionId, 'payment')}
                  disabled={isVerifying}
                  className="px-4 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isVerifying ? 'animate-spin' : ''}`} />
                  <span>Vérifier le paiement</span>
                </button>
              </div>
            )}
          </div>
        )}

        <div className="pt-2">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="text-xs text-slate-500 hover:text-slate-300 transition cursor-pointer"
          >
            ← Annuler et revenir
          </button>
        </div>
      </div>
    </div>
  );
}
