// /screens/driver/onboarding/LegalDocumentsScreen.tsx
// Fast Trans Maroc — P2 — Step 2
// Volet 4b-5 : dates de la carte grise (expiration + 1re mise en circulation),
// saisie des dates sans decalage de fuseau (DateOnlyField), NB visite technique.
// Lot 2, etape 2c : « Papiers du vehicule », etape 4 sur 5 ; le permis est saisi
// a l'etape « Vous » (registre) et n'est plus demande ici.
// Lot 3, etape 3b (migration 100) : enregistre dans le registre des documents
// (fonctions du serveur) ; cases « conduite par un tiers » (Q6) et « pas le
// proprietaire » (Q7) ; procuration : date de fin facultative (Q38) ; visite
// technique : 1 an (Q37).

import React, { useCallback, useEffect, useState } from 'react';
import BackButton from '../../../components/BackButton';
import StepProgress from '../../../components/driver/StepProgress';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { showMessage } from '../../../utils/dialogs';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import {
  getMyDocuments, saveVehicleOptions, saveVehicleDocumentInfo,
  TECHNICAL_INSPECTION_NOTE, OWNER_AUTHORIZATION_NOTE,
} from '../../../services/documentService';
import DateOnlyField, { todayIsoDate } from '../../../components/DateOnlyField';
import { COLORS } from '../../../constants/theme';

type Props = {
  navigation: NativeStackNavigationProp<any>;
  route:      RouteProp<{ LegalDocuments: { driverId: string } }, 'LegalDocuments'>;
};

// Dates au format 'YYYY-MM-DD' : la comparaison de chaines suffit.
function validateExpiryDate(value: string | null, label: string): string | null {
  if (!value) return null;
  if (value < todayIsoDate()) {
    return `${label} est déjà expiré(e). Renouvelez-le avant de vous inscrire.`;
  }
  return null;
}

function validatePastDate(value: string | null): string | null {
  if (!value) return null;
  if (value > todayIsoDate()) {
    return 'La date de 1re mise en circulation ne peut pas être dans le futur.';
  }
  return null;
}

