// /frontend/src/screens/admin/AdminSettingsScreen.tsx
// FTM A1 — Ecran « Réglages » de l'admin : modifier sans migration les
// valeurs des regles de fonctionnement (ecarts entre missions, delais
// d'annulation, rayons de diffusion). Chaque changement est confirme puis
// pris en compte immediatement par le serveur.

import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import BackButton from '../../components/BackButton';
import { showMessage, confirmAction } from '../../utils/dialogs';
import {
  getAppSettings,
  updateAppSetting,
  cleanServerMessage,
  getSmsCreditState,
  type AppSetting,
  type SmsCreditState,
} from '../../services/settingsService';
// Etape « Cartes et adresses » : choix de recherche d'adresse par agglomeration (migration 086)
import { getLookupZones, setZoneLookupMode, type LookupZone } from '../../services/googleUsageService';
import { VEHICLE_CATEGORIES } from '../../constants/vehicleCategories';

type Group = {
  prefix: string;
  title: string;
  help: string;
  short: string;
  unit: string;
  max: number;
  // valeur minimale autorisee (0 par defaut)
  min?: number;
  // Lot 4 (A8) : avertissement ajoute a la confirmation (reglages SMS)
  warning?: string;
};

// Lot 4 (A8) : reglages individuels (adresses, SMS de connexion), regroupes par
// rubrique avec un libelle clair (avant : rubrique « Autres reglages », libelle
// technique). Les limites reprennent celles controlees par le serveur.
type SingleSetting = { key: string; label: string; unit: string; min: number; max: number };
type SingleSection = { id: string; title: string; help: string; warning?: string; items: SingleSetting[] };

// Etape « Cartes et adresses » (maquette des reglages v2 validee le 03/12/2026) :
// « Mode de saisie (0, 1 ou 2) » (migration 078) n'est lu par aucun ecran ni aucune
// fonction : retire de l'ecran, garde dans la base (decision du 02/12/2026).
const HIDDEN_KEYS = new Set(['address_entry_mode']);

// Choix « qui cherche l'adresse », dans l'ordre decide (decision 9.1)
const LOOKUP_LABELS = ['Téléphone seulement (gratuit)', 'Téléphone d’abord, puis Google', 'Google seulement'];

