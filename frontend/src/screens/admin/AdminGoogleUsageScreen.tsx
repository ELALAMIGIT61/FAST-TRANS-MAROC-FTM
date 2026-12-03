// /frontend/src/screens/admin/AdminGoogleUsageScreen.tsx
// FTM, étape « Cartes et adresses » — tableau « Consommation Google » (maquette v2 validée le 03/12/2026).
// Blocs : Aujourd'hui, Ce mois-ci (estimation), Économies ce mois-ci, 7 derniers jours,
// Comptes freinés ou bloqués (« Débloquer »). Pas de « Voir le compte » : l'écran protégé
// « Gestion utilisateurs » n'est pas modifié ; la suspension se fait depuis cet écran-là.

import React, { useCallback, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, RefreshControl, StyleSheet, ActivityIndicator } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import BackButton from '../../components/BackButton';
import { showMessage, confirmAction } from '../../utils/dialogs';
import { getAppSettings, cleanServerMessage } from '../../services/settingsService';
import {
  DailyTotal,
  ActiveBlock,
  getDailyTotals,
  getActiveBlocks,
  liftGoogleBlock,
} from '../../services/googleUsageService';

type Family = 'geocode' | 'routes';
const familyOf = (service: string): Family => (service === 'routes' ? 'routes' : 'geocode');

// Jour au format AAAA-MM-JJ, à l'heure du téléphone (au Maroc pour l'administrateur)
const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const p2 = (n: number) => String(n).padStart(2, '0');
const hhmm = (d: Date) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const DAYS = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];
const FREE_PER_MONTH = 10000;

