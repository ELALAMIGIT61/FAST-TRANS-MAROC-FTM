// /screens/driver/onboarding/PendingVerificationScreen.tsx
// Fast Trans Maroc — P2 — Step 4
// Volet 4b-5 / C.1.2 : bouton d'acces a « Mes documents » (remplacer un document
// refuse ou expire, envoyer les documents d'un nouveau vehicule) pendant l'attente.
// Lot 2 (etape 2b) : etat des documents lu dans le registre (migrations 097, 098).
// Lot 2 (etape 2c) : plus de « Étape 4 sur 4 » (ecran aussi montre a un chauffeur deja inscrit).
// Lot 4 : F2 (etat relu au retour de veille), F4 (photos « Conseillées » chez un chauffeur deja valide).

import React, { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import LogoutButton from '../../../components/LogoutButton';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { showMessage } from '../../../utils/dialogs';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { supabase } from '../../../lib/supabaseClient';
import {
  getMyDocuments, DriverDocumentsData, RegistryDocumentType, REGISTRY_LABELS,
  vehiclePhotosAdvised, VEHICLE_PHOTOS_ADVISED_BADGE,
} from '../../../services/documentService';
import { COLORS } from '../../../constants/theme';
import { requestRouteRefresh } from '../../../navigation/routeRefresh';

type ItemState = 'pending' | 'verified' | 'rejected' | 'expired' | 'missing' | 'advised';

interface DocItem {
  docType: RegistryDocumentType;
  state:   ItemState;
}

type Props = {
  navigation: NativeStackNavigationProp<any>;
  route:      RouteProp<{ PendingVerification: { driverId: string } }, 'PendingVerification'>;
};

function statusConfig(s: ItemState) {
  switch (s) {
    case 'verified': return { label: 'Vérifié',     color: '#28A745', icon: '✅' };
    case 'rejected': return { label: 'Refusé',      color: '#DC3545', icon: '❌' };
    case 'expired':  return { label: 'Expiré',      color: '#DC3545', icon: '⚠️' };
    case 'missing':  return { label: 'À compléter', color: '#DC3545', icon: '✏️' };
    case 'advised':  return VEHICLE_PHOTOS_ADVISED_BADGE;
    default:         return { label: 'En attente',  color: '#F39C12', icon: '🟡' };
  }
}

// Lot 2 (etape 2b) : etat de chaque document obligatoire, lu dans le registre
// (un document absent ou dont une face manque est « a completer »).
function toItems(data: DriverDocumentsData): DocItem[] {
  return data.required_types.map(t => {
    const doc = data.documents.find(d => d.document_type === t);
    if (t === 'vehicle_photos' && vehiclePhotosAdvised(data, doc)) return { docType: t, state: 'advised' as ItemState };
    if (!doc) return { docType: t, state: 'missing' as ItemState };
    if (doc.status === 'rejected') return { docType: t, state: 'rejected' as ItemState };
    if (doc.missing_sides.length > 0) return { docType: t, state: 'missing' as ItemState };
    return { docType: t, state: doc.status as ItemState };
  });
}

export default function PendingVerificationScreen({ navigation, route }: Props) {
  const { driverId } = route.params;

  const [items, setItems] = useState<DocItem[]>([]);

  const load = useCallback(async () => {
    const result = await getMyDocuments();
    if (result.error || !result.data) {
      console.log('[FTM-DEBUG] Driver - Documents status error', { driverId, error: result.error });
      return;
    }
    setItems(toItems(result.data));
    if (result.data.is_verified === true) {
      showMessage('✅ Dossier validé !', 'Votre compte chauffeur est actif.', () => requestRouteRefresh());
    }
  }, [driverId]);

  // Etat reel des documents a l'ouverture et au retour de « Mes documents »
  useEffect(() => {
    load();
    const unsubscribe = navigation.addListener('focus', load);
    // Lot 4 (F2) : etat relu quand l'application revient de la veille
    const appState = AppState.addEventListener('change', s => { if (s === 'active') load(); });
    return () => { unsubscribe(); appState.remove(); };
  }, [navigation, load]);

  useEffect(() => {
    console.log('[FTM-DEBUG] Driver - Subscribing to verification updates', { driverId });

    // Toute mise a jour de la fiche du chauffeur (dont « dossier valide », tenu a
    // jour par le serveur a chaque validation) : etat relu dans le registre.
    const channel = supabase
      .channel(`driver-verification-${driverId}`)
      .on(
        'postgres_changes',
        {
          event:  'UPDATE',
          schema: 'public',
          table:  'drivers',
          filter: `id=eq.${driverId}`,
        },
        () => { load(); }
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [driverId, load]);

  const toComplete = items.some(it => it.state === 'missing' || it.state === 'rejected' || it.state === 'expired');

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <LogoutButton />

      <Text style={styles.emoji}>{toComplete ? '✏️' : '⏳'}</Text>
      <Text style={styles.title}>{toComplete ? 'Des documents sont à compléter' : 'Dossier soumis avec succès !'}</Text>
      <Text style={styles.subtitle}>
        {toComplete ? 'Ouvrez « Mes documents » ci-dessous pour les envoyer.' : 'Vérification sous 24–48h ouvrables'}
      </Text>

      <Text style={styles.sectionTitle}>Statut de vos documents</Text>

      {items.map(({ docType, state }) => {
        const label  = REGISTRY_LABELS[docType];
        const config = statusConfig(state);
        return (
          <View key={docType} style={styles.statusRow}>
            <Text style={styles.docLabel}>{label.icon} {label.fr}</Text>
            <Text style={[styles.statusBadge, { color: config.color }]}>
              {config.icon} {config.label}
            </Text>
          </View>
        );
      })}

      <View style={styles.infoBox}>
        <Text style={styles.infoText}>
          ℹ️ Vous serez notifié dès la validation de votre dossier.
        </Text>
      </View>

      <TouchableOpacity
        style={styles.docsButton}
        onPress={() => navigation.navigate('DocumentStatus')}
      >
        <Text style={styles.docsButtonText}>📄 Mettre à jour mes documents</Text>
      </TouchableOpacity>
      <Text style={styles.docsHint}>
        Document à compléter, refusé ou expiré, ou changement de véhicule : envoyez ici vos nouveaux documents.
      </Text>

      <View style={styles.walletBox}>
        <Text style={styles.walletText}>
          💰 Une fois votre dossier validé, vous pourrez recharger votre wallet (min. 100 DH) pour commencer à accepter des missions.
        </Text>
      </View>

    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container:    { padding: 24, paddingBottom: 48, alignItems: 'center' },
  step:         { color: '#888', fontSize: 13, marginBottom: 6, alignSelf: 'flex-start' },
  progressBar:  { height: 6, backgroundColor: '#E0E0E0', borderRadius: 3, marginBottom: 24, width: '100%' },
  progressFill: { height: '100%', backgroundColor: '#28A745', borderRadius: 3 },
  emoji:        { fontSize: 52, marginBottom: 12 },
  title:        { fontSize: 22, fontWeight: '700', color: '#1A1A2E', textAlign: 'center', marginBottom: 6 },
  subtitle:     { fontSize: 14, color: '#888', marginBottom: 24, textAlign: 'center' },
  sectionTitle: { fontSize: 15, fontWeight: '700', color: '#1A1A2E', alignSelf: 'flex-start', marginBottom: 12 },
  statusRow:    {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    width: '100%', paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#F0F0F0',
  },
  docLabel:     { fontSize: 14, color: '#1A1A2E' },
  statusBadge:  { fontSize: 13, fontWeight: '600' },
  infoBox:      {
    marginTop: 20, padding: 14, borderRadius: 10,
    backgroundColor: '#E8F4FD', width: '100%',
  },
  infoText:     { fontSize: 13, color: '#2980B9', lineHeight: 20 },
  walletBox:    {
    marginTop: 12, padding: 14, borderRadius: 10,
    backgroundColor: '#FFF8E7', width: '100%',
  },
  walletText:   { fontSize: 13, color: '#856404', lineHeight: 20 },
  docsButton:   {
    marginTop: 16, paddingVertical: 14, paddingHorizontal: 20, borderRadius: 12,
    backgroundColor: COLORS.primary, width: '100%', alignItems: 'center',
  },
  docsButtonText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  docsHint:     { fontSize: 12, color: '#666', marginTop: 6, textAlign: 'center' },
});