const SINGLE_SECTIONS: SingleSection[] = [
  {
    id: 'address_lookup',
    title: 'Recherche d’adresse',
    help: 'Qui cherche l’adresse tapée par le client : le téléphone (gratuit) ou Google (payant, compté). Le client confirme toujours le point sur la carte.',
    items: [
      { key: 'pin_move_requery_m', label: 'Déplacement de l’épingle avant une nouvelle recherche du quartier', unit: 'm', min: 100, max: 5000 },
      { key: 'pin_requery_max_per_address', label: 'Nombre maxi de recherches adresses par épingle (1 = une seule, à la confirmation)', unit: '', min: 0, max: 3 },
      { key: 'pickup_dropoff_min_distance_m', label: 'Distance chargement – livraison sous laquelle le client vérifie', unit: 'm', min: 0, max: 5000 },
    ],
  },
  {
    id: 'google_calls',
    title: 'Appels à Google',
    help: 'Plafonds, protections et alertes des appels payants à Google (service d’adresses et service de trajets). Le détail de la consommation est dans « Consommation Google ».',
    warning: 'Attention : ce réglage agit sur la dépense Google Maps et sur les recherches d’adresse de tous les clients.',
    items: [
      { key: 'google_geocode_daily_cap', label: 'Plafond par jour, service d’adresses', unit: 'appels', min: 0, max: 10000 },
      { key: 'google_routes_daily_cap', label: 'Plafond par jour, service de trajets', unit: 'appels', min: 0, max: 10000 },
      { key: 'google_calls_per_user_hour', label: 'Appels au plus par compte et par heure', unit: 'appels', min: 5, max: 500 },
      { key: 'google_overruns_before_block', label: 'Dépassements en 24 h avant un blocage de 24 h', unit: '', min: 1, max: 10 },
      { key: 'google_alert_threshold_1', label: 'Premier seuil d’alerte (sous le second)', unit: '%', min: 10, max: 100 },
      { key: 'google_alert_threshold_2', label: 'Second seuil d’alerte (au-dessus du premier)', unit: '%', min: 10, max: 100 },
      { key: 'google_cache_days', label: 'Durée du carnet des réponses de Google', unit: 'jours', min: 1, max: 30 },
      { key: 'google_usage_detail_days', label: 'Conservation du détail des appels par compte', unit: 'jours', min: 30, max: 365 },
    ],
  },
  {
    id: 'addresses',
    title: 'Adresses',
    help: 'Saisie et conservation des adresses des clients.',
    items: [
      { key: 'saved_addresses_max', label: 'Adresses enregistrées par client', unit: '', min: 1, max: 20 },
      { key: 'saved_addresses_unused_months', label: 'Effacement d’une adresse inutilisée', unit: 'mois', min: 1, max: 120 },
      { key: 'learned_point_max_distance_m', label: 'Distance max. pour apprendre le point', unit: 'm', min: 10, max: 10000 },
      { key: 'learned_point_max_age_minutes', label: 'Ancienneté max. de la position du chauffeur', unit: 'min', min: 1, max: 1440 },
      { key: 'google_data_retention_days', label: 'Effacement des données Google après la mission', unit: 'jours', min: 1, max: 30 },
    ],
  },
  {
    id: 'sms',
    title: 'SMS de connexion',
    help: 'Envoi des codes de connexion par SMS. Mode : 0 = AdaSMS seul, 1 = AdaSMS + secours automatique, 2 = secours seul. Le secours n’est utilisé que s’il est configuré.',
    warning: 'Attention : ce réglage agit sur la connexion par SMS de tous les utilisateurs.',
    items: [
      { key: 'sms_mode', label: 'Mode d’envoi (0, 1 ou 2)', unit: '', min: 0, max: 2 },
      { key: 'sms_breaker_failures', label: 'Disjoncteur : échecs AdaSMS consécutifs', unit: '', min: 1, max: 20 },
      { key: 'sms_breaker_minutes', label: 'Disjoncteur : durée du passage au secours', unit: 'min', min: 1, max: 1440 },
      { key: 'sms_timeout_primary_ms', label: 'Délai d’attente AdaSMS sans secours', unit: 'ms', min: 500, max: 4500 },
      { key: 'sms_timeout_with_fallback_ms', label: 'Délai d’attente AdaSMS avec secours', unit: 'ms', min: 500, max: 3000 },
      { key: 'sms_resend_fallback_from', label: 'Renvoi du code par le secours à partir de l’envoi n°', unit: '', min: 2, max: 10 },
      { key: 'sms_resend_window_minutes', label: 'Fenêtre de comptage des renvois', unit: 'min', min: 1, max: 120 },
      { key: 'sms_log_retention_months', label: 'Effacement du journal des SMS', unit: 'mois', min: 1, max: 24 },
    ],
  },
  // Lot 2 (B5, migration 082) : alerte de credit SMS bas
  {
    id: 'sms_credit',
    title: 'Alerte crédit SMS (AdaSMS)',
    help: 'Le crédit du compte AdaSMS est lu toutes les heures. Les administrateurs sont prévenus sous le seuil d’alerte (puis rappel régulier), sous le seuil critique, et si AdaSMS refuse la clé. Surveillance : 1 = activée, 0 = arrêtée.',
    items: [
      { key: 'sms_credit_check_enabled', label: 'Surveillance (1 ou 0)', unit: '', min: 0, max: 1 },
      { key: 'sms_credit_alert_threshold', label: 'Seuil d’alerte', unit: 'SMS', min: 1, max: 100000 },
      { key: 'sms_credit_critical_threshold', label: 'Seuil critique', unit: 'SMS', min: 0, max: 100000 },
      { key: 'sms_credit_reminder_hours', label: 'Rappel tant que le crédit reste bas', unit: 'h', min: 1, max: 168 },
    ],
  },
];