export default function LegalDocumentsScreen({ navigation, route }: Props) {
  const { driverId } = route.params;

  // Le numero de la carte grise est la plaque saisie a l'etape « Votre vehicule »
  const [regNumber,        setRegNumber]        = useState('');
  const [regExpiry,        setRegExpiry]        = useState<string | null>(null);
  const [firstServiceDate, setFirstServiceDate] = useState<string | null>(null);
  const [insuranceNumber,  setInsuranceNumber]  = useState('');
  const [insuranceExpiry,  setInsuranceExpiry]  = useState<string | null>(null);
  const [techExpiry,       setTechExpiry]       = useState<string | null>(null);
  const [thirdParty,       setThirdParty]       = useState(false);
  const [notOwner,         setNotOwner]         = useState(false);
  const [ownerEnd,         setOwnerEnd]         = useState<string | null>(null);
  const [isLoading,        setIsLoading]        = useState(false);

  // Reprise : informations deja enregistrees
  const load = useCallback(async () => {
    const result = await getMyDocuments();
    if (result.error || !result.data) {
      console.log('[FTM-DEBUG] Onboarding - Vehicle papers load error', { driverId, error: result.error });
      return;
    }
    const d = result.data;
    const docOf = (t: string) => d.documents.find(x => x.document_type === t);
    setRegNumber(d.license_plate ?? '');
    setRegExpiry(docOf('vehicle_registration')?.expiry_date?.slice(0, 10) ?? null);
    setFirstServiceDate(docOf('vehicle_registration')?.first_service_date?.slice(0, 10) ?? null);
    setInsuranceNumber(docOf('insurance')?.document_number ?? '');
    setInsuranceExpiry(docOf('insurance')?.expiry_date?.slice(0, 10) ?? null);
    setTechExpiry(docOf('technical_inspection')?.expiry_date?.slice(0, 10) ?? null);
    setOwnerEnd(docOf('owner_authorization')?.expiry_date?.slice(0, 10) ?? null);
    setThirdParty(!!d.insurance_third_party);
    setNotOwner(!!d.not_owner);
  }, [driverId]);

  useEffect(() => { load(); }, [load]);

  const today = todayIsoDate();

  const regExpiryError       = validateExpiryDate(regExpiry,       'La carte grise');
  const firstServiceError    = validatePastDate(firstServiceDate);
  const insuranceExpiryError = validateExpiryDate(insuranceExpiry, "L'assurance");
  const techExpiryError      = validateExpiryDate(techExpiry,      'La visite technique');
  const ownerEndError        = validateExpiryDate(ownerEnd,        'La procuration');

  const hasErrors = Boolean(
    regExpiryError || firstServiceError || insuranceExpiryError || techExpiryError || ownerEndError
  );
  const isFormValid =
    regNumber.trim() && regExpiry && firstServiceDate &&
    insuranceNumber.trim() && insuranceExpiry &&
    techExpiry && !hasErrors;

  async function handleNext() {
    if (!isFormValid) return;
    setIsLoading(true);

    const steps: Array<() => Promise<{ error?: string }>> = [
      () => saveVehicleOptions(thirdParty, notOwner),
      () => saveVehicleDocumentInfo('vehicle_registration', regNumber.trim(), regExpiry, firstServiceDate),
      () => saveVehicleDocumentInfo('insurance', insuranceNumber.trim().toUpperCase(), insuranceExpiry),
      () => saveVehicleDocumentInfo('technical_inspection', null, techExpiry),
    ];
    if (notOwner) {
      steps.push(() => saveVehicleDocumentInfo('owner_authorization', null, ownerEnd));
    }
    for (const run of steps) {
      const result = await run();
      if (result.error) {
        setIsLoading(false);
        showMessage('Erreur', result.error);
        return;
      }
    }
    setIsLoading(false);
    console.log('[FTM-DEBUG] Onboarding - Vehicle papers saved', { driverId, notOwner });
    navigation.navigate('DocumentUpload', { driverId });
  }

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <BackButton />
      <StepProgress step={4} />

      <Text style={styles.title}>Papiers du véhicule</Text>

      <Text style={styles.sectionTitle}>📄 Carte grise</Text>
      <Text style={styles.input}>Numéro d'immatriculation : {regNumber || '—'}</Text>
      <DateOnlyField
        label="Date d'expiration"
        value={regExpiry}
        onChange={setRegExpiry}
        minDate={today}
        error={regExpiryError}
      />
      <DateOnlyField
        label="Date de 1re mise en circulation"
        value={firstServiceDate}
        onChange={setFirstServiceDate}
        maxDate={today}
        error={firstServiceError}
      />

      <Text style={styles.sectionTitle}>🛡️ Assurance</Text>
      <TextInput
        style={styles.input}
        placeholder="Numéro de police"
        value={insuranceNumber}
        onChangeText={v => setInsuranceNumber(v.toUpperCase())}
        autoCapitalize="characters"
        maxLength={30}
      />
      <DateOnlyField
        label="Date d'expiration"
        value={insuranceExpiry}
        onChange={setInsuranceExpiry}
        minDate={today}
        error={insuranceExpiryError}
      />
      <TouchableOpacity style={styles.checkRow} onPress={() => setThirdParty(!thirdParty)}>
        <Text style={styles.checkBox}>{thirdParty ? '☑️' : '⬜'}</Text>
        <Text style={styles.checkText}>Mon assurance autorise la conduite par un tiers</Text>
      </TouchableOpacity>

      <Text style={styles.sectionTitle}>🔧 Visite technique</Text>
      <DateOnlyField
        label="Date d'expiration"
        value={techExpiry}
        onChange={setTechExpiry}
        minDate={today}
        error={techExpiryError}
        hint={TECHNICAL_INSPECTION_NOTE}
      />

      <Text style={styles.sectionTitle}>👥 Propriétaire</Text>
      <TouchableOpacity style={styles.checkRow} onPress={() => setNotOwner(!notOwner)}>
        <Text style={styles.checkBox}>{notOwner ? '☑️' : '⬜'}</Text>
        <Text style={styles.checkText}>Je ne suis pas le propriétaire figurant sur la carte grise</Text>
      </TouchableOpacity>
      {notOwner ? (
        <>
          <Text style={styles.hint}>{OWNER_AUTHORIZATION_NOTE}</Text>
          <DateOnlyField
            label="Date de fin de la procuration ou du contrat (facultative)"
            value={ownerEnd}
            onChange={setOwnerEnd}
            minDate={today}
            error={ownerEndError}
          />
        </>
      ) : null}

      <TouchableOpacity
        style={[styles.button, (!isFormValid || isLoading) && styles.buttonDisabled]}
        onPress={handleNext}
        disabled={!isFormValid || isLoading}
      >
        {isLoading
          ? <ActivityIndicator color="#fff" />
          : <Text style={styles.buttonText}>Suivant →</Text>
        }
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container:     { padding: 20, paddingBottom: 40 },
  title:         { fontSize: 22, fontWeight: '700', marginBottom: 20, color: '#1A1A2E' },
  sectionTitle:  { fontSize: 15, fontWeight: '700', color: '#1A1A2E', marginBottom: 10, marginTop: 6 },
  input:         {
    borderWidth: 1, borderColor: '#DDD', borderRadius: 10,
    padding: 14, marginBottom: 14, fontSize: 15, backgroundColor: '#FAFAFA',
  },
  hint:          { fontSize: 12, color: '#666', fontStyle: 'italic', marginBottom: 8 },
  checkRow:      { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, gap: 8, marginBottom: 10 },
  checkBox:      { fontSize: 18 },
  checkText:     { flex: 1, fontSize: 14, color: '#1A1A2E' },
  button:        {
    backgroundColor: COLORS.primary, borderRadius: 12,
    padding: 16, alignItems: 'center', marginTop: 8,
  },
  buttonDisabled: { backgroundColor: '#B0BEC5' },
  buttonText:    { color: '#fff', fontWeight: '700', fontSize: 16 },
});
