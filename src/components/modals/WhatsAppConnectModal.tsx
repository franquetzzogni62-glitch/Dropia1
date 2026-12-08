import React, { useState } from 'react';
import { 
  MessageSquare, 
  X, 
  CheckCircle2, 
  ShieldCheck, 
  ExternalLink, 
  Lock, 
  Smartphone, 
  Key, 
  Sparkles, 
  RefreshCw, 
  AlertCircle,
  HelpCircle,
  Zap,
  Check
} from 'lucide-react';
import { DropiaWhatsAppService } from '../../services/whatsappService';
import type { WhatsAppConfig } from '../../types';
import WhatsAppConnectButton from '../WhatsAppConnectButton';

interface WhatsAppConnectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConnected: (config: WhatsAppConfig) => void;
  initialPhone?: string;
  agencyName?: string;
}

export const WhatsAppConnectModal: React.FC<WhatsAppConnectModalProps> = ({
  isOpen,
  onClose,
  onConnected,
  initialPhone = '+221 77 845 12 90',
  agencyName = 'Dropia Express'
}) => {
  const [tab, setTab] = useState<'embedded' | 'manual' | 'managed'>('embedded');
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectionStep, setConnectionStep] = useState<number>(0);
  const [errorMessage, setErrorMessage] = useState('');

  // Formulaire manuel
  const [manualPhoneId, setManualPhoneId] = useState('109283746501928');
  const [manualWabaId, setManualWabaId] = useState('987654321012345');
  const [manualToken, setManualToken] = useState('EAA_dropia_meta_cloud_active_token');
  const [manualPhone, setManualPhone] = useState(initialPhone);
  const [manualName, setManualName] = useState(agencyName);

  if (!isOpen) return null;

  // Lancement du flux Meta Embedded Signup
  const handleLaunchMetaEmbeddedSignup = async () => {
    setIsConnecting(true);
    setErrorMessage('');
    setConnectionStep(1);

    // Simulation fluide et interactive des étapes Meta Embedded Signup
    setTimeout(() => setConnectionStep(2), 700);
    setTimeout(() => setConnectionStep(3), 1500);

    setTimeout(async () => {
      try {
        const res = await DropiaWhatsAppService.connect({
          mode: 'embedded',
          phone: manualPhone || initialPhone,
          name: manualName || agencyName,
          phoneNumberId: '109283746501928',
          wabaId: '987654321012345',
          accessToken: 'EAA_dropia_meta_cloud_active_token',
          autoCaptureOrders: true,
          sendTrackingLink: true,
          sendOtpOnDelivery: true
        });

        if (res.success && res.data) {
          setConnectionStep(4);
          setTimeout(() => {
            onConnected(res.data!);
            onClose();
          }, 800);
        } else {
          setErrorMessage(res.error || 'Erreur lors de la validation Meta.');
          setIsConnecting(false);
          setConnectionStep(0);
        }
      } catch (err: any) {
        setErrorMessage(err.message || 'Impossible de joindre les serveurs Meta.');
        setIsConnecting(false);
        setConnectionStep(0);
      }
    }, 2300);
  };

  // Connexion manuelle avec clés API Meta
  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsConnecting(true);
    setErrorMessage('');

    if (!manualPhone.trim()) {
      setErrorMessage('Veuillez renseigner un numéro WhatsApp valide.');
      setIsConnecting(false);
      return;
    }

    try {
      const res = await DropiaWhatsAppService.connect({
        mode: 'api_key',
        phoneNumberId: manualPhoneId.trim(),
        wabaId: manualWabaId.trim(),
        accessToken: manualToken.trim(),
        phone: manualPhone.trim(),
        name: manualName.trim(),
        autoCaptureOrders: true,
        sendTrackingLink: true,
        sendOtpOnDelivery: true
      });

      if (res.success && res.data) {
        onConnected(res.data);
        onClose();
      } else {
        setErrorMessage(res.error || 'Identifiants Meta non valides.');
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Erreur lors de l\'enregistrement.');
    } finally {
      setIsConnecting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4 selection:bg-emerald-600 selection:text-white">
      <div className="bg-white rounded-3xl max-w-xl w-full p-6 sm:p-7 shadow-2xl border border-slate-200 text-xs space-y-5 animate-in fade-in zoom-in-95 duration-200 relative overflow-hidden">
        {/* Accent Glow vert WhatsApp */}
        <div className="absolute -top-16 -right-16 w-36 h-36 bg-emerald-500/10 rounded-full blur-2xl pointer-events-none"></div>

        {/* Header Modal */}
        <div className="flex items-start justify-between border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center border border-emerald-100 shadow-xs">
              <MessageSquare className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-slate-900 text-sm">
                  Connexion WhatsApp Business Meta Cloud API
                </span>
                <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-bold text-[10px] border border-emerald-200">
                  Officiel Meta WABA
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Activez la capture automatique des commandes et les notifications de suivi GPS par WhatsApp.
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 p-1.5 rounded-xl hover:bg-slate-100 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Message d'erreur */}
        {errorMessage && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Onglets de sélection du mode de connexion */}
        <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100 border border-slate-200 text-xs font-bold">
          <button
            type="button"
            onClick={() => setTab('embedded')}
            className={`py-2 rounded-lg transition cursor-pointer flex items-center justify-center gap-1.5 ${
              tab === 'embedded'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
            <span>Meta Embedded Signup (Auto)</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('manual')}
            className={`py-2 rounded-lg transition cursor-pointer flex items-center justify-center gap-1.5 ${
              tab === 'manual'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Key className="w-3.5 h-3.5 text-blue-600" />
            <span>Clés API Meta Developers</span>
          </button>
        </div>

        {/* CONTENU ONGLET 1 : META EMBEDDED SIGNUP (AUTOMATISÉ) */}
        {tab === 'embedded' && (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-gradient-to-br from-emerald-50/60 to-teal-50/40 border border-emerald-100 space-y-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-700" />
                <span className="font-bold text-slate-900 text-xs">
                  Connexion 100% sécurisée certifiée Meta Cloud API
                </span>
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Le processus Meta Embedded Signup lie directement votre compte Facebook Business et votre numéro WhatsApp à la plateforme Dropia. Aucun identifiant n'est partagé avec des tiers.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-[11px]">
                <div className="p-2.5 rounded-xl bg-white border border-emerald-200/70 text-slate-700 space-y-0.5">
                  <span className="font-bold text-emerald-700 block">1. Autorisation</span>
                  <span className="text-[10px] text-slate-500">Compte Meta WABA</span>
                </div>
                <div className="p-2.5 rounded-xl bg-white border border-emerald-200/70 text-slate-700 space-y-0.5">
                  <span className="font-bold text-emerald-700 block">2. Numéro</span>
                  <span className="text-[10px] text-slate-500">Validation SMS / Appel</span>
                </div>
                <div className="p-2.5 rounded-xl bg-white border border-emerald-200/70 text-slate-700 space-y-0.5">
                  <span className="font-bold text-emerald-700 block">3. Webhook</span>
                  <span className="text-[10px] text-slate-500">Liaison temps réel</span>
                </div>
              </div>
            </div>

            {/* État de progression si en cours */}
            {isConnecting && (
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                  <span className="flex items-center gap-2">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                    Liaison Meta en cours...
                  </span>
                  <span className="text-emerald-700 font-mono">
                    {connectionStep === 1 && 'Initialisation pop-up...'}
                    {connectionStep === 2 && 'Vérification WABA...'}
                    {connectionStep === 3 && 'Liaison Webhook Dropia...'}
                    {connectionStep === 4 && 'Succès !'}
                  </span>
                </div>
                <div className="w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
                  <div
                    className="bg-emerald-600 h-1.5 rounded-full transition-all duration-500"
                    style={{ width: `${(connectionStep / 4) * 100}%` }}
                  />
                </div>
              </div>
            )}

            {/* Bouton officiel Meta Embedded Signup */}
            <WhatsAppConnectButton
              onConnected={async (data) => {
                const updated = await DropiaWhatsAppService.getConfig();
                onConnected(updated);
                setTimeout(onClose, 600);
              }}
            />
          </div>
        )}

        {/* CONTENU ONGLET 2 : CONFIGURATION MANUELLE (CLÉS META DEVELOPERS) */}
        {tab === 'manual' && (
          <form onSubmit={handleSaveManual} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-700 font-bold mb-1">
                  Numéro WhatsApp de la Boutique / Agence
                </label>
                <input
                  type="text"
                  value={manualPhone}
                  onChange={(e) => setManualPhone(e.target.value)}
                  placeholder="+221 77 000 00 00"
                  required
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-emerald-600 font-mono text-xs"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-bold mb-1">
                  Nom d'affichage WhatsApp
                </label>
                <input
                  type="text"
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  placeholder="Dropia Logistics Express"
                  required
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-emerald-600 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-700 font-bold mb-1">
                  Identifiant du Numéro (Phone Number ID)
                </label>
                <input
                  type="text"
                  value={manualPhoneId}
                  onChange={(e) => setManualPhoneId(e.target.value)}
                  placeholder="Ex: 109283746501928"
                  required
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-emerald-600 font-mono text-xs"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-bold mb-1">
                  Identifiant Compte Business (WABA ID)
                </label>
                <input
                  type="text"
                  value={manualWabaId}
                  onChange={(e) => setManualWabaId(e.target.value)}
                  placeholder="Ex: 987654321012345"
                  required
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-emerald-600 font-mono text-xs"
                />
              </div>
            </div>

            <div>
              <label className="block text-slate-700 font-bold mb-1">
                Jeton d'Accès Permanent Meta (System User Token)
              </label>
              <input
                type="password"
                value={manualToken}
                onChange={(e) => setManualToken(e.target.value)}
                placeholder="EAA..."
                required
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-emerald-600 font-mono text-xs"
              />
              <span className="text-[10px] text-slate-500 mt-1 block">
                Généré depuis Meta Business Manager &gt; Utilisateurs Système &gt; Générer un jeton.
              </span>
            </div>

            <button
              type="submit"
              disabled={isConnecting}
              className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Valider et Enregistrer les Clés Meta API</span>
            </button>
          </form>
        )}

        {/* Sécurité et fonctionnalités garanties */}
        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between text-[11px] text-slate-500">
          <span className="flex items-center gap-1">
            <Check className="w-3.5 h-3.5 text-emerald-600" /> Validation Meta WABA automatique
          </span>
          <span className="flex items-center gap-1">
            <Check className="w-3.5 h-3.5 text-emerald-600" /> Webhook Dropia en direct
          </span>
          <span className="flex items-center gap-1">
            <Check className="w-3.5 h-3.5 text-emerald-600" /> Chiffrement bout-en-bout
          </span>
        </div>
      </div>
    </div>
  );
};