// Lot 2 (B5) : ligne d'etat du credit SMS en tete de la rubrique
function smsCreditLine(state: SmsCreditState | null): string {
  if (!state || !state.ok_at || state.sms_remaining === null) {
    return state?.checked_at
      ? `Crédit AdaSMS : non lu (dernière tentative le ${formatDate(state.checked_at)}${state.last_error ? ` : ${state.last_error}` : ''})`
      : 'Crédit AdaSMS : pas encore lu (lecture toutes les heures).';
  }
  const icon = state.level === 2 ? '🔴' : state.level === 1 ? '🟠' : '🟢';
  const balance = state.balance_mad === null ? '' : ` (${state.balance_mad.toFixed(2)} MAD HT)`;
  let line = `${icon} Crédit AdaSMS : ${state.sms_remaining} SMS${balance}, lu le ${formatDate(state.ok_at)}.`;
  if (state.checked_at && new Date(state.checked_at).getTime() > new Date(state.ok_at).getTime()) {
    line += ` Dernière lecture en échec le ${formatDate(state.checked_at)}${state.last_error ? ` (${state.last_error})` : ''}.`;
  }
  return line;
}

const GROUPS: Group[] = [
  // A1 (migrations 073 et 074) : commission et solde minimum
  {
    prefix: 'commission_amount_',
    title: 'Commission prélevée au chauffeur par mission',
    help: 'S’applique aux missions créées après le changement. Les chauffeurs de la catégorie sont prévenus. Au moins 1 DH, et pas plus que le solde minimum.',
    short: 'Commission',
    unit: 'DH',
    max: 10000,
    min: 1,
  },
  {
    prefix: 'min_balance_',
    title: 'Solde disponible minimum pour recevoir des missions',
    help: 'Solde moins les commissions des missions conclues pas encore prélevées. En dessous, le chauffeur passe « Hors service ». Jamais inférieur à la commission.',
    short: 'Solde minimum',
    unit: 'DH',
    max: 100000,
  },
  {
    prefix: 'client_cancel_no_refund_hours_',
    title: 'Annulation par le client : délai sans perte du remboursement du chauffeur',
    help: 'Si le client annule à moins de ce délai avant la mission (ou après), la commission du chauffeur n’est pas remboursée.',
    short: 'Annulation client',
    unit: 'h',
    max: 168,
  },
  {
    prefix: 'driver_gap_hours_',
    title: 'Écart minimum entre deux missions d’un chauffeur',
    help: 'Compté entre les heures de début des missions. Une offre plus proche est refusée.',
    short: 'Écart entre missions',
    unit: 'h',
    max: 168,
  },
  {
    prefix: 'cancel_refund_hours_',
    title: 'Annulation par le chauffeur : délai sans perte du remboursement',
    help: 'À moins de ce délai avant la mission, la commission prélevée n’est pas remboursée.',
    short: 'Délai d’annulation',
    unit: 'h',
    max: 168,
  },
  {
    prefix: 'broadcast_radius_km_',
    title: 'Rayon de diffusion des nouvelles missions',
    help: 'Autour du point de chargement. 0 = sans limite (tout le Maroc).',
    short: 'Rayon de diffusion',
    unit: 'km',
    max: 2000,
  },
  {
    // A1 F5 : une seule valeur, commune a toutes les categories
    prefix: 'cancel_count_window_',
    title: 'Annulations des chauffeurs affichées aux clients',
    help: 'Période sur laquelle on compte les missions annulées par le chauffeur.',
    short: 'Période des annulations',
    unit: 'mois',
    max: 60,
  },
  {
    // A1 (migration 076) : historique du client montre aux chauffeurs
    prefix: 'client_cancel_window_',
    title: 'Historique des clients affiché aux chauffeurs',
    help: 'Période sur laquelle on compte les missions réalisées et les annulations du client après accord (dont tardives). Au moins 1 mois.',
    short: 'Période de l’historique client',
    unit: 'mois',
    max: 60,
    min: 1,
  },
  {
    // A1 (migration 077) : rappels de notation au client (de 9 h a 21 h)
    prefix: 'rating_reminder_hours_',
    title: 'Rappels de notation au client',
    help: 'Heures après la fin de la mission. Envoyés entre 9 h et 21 h, seulement si le client n’a pas encore noté. 0 = pas de rappel.',
    short: 'Rappel de notation',
    unit: 'h',
    max: 168,
  },
  {
    prefix: 'rating_window_',
    title: 'Délai pour noter le chauffeur',
    help: 'Nombre de jours après la fin de la mission pendant lesquels le client peut noter. Au moins 1 jour.',
    short: 'Délai pour noter',
    unit: 'jours',
    max: 90,
    min: 1,
  },
  // A1 F9 (migration 071) : missions conclues non demarrees et missions en
  // cours non cloturees (0 = regle desactivee)
  {
    prefix: 'start_reminder_hours_',
    title: 'Rappel au chauffeur : mission conclue non démarrée',
    help: 'Heures après l’heure prévue. Un seul rappel. 0 = pas de rappel.',
    short: 'Rappel « non démarrée »',
    unit: 'h',
    max: 168,
  },
  {
    prefix: 'not_started_close_hours_',
    title: 'Clôture d’une mission conclue non démarrée (« non réalisée »)',
    help: 'Heures après l’heure prévue. Chauffeur, client et admin sont prévenus. 0 = jamais.',
    short: 'Clôture « non réalisée »',
    unit: 'h',
    max: 168,
  },
  {
    prefix: 'in_progress_close_hours_',
    title: 'Clôture d’une mission en cours oubliée (« terminée »)',
    help: 'Heures après le démarrage par le chauffeur. 0 = jamais.',
    short: 'Clôture « terminée »',
    unit: 'h',
    max: 168,
  },
];