export default function AdminGoogleUsageScreen() {
  const [totals, setTotals] = useState<DailyTotal[]>([]);
  const [blocks, setBlocks] = useState<ActiveBlock[]>([]);
  const [settings, setSettings] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lifting, setLifting] = useState<string | null>(null);
  const [readAt, setReadAt] = useState<Date | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [t, b, s] = await Promise.all([getDailyTotals(), getActiveBlocks(), getAppSettings()]);
    setLoading(false);
    if (t.error || b.error) {
      setError(t.error ?? b.error ?? null);
      return;
    }
    setError(null);
    setTotals(t.totals);
    setBlocks(b.blocks);
    setSettings(Object.fromEntries((s.settings ?? []).map((x) => [x.key, x.value])));
    setReadAt(new Date());
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const cap: Record<Family, number> = {
    geocode: settings.google_geocode_daily_cap ?? 200,
    routes: settings.google_routes_daily_cap ?? 70,
  };
  const t1 = settings.google_alert_threshold_1 ?? 70;
  const t2 = settings.google_alert_threshold_2 ?? 90;
  const hourLimit = settings.google_calls_per_user_hour ?? 30;
  const overruns = settings.google_overruns_before_block ?? 3;

  const now = new Date();
  const today = isoDay(now);
  const monthStart = `${today.slice(0, 8)}01`;
  const sum = (rows: DailyTotal[], fam: Family | null, field: 'google_calls' | 'cache_hits' | 'phone_lookups') =>
    rows.filter((r) => !fam || familyOf(r.service) === fam).reduce((acc, r) => acc + (r[field] ?? 0), 0);
  const todayRows = totals.filter((r) => r.day === today);
  const monthRows = totals.filter((r) => r.day >= monthStart);
  const last7 = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const rows = totals.filter((r) => r.day === isoDay(d));
    return {
      label: `${DAYS[d.getDay()]} ${p2(d.getDate())}/${p2(d.getMonth() + 1)}`,
      geocode: sum(rows, 'geocode', 'google_calls'),
      routes: sum(rows, 'routes', 'google_calls'),
      saved: sum(rows, null, 'cache_hits') + sum(rows, null, 'phone_lookups'),
    };
  });

  const bar = (fam: Family, label: string) => {
    const used = sum(todayRows, fam, 'google_calls');
    const pct = cap[fam] > 0 ? Math.round((100 * used) / cap[fam]) : 100;
    const color = pct >= 100 || pct > t2 ? '#DC3545' : pct > t1 ? '#F39C12' : '#28A745';
    return (
      <View style={styles.barBox} key={fam}>
        <View style={styles.barLabels}>
          <Text style={styles.barName}>{label}</Text>
          <Text style={styles.barValue}>
            {pct >= 100 ? 'Plafond atteint · ' : ''}
            <Text style={styles.bold}>{used}</Text> / {cap[fam]} appels · {pct} %
          </Text>
        </View>
        <View style={styles.track}>
          <View style={[styles.fill, { width: `${Math.min(pct, 100)}%`, backgroundColor: color }]} />
        </View>
      </View>
    );
  };

  const unblock = async (b: ActiveBlock) => {
    const name = b.full_name ?? 'ce compte';
    const ok = await confirmAction(
      'Débloquer le compte',
      `Rétablir les recherches Google de ${name} maintenant ?\n\nLa limite de ${hourLimit} appels par heure continuera de s'appliquer.`,
      { confirmLabel: 'Débloquer', cancelLabel: 'Annuler' }
    );
    if (!ok) return;
    setLifting(b.profile_id);
    const res = await liftGoogleBlock(b.profile_id);
    setLifting(null);
    if (res.error) {
      showMessage('Erreur', cleanServerMessage(res.error));
      return;
    }
    showMessage('Compte débloqué', `Les recherches Google de ${name} sont rétablies.`);
    load();
  };

  const roleLabel = (r: string | null) => (r === 'driver' ? 'Chauffeur' : r === 'admin' ? 'Administrateur' : 'Client');
  const reason = (b: ActiveBlock) => {
    const end = new Date(b.ends_at);
    return b.kind === 'day'
      ? `Bloqué jusqu'au ${p2(end.getDate())}/${p2(end.getMonth() + 1)} à ${hhmm(end)} (${overruns} dépassements en 24 h)`
      : `Freiné jusqu'à ${hhmm(end)} (${hourLimit} appels dans l'heure)`;
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
    >
      <BackButton />
      <Text style={styles.title}>📍 Consommation Google</Text>
      <Text style={styles.updated}>
        {readAt ? `Mis à jour à ${hhmm(readAt)} · tirer vers le bas pour relire` : 'Lecture…'}
      </Text>
      <Text style={styles.info}>🔔 Alertes du serveur BiniBinak : dans la cloche. Les alertes de Google arrivent par courriel.</Text>

      {error && (
        <TouchableOpacity style={styles.errorBox} onPress={load}>
          <Text style={styles.errorText}>Consommation indisponible — toucher pour réessayer.</Text>
        </TouchableOpacity>
      )}

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Aujourd'hui (heure du Maroc)</Text>
        {bar('geocode', 'Adresses')}
        {bar('routes', 'Trajets')}
        <Text style={styles.small}>
          Vert jusqu'à {t1} %, orange au-delà, rouge au-delà de {t2} % ; « Plafond atteint » à 100 %.
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Ce mois-ci ({MONTHS[now.getMonth()]})</Text>
        <View style={styles.kv}>
          <Text style={styles.kvLabel}>Adresses</Text>
          <Text style={styles.kvValue}>
            <Text style={styles.bold}>{sum(monthRows, 'geocode', 'google_calls').toLocaleString('fr-FR')}</Text> /{' '}
            {FREE_PER_MONTH.toLocaleString('fr-FR')} gratuits
          </Text>
        </View>
        <View style={styles.kv}>
          <Text style={styles.kvLabel}>Trajets</Text>
          <Text style={styles.kvValue}>
            <Text style={styles.bold}>{sum(monthRows, 'routes', 'google_calls').toLocaleString('fr-FR')}</Text> /{' '}
            {FREE_PER_MONTH.toLocaleString('fr-FR')} gratuits
          </Text>
        </View>
        <Text style={styles.small}>
          Estimation : Google compte son mois à l'heure du Pacifique. La facture exacte est dans la console Google.
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Économies ce mois-ci</Text>
        <View style={styles.kv}>
          <Text style={styles.kvLabel}>Réponses reprises du carnet</Text>
          <Text style={[styles.kvValue, styles.bold]}>{sum(monthRows, null, 'cache_hits').toLocaleString('fr-FR')}</Text>
        </View>
        <View style={styles.kv}>
          <Text style={styles.kvLabel}>Recherches faites par le téléphone</Text>
          <Text style={[styles.kvValue, styles.bold]}>{sum(monthRows, null, 'phone_lookups').toLocaleString('fr-FR')}</Text>
        </View>
        <Text style={styles.small}>Appels à Google évités, sans frais.</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>7 derniers jours</Text>
        <View style={[styles.trow, styles.thead]}>
          <Text style={[styles.tc, styles.tcDay, styles.bold]}>Jour</Text>
          <Text style={[styles.tc, styles.bold]}>Adresses</Text>
          <Text style={[styles.tc, styles.bold]}>Trajets</Text>
          <Text style={[styles.tc, styles.bold]}>Économies</Text>
        </View>
        {last7.map((d) => (
          <View style={styles.trow} key={d.label}>
            <Text style={[styles.tc, styles.tcDay]}>{d.label}</Text>
            <Text style={styles.tc}>{d.geocode}</Text>
            <Text style={styles.tc}>{d.routes}</Text>
            <Text style={styles.tc}>{d.saved}</Text>
          </View>
        ))}
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Comptes freinés ou bloqués</Text>
        <Text style={styles.small}>
          <Text style={styles.bold}>Freiné</Text> : {hourLimit} recherches Google dans l'heure, pause jusqu'à la fin de l'heure.{' '}
          <Text style={styles.bold}>Bloqué</Text> : freiné {overruns} fois en 24 h, suspendu 24 h. Seules les recherches Google
          sont touchées ; le client est prévenu.
        </Text>
        {blocks.length === 0 ? (
          <Text style={styles.none}>Aucun compte freiné ou bloqué ✅</Text>
        ) : (
          blocks.map((b) => (
            <View key={b.id} style={styles.acc}>
              <Text style={styles.accName}>
                {b.full_name ?? 'Compte sans nom'}{' '}
                <Text style={b.kind === 'day' ? styles.tagRed : styles.tagOrange}>
                  {b.kind === 'day' ? ' Bloqué ' : ' Freiné '}
                </Text>
              </Text>
              <Text style={styles.accMeta}>
                {roleLabel(b.role)}
                {b.phone_number ? ` · ${b.phone_number}` : ''}
              </Text>
              <Text style={styles.accMeta}>{reason(b)}</Text>
              <TouchableOpacity style={styles.liftButton} onPress={() => unblock(b)} disabled={lifting !== null}>
                {lifting === b.profile_id ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <Text style={styles.liftText}>Débloquer</Text>
                )}
              </TouchableOpacity>
            </View>
          ))
        )}
        <Text style={[styles.small, styles.mt]}>Pour suspendre un compte : « Gestion utilisateurs », comme aujourd'hui.</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F7FA' },
  content: { padding: 16, paddingBottom: 48 },
  title: { fontSize: 22, fontWeight: '700', color: '#1A1A2E', marginTop: 8 },
  updated: { fontSize: 12, color: '#6C757D', marginTop: 4 },
  info: { fontSize: 12, color: '#0B3D75', backgroundColor: '#EEF3FA', borderRadius: 8, padding: 8, marginTop: 8, marginBottom: 12 },
  errorBox: { backgroundColor: '#FDECEA', borderRadius: 10, padding: 12, marginBottom: 12 },
  errorText: { color: '#DC3545', fontSize: 14 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 14, marginBottom: 14, borderWidth: 1, borderColor: '#DEE2E6' },
  cardTitle: { fontSize: 15, fontWeight: '700', color: '#1A1A2E', marginBottom: 8 },
  bold: { fontWeight: '700' },
  small: { fontSize: 12, color: '#6C757D', lineHeight: 17 },
  mt: { marginTop: 8 },
  barBox: { marginBottom: 10 },
  barLabels: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  barName: { fontSize: 14, color: '#1A1A2E' },
  barValue: { fontSize: 13, color: '#1A1A2E' },
  track: { height: 9, backgroundColor: '#E9ECEF', borderRadius: 5, overflow: 'hidden' },
  fill: { height: 9, borderRadius: 5 },
  kv: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5, borderTopWidth: 1, borderTopColor: '#F0F1F3' },
  kvLabel: { fontSize: 14, color: '#1A1A2E', flexShrink: 1 },
  kvValue: { fontSize: 14, color: '#1A1A2E', marginLeft: 8 },
  trow: { flexDirection: 'row', paddingVertical: 5, borderTopWidth: 1, borderTopColor: '#F0F1F3' },
  thead: { backgroundColor: '#EEF3FA', borderTopWidth: 0 },
  tc: { flex: 1, fontSize: 13, color: '#1A1A2E', textAlign: 'right', paddingHorizontal: 4 },
  tcDay: { flex: 1.3, textAlign: 'left' },
  none: { fontSize: 14, color: '#1E6B30', marginTop: 8 },
  acc: { borderWidth: 1, borderColor: '#DEE2E6', borderRadius: 10, padding: 10, marginTop: 10 },
  accName: { fontSize: 15, fontWeight: '700', color: '#1A1A2E' },
  accMeta: { fontSize: 13, color: '#333', marginTop: 2 },
  tagRed: { fontSize: 12, color: '#8A1C27', backgroundColor: '#FDECEE' },
  tagOrange: { fontSize: 12, color: '#7A4A00', backgroundColor: '#FFF4E0' },
  liftButton: { alignSelf: 'flex-start', backgroundColor: '#0056B3', borderRadius: 8, paddingVertical: 8, paddingHorizontal: 14, marginTop: 8, minWidth: 90, alignItems: 'center' },
  liftText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
});
