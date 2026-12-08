// /frontend/src/screens/admin/AdminSmsUsageScreen.tsx
// FTM, tuile « Consommation des SMS » (fiche de travail du 07/12/2026, version 3 ;
// maquette v2 validée le 08/12/2026). SMS de connexion seulement.
// Blocs : Crédit AdaSMS, Envois, Sur 30 jours, Secours (Twilio).
// Tous les chiffres viennent d'un seul appel à la fonction du serveur
// sms_usage_summary() (migration 092), réservée à l'administrateur.

import React, { useCallback, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, RefreshControl, StyleSheet } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import BackButton from '../../components/BackButton';
import { cleanServerMessage } from '../../services/settingsService';
import { getSmsUsageSummary, SmsUsageSummary } from '../../services/smsUsageService';

const p2 = (n: number) => String(n).padStart(2, '0');
const hhmm = (d: Date) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;
const isSameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const when = (iso: string | null) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return isSameDay(d, new Date()) ? `aujourd'hui à ${hhmm(d)}` : `le ${p2(d.getDate())}/${p2(d.getMonth() + 1)} à ${hhmm(d)}`;
};
const mad = (v: number | null) =>
  v === null ? '—' : `${v.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MAD`;
const int = (v: number) => v.toLocaleString('fr-FR');
const MODES: Record<number, string> = {
  0: 'AdaSMS seul, secours désactivé',
  1: 'AdaSMS, puis secours automatique',
  2: 'Secours seul',
};
const PROVIDERS: Record<string, string> = { adasms: 'AdaSMS', twilio: 'Twilio' };

export default function AdminSmsUsageScreen() {
  const [summary, setSummary] = useState<SmsUsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [readAt, setReadAt] = useState<Date | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await getSmsUsageSummary();
    setLoading(false);
    if (res.error || !res.summary) {
      setError(cleanServerMessage(res.error ?? 'Lecture impossible'));
      return;
    }
    setError(null);
    setSummary(res.summary);
    setReadAt(new Date());
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const row = (label: string, value: string, warn = false) => (
    <View style={styles.kv}>
      <Text style={styles.kvLabel}>{label}</Text>
      <Text style={[styles.kvValue, styles.bold, warn && styles.orange]}>{value}</Text>
    </View>
  );

  const credit = summary?.credit ?? null;
  const level = credit?.level ?? 0;
  const creditStyle = level >= 2 ? styles.creditCritical : level === 1 ? styles.creditLow : styles.creditOk;
  const creditColor = level >= 2 ? styles.red : level === 1 ? styles.orange : null;
  const u = summary?.usage;
  const lastError = summary?.last_error ?? null;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
    >
      <BackButton />
      <Text style={styles.title}>📱 Consommation des SMS</Text>
      <Text style={styles.updated}>
        {readAt ? `Mis à jour à ${hhmm(readAt)} · tirer vers le bas pour relire` : 'Lecture…'}
      </Text>
      <Text style={styles.info}>SMS de connexion seulement (codes envoyés par AdaSMS ou par le secours).</Text>

      {error && (
        <TouchableOpacity style={styles.errorBox} onPress={load}>
          <Text style={styles.errorText}>Consommation indisponible — toucher pour réessayer.</Text>
          <Text style={styles.errorDetail}>{error}</Text>
        </TouchableOpacity>
      )}

      {summary && (
        <>
          <View style={[styles.card, creditStyle]}>
            <Text style={[styles.cardTitle, creditColor]}>
              {level >= 2 ? '🚨 Crédit AdaSMS presque épuisé' : level === 1 ? '⚠️ Crédit AdaSMS bas' : 'Crédit AdaSMS'}
            </Text>
            {credit && credit.sms_remaining !== null ? (
              <>
                <Text style={[styles.big, creditColor]}>{int(credit.sms_remaining)} SMS</Text>
                <Text style={styles.small}>
                  Solde {mad(credit.balance_mad)}
                  {credit.unit_price_mad !== null ? ` · ${mad(credit.unit_price_mad)} le SMS` : ''}
                  {when(credit.ok_at) ? ` · lu ${when(credit.ok_at)}` : ''}
                </Text>
              </>
            ) : (
              <Text style={styles.small}>Le crédit n'a pas encore pu être lu par le serveur.</Text>
            )}
            {level > 0 && (
              <Text style={[styles.small, styles.mt]}>
                Seuil d'alerte : {int(summary.settings.alert_threshold)} SMS · seuil critique :{' '}
                {int(summary.settings.critical_threshold)} SMS (Réglages)
              </Text>
            )}
            {credit?.last_error ? (
              <Text style={[styles.small, styles.mt]}>Dernière lecture en erreur : {credit.last_error}</Text>
            ) : null}
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>Envois</Text>
            {row("Aujourd'hui (heure du Maroc)", int(u!.sent_today))}
            {row('7 derniers jours', int(u!.sent_7d))}
            {row('30 derniers jours', int(u!.sent_30d))}
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>Sur 30 jours</Text>
            {row('Échecs', int(u!.failed_30d), u!.failed_30d > 0)}
            {row('Codes redemandés (renvois)', int(u!.resends_30d))}
            {row('Coût AdaSMS', mad(u!.cost_adasms_30d))}
            {lastError && (
              <Text style={[styles.small, styles.mt]}>
                Dernière erreur : {when(lastError.at) ?? ''} — {PROVIDERS[lastError.provider] ?? lastError.provider}
                {lastError.message ? `, ${lastError.message}` : lastError.code ? `, ${lastError.code}` : ''}
              </Text>
            )}
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>Secours (Twilio)</Text>
            <Text style={styles.small}>Mode : {MODES[summary.settings.mode] ?? `mode ${summary.settings.mode}`}</Text>
            {row('Envoyés par le secours (30 j)', int(u!.fallback_sent_30d))}
            {u!.fallback_sent_30d > 0 && row('Segments', int(u!.fallback_segments_30d))}
            {row('Échecs du secours', int(u!.fallback_failed_30d), u!.fallback_failed_30d > 0)}
            <Text style={[styles.small, styles.mt]}>Coût et solde : à voir sur le compte Twilio.</Text>
          </View>
        </>
      )}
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
  errorDetail: { color: '#6C757D', fontSize: 12, marginTop: 4 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 14, marginBottom: 14, borderWidth: 1, borderColor: '#DEE2E6' },
  creditOk: { borderLeftWidth: 5, borderLeftColor: '#28A745' },
  creditLow: { borderLeftWidth: 5, borderLeftColor: '#F59E0B', backgroundColor: '#FFF7EE' },
  creditCritical: { borderLeftWidth: 5, borderLeftColor: '#DC3545', backgroundColor: '#FDECEA' },
  cardTitle: { fontSize: 15, fontWeight: '700', color: '#1A1A2E', marginBottom: 8 },
  big: { fontSize: 28, fontWeight: '800', color: '#1A1A2E' },
  bold: { fontWeight: '700' },
  orange: { color: '#C25E00' },
  red: { color: '#DC3545' },
  small: { fontSize: 12, color: '#6C757D', lineHeight: 17 },
  mt: { marginTop: 8 },
  kv: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5, borderTopWidth: 1, borderTopColor: '#F0F1F3' },
  kvLabel: { fontSize: 14, color: '#1A1A2E', flexShrink: 1 },
  kvValue: { fontSize: 14, color: '#1A1A2E', marginLeft: 8 },
});
