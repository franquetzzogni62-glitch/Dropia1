import 'dotenv/config';

const SASPAY_BASE = 'https://api.saspay.me/api/v1';

async function main() {
  const apiKey = (process.env.SASPAY_API_KEY || process.env.SASPAY_SECRET_KEY || '').trim();
  const webhookSecret = (process.env.SASPAY_WEBHOOK_SECRET || '').trim();
  const appUrl = (process.env.APP_URL || '').trim();

  console.log('=== Vérification de la configuration SasPay (Dropia) ===');
  console.log(
    `SASPAY_API_KEY        : ${
      apiKey ? `Configurée (${apiKey.startsWith('sk_live_') ? 'LIVE' : 'TEST'})` : 'MANQUANTE'
    }`
  );
  console.log(`SASPAY_WEBHOOK_SECRET : ${webhookSecret ? 'Configuré' : 'MANQUANT'}`);
  console.log(`APP_URL               : ${appUrl || 'NON DEFINI'}`);

  if (appUrl && (!appUrl.startsWith('https://') || appUrl.endsWith('/'))) {
    console.warn('⚠️ APP_URL doit commencer par https:// et ne pas se terminer par /');
  }

  // 1. Test route publique GET /countries/
  try {
    const countriesRes = await fetch(`${SASPAY_BASE}/countries/`, {
      headers: { Accept: 'application/json' },
    });
    const countriesJson: any = await countriesRes.json().catch(() => ({}));
    const list = countriesJson?.data || countriesJson?.results || countriesJson;
    console.log(
      `GET /countries/       : HTTP ${countriesRes.status} (${Array.isArray(list) ? list.length : 0} pays)`
    );
  } catch (err: any) {
    console.error(`GET /countries/       : Échec réseau (${err?.message})`);
  }

  if (!apiKey) {
    console.error('❌ Définissez SASPAY_API_KEY (sk_test_... en dev) dans votre environnement.');
    process.exit(1);
  }

  // 2. Test route authentifiée GET /pricing/my-rates/
  try {
    const ratesRes = await fetch(`${SASPAY_BASE}/pricing/my-rates/`, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
    });
    const ratesJson: any = await ratesRes.json().catch(() => ({}));
    if (ratesRes.ok) {
      console.log(`GET /pricing/my-rates/: HTTP ${ratesRes.status} OK`);
    } else {
      console.error(
        `GET /pricing/my-rates/: HTTP ${ratesRes.status} (${ratesJson?.error?.code || ratesJson?.detail || 'erreur'})`
      );
      process.exit(1);
    }
  } catch (err: any) {
    console.error(`GET /pricing/my-rates/: Échec réseau (${err?.message})`);
    process.exit(1);
  }

  console.log('✅ Configuration SasPay opérationnelle.');
}

main();
