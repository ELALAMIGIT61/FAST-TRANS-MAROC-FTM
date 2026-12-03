// /frontend/app.config.js
// FTM, étape « Cartes et adresses » — « Préparation de la carte dans l'application » (03/12/2026).
// Reprend app.json tel quel (Expo le lit d'abord et le transmet ici dans `config`)
// et ajoute seulement la clé de la carte Android.
// La clé « BiniBinak Android » n'est jamais écrite dans le dépôt : EAS la fournit
// au moment de la fabrication de l'application, par la variable d'environnement
// GOOGLE_MAPS_ANDROID_KEY (environnements development et preview, visibilité Sensitive).
// Elle est restreinte chez Google au package ma.fasttrans.binibinak, à l'empreinte
// SHA-1 de la clé de signature EAS et au seul Maps SDK for Android.
// Pas de Map ID ni de Street View (décision du 03/12/2026 : ils seraient facturés).

module.exports = ({ config }) => {
  const mapsKey = process.env.GOOGLE_MAPS_ANDROID_KEY;

  if (!mapsKey) {
    // Normal sur le Codespace (expo start) ; anormal pendant une fabrication EAS.
    if (process.env.EAS_BUILD) {
      console.warn('[FTM] GOOGLE_MAPS_ANDROID_KEY absente : la carte Android restera grise.');
    }
    return config;
  }

  return {
    ...config,
    android: {
      ...config.android,
      config: {
        ...((config.android && config.android.config) || {}),
        googleMaps: { apiKey: mapsKey },
      },
    },
  };
};