const CATEGORY_LABELS: Record<string, string> = {
  // Migration 093 : noms des 3 categories de VUL, lus dans le fichier commun
  ...Object.fromEntries(VEHICLE_CATEGORIES.map((c) => [c.code, c.label])),
  months: 'Toutes catégories',
  // A1 (migration 077)
  first: '1er rappel',
  second: '2e rappel',
  days: 'Toutes catégories',
};
const CATEGORY_ORDER = [...VEHICLE_CATEGORIES.map((c) => c.code as string), 'first', 'second'];

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} à ${pad(d.getHours())}h${pad(d.getMinutes())}`;
}

function formatValue(value: number, unit: string): string {
  if (unit === 'km' && value === 0) return 'sans limite';
  return `${value} ${unit}`;
}

export default function AdminSettingsScreen() {
  const [settings, setSettings] = useState<AppSetting[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [smsCredit, setSmsCredit] = useState<SmsCreditState | null>(null);
  const [zones, setZones] = useState<LookupZone[]>([]);
  const [savingMode, setSavingMode] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [result, credit, zoneList] = await Promise.all([getAppSettings(), getSmsCreditState(), getLookupZones()]);
    setSmsCredit(credit.state ?? null);
    setZones(zoneList.zones);
    setLoading(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setError(null);
    const list = result.settings ?? [];
    setSettings(list);
    setDrafts(Object.fromEntries(list.map((s) => [s.key, String(s.value)])));
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const save = async (setting: AppSetting, group: Group | null, label: string) => {
    // label : nom complet du reglage, ex. « Écart entre missions — Plateau / Pick-up »
    const raw = (drafts[setting.key] ?? '').replace(',', '.').trim();
    const value = Number(raw);
    const unit = group?.unit ?? '';
    const max = group?.max ?? 100000;
    const min = group?.min ?? 0;
    if (raw === '' || !Number.isFinite(value) || value < min || value > max) {
      showMessage('Valeur invalide', `Saisissez un nombre entre ${min} et ${max}${unit ? ' ' + unit : ''}.`);
      return;
    }
    if (value === setting.value) return;
    const ok = await confirmAction(
      'Modifier le réglage',
      (group?.warning ? `${group.warning}\n\n` : '') +
        `${label} : passer de ${formatValue(setting.value, unit)} à ${formatValue(value, unit)} ?\n\n` +
        'Le changement s’applique immédiatement.',
      { confirmLabel: 'Enregistrer', cancelLabel: 'Annuler' }
    );
    if (!ok) return;
    setSavingKey(setting.key);
    const result = await updateAppSetting(setting.key, value);
    setSavingKey(null);
    if (result.error || !result.setting) {
      showMessage('Erreur', result.error ? cleanServerMessage(result.error) : 'Enregistrement impossible.');
      return;
    }
    const updated = result.setting;
    setSettings((list) => list.map((s) => (s.key === updated.key ? updated : s)));
    setDrafts((d) => ({ ...d, [updated.key]: String(updated.value) }));
    showMessage('Réglage enregistré', `${label} : ${formatValue(updated.value, unit)}.`);
  };

  // Etape « Cartes et adresses » : choix de recherche d'adresse par boutons nommes
  const countrySetting = settings.find((s) => s.key === 'address_lookup_mode');
  const countryMode = countrySetting ? Number(countrySetting.value) : 2;
  const modeLabel = (m: number | null) => (m === null ? 'Comme le reste du Maroc' : LOOKUP_LABELS[m] ?? String(m));

  const chooseCountryMode = async (mode: number) => {
    if (!countrySetting || mode === countryMode || savingMode) return;
    const ok = await confirmAction(
      'Modifier le réglage',
      `Recherche d’adresse, reste du Maroc : passer de « ${modeLabel(countryMode)} » à « ${modeLabel(mode)} » ?\n\n` +
        'Le changement s’applique immédiatement.',
      { confirmLabel: 'Enregistrer', cancelLabel: 'Annuler' }
    );
    if (!ok) return;
    setSavingMode(true);
    const result = await updateAppSetting('address_lookup_mode', mode);
    setSavingMode(false);
    if (result.error || !result.setting) {
      showMessage('Erreur', result.error ? cleanServerMessage(result.error) : 'Enregistrement impossible.');
      return;
    }
    const updated = result.setting;
    setSettings((list) => list.map((s) => (s.key === updated.key ? updated : s)));
    showMessage('Réglage enregistré', `Recherche d’adresse, reste du Maroc : ${modeLabel(mode)}.`);
  };

  const chooseZoneMode = async (zone: LookupZone, mode: number | null) => {
    if (mode === zone.lookup_mode || savingMode) return;
    const from = zone.lookup_mode === null ? `Comme le reste du Maroc (${modeLabel(countryMode)})` : modeLabel(zone.lookup_mode);
    const to = mode === null ? `Comme le reste du Maroc (${modeLabel(countryMode)})` : modeLabel(mode);
    const ok = await confirmAction(
      'Modifier le réglage',
      `Recherche d’adresse, ${zone.name} : passer de « ${from} » à « ${to} » ?\n\nLe changement s’applique immédiatement.`,
      { confirmLabel: 'Enregistrer', cancelLabel: 'Annuler' }
    );
    if (!ok) return;
    setSavingMode(true);
    const result = await setZoneLookupMode(zone.code, mode);
    setSavingMode(false);
    if (result.error) {
      showMessage('Erreur', cleanServerMessage(result.error));
      return;
    }
    setZones((list) => list.map((z) => (z.code === zone.code ? { ...z, lookup_mode: mode } : z)));
    showMessage('Réglage enregistré', `Recherche d’adresse, ${zone.name} : ${to}.`);
  };

  const renderChips = (options: (number | null)[], current: number | null, onChoose: (m: number | null) => void) => (
    <View style={styles.chips}>
      {options.map((m) => {
        const on = m === current;
        return (
          <TouchableOpacity
            key={String(m)}
            style={[styles.chip, on && styles.chipOn]}
            onPress={() => onChoose(m)}
            disabled={savingMode}
          >
            <Text style={[styles.chipText, on && styles.chipTextOn]}>{on ? '✓ ' : ''}{modeLabel(m)}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );

  const renderLookupChoices = () => (
    <View style={styles.lookupBox}>
      <Text style={styles.lookupLabel}>Reste du Maroc</Text>
      {renderChips([0, 1, 2], countryMode, (m) => m !== null && chooseCountryMode(m))}
      {zones.map((z) => (
        <View key={z.code}>
          <Text style={styles.lookupLabel}>{z.name}</Text>
          {renderChips([null, 0, 1, 2], z.lookup_mode, (m) => chooseZoneMode(z, m))}
        </View>
      ))}
    </View>
  );

  const renderRow = (setting: AppSetting, group: Group | null, label: string, fullLabel: string) => {
    const draft = drafts[setting.key] ?? '';
    const changed = draft.replace(',', '.').trim() !== String(setting.value);
    return (
      <View key={setting.key} style={styles.row}>
        <View style={styles.rowLabelBox}>
          <Text style={styles.rowLabel}>{label}</Text>
          <Text style={styles.rowMeta}>Modifié le {formatDate(setting.updated_at)}</Text>
        </View>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={(t) => setDrafts((d) => ({ ...d, [setting.key]: t }))}
          keyboardType="decimal-pad"
          maxLength={6}
        />
        <Text style={styles.unit}>{group?.unit ?? ''}</Text>
        <TouchableOpacity
          style={[styles.saveButton, !changed && styles.saveButtonDisabled]}
          disabled={!changed || savingKey !== null}
          onPress={() => save(setting, group, fullLabel)}
        >
          {savingKey === setting.key ? (
            <ActivityIndicator color="#fff" size="small" />
          ) : (
            <Text style={styles.saveButtonText}>OK</Text>
          )}
        </TouchableOpacity>
      </View>
    );
  };

  const known = new Set<string>();
  const sections = GROUPS.map((group) => {
    const rows = settings
      .filter((s) => s.key.startsWith(group.prefix))
      .sort(
        (a, b) =>
          CATEGORY_ORDER.indexOf(a.key.slice(group.prefix.length)) -
          CATEGORY_ORDER.indexOf(b.key.slice(group.prefix.length))
      );
    rows.forEach((s) => known.add(s.key));
    return { group, rows };
  });
  // Lot 4 (A8) : rubriques des reglages individuels
  const singleSections = SINGLE_SECTIONS.map((section) => {
    const rows = section.items
      .map((item) => ({ item, setting: settings.find((s) => s.key === item.key) }))
      .filter((r): r is { item: SingleSetting; setting: AppSetting } => r.setting !== undefined);
    rows.forEach((r) => known.add(r.setting.key));
    return { section, rows };
  });
  known.add('address_lookup_mode');
  HIDDEN_KEYS.forEach((k) => known.add(k));
  const others = settings.filter((s) => !known.has(s.key));

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
      keyboardShouldPersistTaps="handled"
    >
      <BackButton />
      <Text style={styles.title}>⚙️ Réglages</Text>
      <Text style={styles.intro}>
        Valeurs des règles de fonctionnement, modifiables à tout moment selon l’expérience. Chaque
        changement est confirmé puis appliqué immédiatement.
      </Text>

      {error && (
        <TouchableOpacity style={styles.errorBox} onPress={load}>
          <Text style={styles.errorText}>Réglages indisponibles — toucher pour réessayer.</Text>
        </TouchableOpacity>
      )}

      {sections.map(({ group, rows }) =>
        rows.length === 0 ? null : (
          <View key={group.prefix} style={styles.card}>
            <Text style={styles.cardTitle}>{group.title}</Text>
            <Text style={styles.cardHelp}>{group.help}</Text>
            {rows.map((s) => {
              const cat = s.key.slice(group.prefix.length);
              const catLabel = CATEGORY_LABELS[cat] ?? cat;
              return renderRow(s, group, catLabel, `${group.short} — ${catLabel}`);
            })}
          </View>
        )
      )}

      {singleSections.map(({ section, rows }) =>
        rows.length === 0 ? null : (
          <View key={section.id} style={styles.card}>
            <Text style={styles.cardTitle}>{section.title}</Text>
            <Text style={styles.cardHelp}>{section.help}</Text>
            {section.warning && <Text style={styles.cardWarning}>⚠️ {section.warning}</Text>}
            {section.id === 'sms_credit' && <Text style={styles.cardStatus}>{smsCreditLine(smsCredit)}</Text>}
            {section.id === 'address_lookup' && renderLookupChoices()}
            {rows.map(({ item, setting }) =>
              renderRow(
                setting,
                { prefix: item.key, title: section.title, help: '', short: item.label,
                  unit: item.unit, max: item.max, min: item.min, warning: section.warning },
                item.label,
                item.label,
              )
            )}
          </View>
        )
      )}

      {others.length > 0 && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Autres réglages</Text>
          {others.map((s) => renderRow(s, null, s.description ?? s.key, s.description ?? s.key))}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F7FA' },
  content: { padding: 16, paddingBottom: 40 },
  title: { fontSize: 22, fontWeight: '700', color: '#1A1A2E', marginTop: 8 },
  intro: { fontSize: 13, color: '#6C757D', marginTop: 6, marginBottom: 12 },
  errorBox: { backgroundColor: '#FDECEA', borderRadius: 10, padding: 12, marginBottom: 12 },
  errorText: { color: '#DC3545', fontSize: 14 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#DEE2E6',
  },
  cardTitle: { fontSize: 15, fontWeight: '700', color: '#1A1A2E' },
  cardHelp: { fontSize: 12, color: '#6C757D', marginTop: 4, marginBottom: 8 },
  cardWarning: { fontSize: 13, color: '#B45309', fontWeight: '600', marginBottom: 8 },
  cardStatus: { fontSize: 14, color: '#1A1A2E', fontWeight: '600', marginBottom: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: '#F0F0F0',
    gap: 8,
  },
  rowLabelBox: { flex: 1 },
  rowLabel: { fontSize: 15, fontWeight: '600', color: '#1A1A2E' },
  rowMeta: { fontSize: 11, color: '#6C757D', marginTop: 2 },
  input: {
    width: 70,
    borderWidth: 1,
    borderColor: '#DEE2E6',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 8,
    fontSize: 15,
    textAlign: 'right',
    color: '#1A1A2E',
    backgroundColor: '#FFFFFF',
  },
  unit: { width: 44, fontSize: 13, color: '#6C757D' },
  // Etape « Cartes et adresses » : boutons nommes du choix de recherche d'adresse
  lookupBox: { marginBottom: 8 },
  lookupLabel: { fontSize: 14, fontWeight: '700', color: '#1A1A2E', marginTop: 8, marginBottom: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { borderWidth: 1, borderColor: '#0056B3', borderRadius: 16, paddingVertical: 6, paddingHorizontal: 10, backgroundColor: '#FFFFFF' },
  chipOn: { backgroundColor: '#0056B3' },
  chipText: { fontSize: 13, color: '#0056B3' },
  chipTextOn: { color: '#FFFFFF', fontWeight: '700' },
  saveButton: {
    backgroundColor: '#0056B3',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    minWidth: 44,
    alignItems: 'center',
  },
  saveButtonDisabled: { backgroundColor: '#ADB5BD' },
  saveButtonText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
});
