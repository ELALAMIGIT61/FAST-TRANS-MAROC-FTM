// /screens/driver/onboarding/DocumentUploadScreen.tsx
// Fast Trans Maroc — P2 — Step 3
// Lot 2, etape 2c : « Pieces du vehicule », etape 5 sur 5 ; le permis (recto et
// verso) est envoye a l'etape « Vos pieces » et n'est plus demande ici.
// Lot 3, etape 3b (migration 100) : pieces rangees dans le registre des
// documents : carte grise recto et verso, assurance (page 2 s'il y a lieu),
// visite technique, photos du vehicule (avant, cote), procuration et CIN du
// proprietaire si « pas le proprietaire ». « Envoyer pour verification » n'est
// actif (et accepte par le serveur) que si toutes les pieces sont jointes.

import React, { useCallback, useEffect, useState } from 'react';
import BackButton from '../../../components/BackButton';
import StepProgress from '../../../components/driver/StepProgress';
import DocumentFaces from '../../../components/driver/DocumentFaces';
import {
  View, Text, TouchableOpacity, ScrollView,
  StyleSheet, ActivityIndicator,
} from 'react-native';
import { showMessage } from '../../../utils/dialogs';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import {
  getMyDocuments, submitRegistration,
  DriverDocumentsData, RegistryDocumentType, REGISTRY_LABELS,
  VEHICLE_DOCUMENT_TYPES, OWNER_DOCUMENT_TYPES,
  PHOTO_QUALITY_NOTE, VEHICLE_PHOTOS_NOTE, OWNER_AUTHORIZATION_NOTE,
} from '../../../services/documentService';
import { COLORS } from '../../../constants/theme';

type Props = {
  navigation: NativeStackNavigationProp<any>;
  route:      RouteProp<{ DocumentUpload: { driverId: string } }, 'DocumentUpload'>;
};

export default function DocumentUploadScreen({ navigation, route }: Props) {
  const { driverId } = route.params;
  const [data,       setData]       = useState<DriverDocumentsData | null>(null);
  const [loading,    setLoading]    = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    const result = await getMyDocuments();
    if (result.error || !result.data) {
      showMessage('Erreur', result.error ?? 'Vos documents ne peuvent pas être affichés.');
    } else {
      setData(result.data);
    }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function handleSubmit() {
    setSubmitting(true);
    const result = await submitRegistration();
    setSubmitting(false);
    if (result.error) {
      showMessage('Envoi impossible', result.error);
      return;
    }
    console.log('[FTM-DEBUG] Onboarding - Registration submitted', { driverId });
    navigation.navigate('PendingVerification', { driverId });
  }

  if (loading || !data) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  const types: RegistryDocumentType[] = [...VEHICLE_DOCUMENT_TYPES, ...(data.not_owner ? OWNER_DOCUMENT_TYPES : [])];
  const ready = !!data.all_sent;

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <BackButton />
      <StepProgress step={5} />

      <Text style={styles.title}>Pièces du véhicule</Text>
      <Text style={styles.subtitle}>Format : Photo ou PDF (5 Mo au plus)</Text>
      <Text style={styles.noteYellow}>{PHOTO_QUALITY_NOTE}</Text>

      {types.map(t => {
        const doc = data.documents.find(d => d.document_type === t);
        const lbl = REGISTRY_LABELS[t];
        return (
          <View key={t} style={styles.card}>
            <Text style={styles.cardTitle}>{lbl.icon} {lbl.fr}</Text>
            {t === 'vehicle_photos' ? <Text style={styles.hint}>{VEHICLE_PHOTOS_NOTE}</Text> : null}
            {t === 'owner_authorization' ? <Text style={styles.hint}>{OWNER_AUTHORIZATION_NOTE}</Text> : null}
            <DocumentFaces driverId={driverId} type={t} doc={doc} onChanged={load} confirmIfVerified={false} />
          </View>
        );
      })}

      <TouchableOpacity
        style={[styles.button, (!ready || submitting) && styles.buttonDisabled]}
        onPress={handleSubmit}
        disabled={!ready || submitting}
      >
        {submitting
          ? <ActivityIndicator color="#fff" />
          : <Text style={styles.buttonText}>Envoyer pour vérification</Text>}
      </TouchableOpacity>
      {!ready ? (
        <Text style={styles.hintCenter}>Envoyez toutes les pièces demandées pour continuer.</Text>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center:       { flex: 1, alignItems: 'center', justifyContent: 'center' },
  container:    { padding: 20, paddingBottom: 40 },
  title:        { fontSize: 22, fontWeight: '700', marginBottom: 6, color: '#1A1A2E' },
  subtitle:     { fontSize: 13, color: '#888', marginBottom: 12 },
  noteYellow:   {
    backgroundColor: '#FFF8E1', borderRadius: 10, padding: 12, marginBottom: 14, color: '#7A5B00', fontSize: 13,
  },
  card:         {
    borderWidth: 1, borderColor: '#E0E0E0', borderRadius: 12,
    padding: 16, marginBottom: 14, backgroundColor: '#FAFAFA',
  },
  cardTitle:    { fontSize: 15, fontWeight: '700', color: '#1A1A2E', marginBottom: 4 },
  hint:         { fontSize: 12, color: '#666', fontStyle: 'italic', marginBottom: 4 },
  hintCenter:   { fontSize: 12, color: '#666', textAlign: 'center', marginTop: 8 },
  button:        {
    backgroundColor: COLORS.primary, borderRadius: 12,
    padding: 16, alignItems: 'center', marginTop: 12,
  },
  buttonDisabled: { backgroundColor: '#B0BEC5' },
  buttonText:    { color: '#fff', fontWeight: '700', fontSize: 16 },
});
