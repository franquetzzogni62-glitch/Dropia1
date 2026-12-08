import React, { useState, useRef } from 'react';
import {
  ArrowUpRight,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ShieldCheck,
  Info,
  RefreshCw,
} from 'lucide-react';
import { SaspayClientService, generateIdempotencyKey } from '../../services/saspayClient';

interface RetraitModalProps {
  onClose: () => void;
  maxBalance: number;
  onSuccess: (amount: number) => void;
}

const PAYOUT_COUNTRIES = [
  { code: 'CI', label: "Côte d'Ivoire", currency: 'XOF' },
  { code: 'SN', label: 'Sénégal', currency: 'XOF' },
  { code: 'BJ', label: 'Bénin', currency: 'XOF' },
  { code: 'TG', label: 'Togo', currency: 'XOF' },
  { code: 'BF', label: 'Burkina Faso', currency: 'XOF' },
  { code: 'CM', label: 'Cameroun', currency: 'XAF' },
  { code: 'CG', label: 'Congo', currency: 'XAF' },
  { code: 'GN', label: 'Guinée', currency: 'GNF' },
  { code: 'CD', label: 'RD Congo', currency: 'CDF' },
];

export const RetraitModal: React.FC<RetraitModalProps> = ({ onClose, maxBalance, onSuccess }) => {
  const [montant, setMontant] = useState(10000);
  const [country, setCountry] = useState('CI');
  const [currency, setCurrency] = useState('XOF');
  const [operateur, setOperateur] = useState<'wave' | 'orange' | 'mtn' | 'moov'>('wave');
  const [phone, setPhone] = useState('+22507');
  const [isLoading, setIsLoading] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [serverIpNotice, setServerIpNotice] = useState('');
  const [successData, setSuccessData] = useState<any>(null);
  const [payoutStatus, setPayoutStatus] = useState('PENDING');

  // Une clé d'idempotence fixe par intention de retrait (identique lors des retries réseau)
  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey('payout'));

  const resetIdempotencyForNewIntention = () => {
    idempotencyKeyRef.current = generateIdempotencyKey('payout');
  };

  const handleCountryChange = (newCountry: string) => {
    setCountry(newCountry);
    const found = PAYOUT_COUNTRIES.find((c) => c.code === newCountry);
    if (found) setCurrency(found.currency);
    resetIdempotencyForNewIntention();
  };

  const handleRetrait = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setServerIpNotice('');

    if (!phone.trim() || phone.trim().length < 8) {
      setErrorMsg('Veuillez saisir un numéro de téléphone Mobile Money valide.');
      return;
    }

    if (montant <= 0) {
      setErrorMsg('Veuillez saisir un montant positif.');
      return;
    }

    if (montant > maxBalance && maxBalance > 0) {
      setErrorMsg(
        `Le montant demandé dépasse votre solde disponible (${maxBalance.toLocaleString('fr-FR')} ${currency}).`
      );
      return;
    }

    setIsLoading(true);
    try {
      const res = await SaspayClientService.initializePayout({
        amount: montant,
        currency,
        country,
        method: operateur,
        phone,
        description: `Retrait Mobile Money Dropia vers ${phone}`,
        idempotencyKey: idempotencyKeyRef.current,
      });

      if (!res.success) {
        if (res.serverIpNotice || res.error?.ipNotWhitelisted) {
          setServerIpNotice(
            res.serverIpNotice ||
              "L'IP du serveur doit être ajoutée à la liste blanche (IP Whitelist) dans app.saspay.me."
          );
        }
        throw new Error(res.error?.message || "Échec lors de l'initialisation du retrait.");
      }

      setSuccessData(res.data || { id: res.payoutId });
      setPayoutStatus(res.status || 'PENDING');
      onSuccess(montant);
    } catch (err: any) {
      setErrorMsg(err.message || 'Erreur lors du décaissement SasPay.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerifyPayout = async () => {
    const payoutId = successData?.id;
    if (!payoutId) return;
    setIsVerifying(true);
    try {
      const res = await SaspayClientService.verifyPayout(String(payoutId));
      if (res.success && res.status) {
        setPayoutStatus(res.status);
      } else if (res.error) {
        setErrorMsg(res.error.message);
      }
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
      <form
        onSubmit={handleRetrait}
        className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-slate-200 text-xs"
      >
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-700 flex items-center justify-center font-bold">
              <ArrowUpRight className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900 text-sm">Demande de Décaissement / Retrait</h3>
              <span className="text-[10px] text-slate-500">
                Envoi sécurisé vers Mobile Money (SasPay Payouts)
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 p-1 rounded cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {serverIpNotice && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-1">
            <div className="flex items-center gap-1.5 font-bold">
              <Info className="w-4 h-4 text-amber-600 shrink-0" />
              <span>IP Whitelist requise sur SasPay (403)</span>
            </div>
            <p className="text-[11px] leading-relaxed">{serverIpNotice}</p>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {successData ? (
          <div className="py-5 text-center space-y-3">
            <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
            <h4 className="font-bold text-slate-900 text-sm">
              Décaissement initié ({payoutStatus})
            </h4>
            <p className="text-slate-600 text-xs">
              Versement de{' '}
              <strong>
                {montant.toLocaleString('fr-FR')} {currency}
              </strong>{' '}
              vers {phone} ({operateur.toUpperCase()} / {country}).
            </p>
            <div className="flex items-center justify-center gap-2 pt-2">
              {successData?.id && (
                <button
                  type="button"
                  onClick={handleVerifyPayout}
                  disabled={isVerifying}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isVerifying ? 'animate-spin' : ''}`} />
                  <span>Vérifier le statut</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs cursor-pointer"
              >
                Fermer
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-700 font-semibold mb-1">Pays du bénéficiaire</label>
                <select
                  value={country}
                  onChange={(e) => handleCountryChange(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-slate-900 text-xs"
                >
                  {PAYOUT_COUNTRIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label} ({c.code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-700 font-semibold mb-1">
                  Devise (sans conversion)
                </label>
                <input
                  type="text"
                  value={currency}
                  readOnly
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 font-mono font-bold text-slate-700 text-xs"
                />
              </div>
            </div>

            <div>
              <div className="flex justify-between items-center mb-1">
                <label className="text-slate-700 font-semibold">Montant à retirer ({currency})</label>
                <span className="text-[11px] text-slate-500">
                  Solde : {maxBalance.toLocaleString('fr-FR')} {currency}
                </span>
              </div>
              <input
                type="number"
                step="100"
                min="200"
                value={montant}
                onChange={(e) => {
                  setMontant(Number(e.target.value));
                  resetIdempotencyForNewIntention();
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-semibold mb-1">Opérateur Bénéficiaire</label>
              <div className="grid grid-cols-4 gap-2">
                {[
                  { id: 'wave', label: 'Wave' },
                  { id: 'orange', label: 'Orange' },
                  { id: 'mtn', label: 'MTN' },
                  { id: 'moov', label: 'Moov' },
                ].map((op) => (
                  <button
                    key={op.id}
                    type="button"
                    onClick={() => {
                      setOperateur(op.id as any);
                      resetIdempotencyForNewIntention();
                    }}
                    className={`p-2 rounded-lg border text-center font-bold text-xs transition cursor-pointer ${
                      operateur === op.id
                        ? 'border-blue-600 bg-blue-50 text-blue-800 shadow-2xs'
                        : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {op.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-slate-700 font-semibold mb-1">
                Numéro Mobile Money du Bénéficiaire
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  resetIdempotencyForNewIntention();
                }}
                placeholder="+2250700000000"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
            </div>

            <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-200 text-[11px] text-slate-600 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                Opération protégée côté serveur par clé d&apos;idempotence et liste blanche IP SasPay.
              </span>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-2.5 rounded-lg bg-[#1E40AF] hover:bg-blue-800 text-white font-bold text-xs shadow-xs transition cursor-pointer flex items-center justify-center gap-2"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Traitement du décaissement...</span>
                </>
              ) : (
                <span>
                  Confirmer le retrait de {montant.toLocaleString('fr-FR')} {currency}
                </span>
              )}
            </button>
          </div>
        )}
      </form>
    </div>
  );
};
