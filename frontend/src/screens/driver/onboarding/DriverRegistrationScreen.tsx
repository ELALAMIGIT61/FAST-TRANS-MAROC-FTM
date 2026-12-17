// /screens/driver/onboarding/DriverRegistrationScreen.tsx
// Fast Trans Maroc — lot 2, etape 2c (maquette planche A v3, etapes 1 et 2)
// Inscription du chauffeur, « la personne d'abord » (lot 3, etape 3b : prenom) :
//   Étape 1 « Vous »       : nom (comme sur la CIN), telephone, villes d'activite,
//                            CIN (numero, date de naissance, expiration), permis
//                            (numero, expiration) ;
//   Étape 2 « Vos pieces » : CIN et permis recto et verso, selfies (appareil
//                            photo avant).
// La fiche du chauffeur est creee des l'ouverture de l'ecran (Q25). Tout passe
// par les fonctions du serveur (registre des documents, migrations 097 et 098).
// Les etapes 3 a 5 (vehicule) restent les ecrans actuels jusqu'au lot 3.

import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  BackHandler,
  Linking,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import LogoutButton from '../../../components/LogoutButton';
import StepProgress from '../../../components/driver/StepProgress';
import DateOnlyField, { todayIsoDate, yearsAgoIsoDate } from '../../../components/DateOnlyField';
import CityPicker from '../../../components/CityPicker';
import { showMessage, confirmAction } from '../../../utils/dialogs';
import {
  startDriverRegistration, getMyDocuments, saveNameAndCities, saveDocumentInfo, firstNameToSave,
  uploadDocumentFace, getDocumentFileLink, pickSelfieFromCamera, pickDocument,
  pickImageFromCamera, ageFromBirthDate,
  DriverDocumentsData, RegistryDocument, RegistryDocumentType,
  REGISTRY_LABELS, SIDE_LABELS, DOCUMENT_SIDES,
  PHOTO_QUALITY_NOTE, DOCUMENTS_PURPOSE_NOTE, SELFIE_SHOWN_NOTE,
} from '../../../services/documentService';
import { COLORS } from '../../../constants/theme';

type Props = {
  navigation: NativeStackNavigationProp<any>;
};

const PERSON_TYPES: RegistryDocumentType[] = ['cin', 'driver_license', 'selfies'];

const REPLACE_VALID_WARNING =
  "Ce document sera revérifié par l'administrateur. Continuer ?";

function facesComplete(data: DriverDocumentsData | null): boolean {
  if (!data) return false;
  return PERSON_TYPES.every(t => {
    const doc = data.documents.find(d => d.document_type === t);
    const sides = DOCUMENT_SIDES[t] ?? [];
    return !!doc && sides.every(s => doc.files.some(f => f.side === s));
  });
}

export default function DriverRegistrationScreen({ navigation }: Props) {
  const [step,      setStep]      = useState<1 | 2>(1);
  const [data,      setData]      = useState<DriverDocumentsData | null>(null);
  const [loading,   setLoading]   = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving,    setSaving]    = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy,      setBusy]      = useState<string | null>(null);   // « type:face » en cours d'envoi
  const [choosing,  setChoosing]  = useState<string | null>(null);   // « type:face » : Photo / Fichier

  // Étape 1 « Vous »
  const [fullName,      setFullName]      = useState('');
  const [firstName,     setFirstName]     = useState('');
  const [storedFirst,   setStoredFirst]   = useState<string | null>(null);   // lot 4, F5
  const [cities,        setCities]        = useState<string[]>([]);
  const [cinNumber,     setCinNumber]     = useState('');
  const [birthDate,     setBirthDate]     = useState<string | null>(null);
  const [cinExpiry,     setCinExpiry]     = useState<string | null>(null);
  const [licenseNumber, setLicenseNumber] = useState('');
  const [licenseExpiry, setLicenseExpiry] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const result = await getMyDocuments();
    if (result.error || !result.data) {
      setLoadError(result.error ?? 'Vos informations ne peuvent pas être affichées.');
      return null;
    }
    setLoadError(null);
    setData(result.data);
    return result.data;
  }, []);

  // Ouverture : fiche du chauffeur creee si besoin (Q25), puis formulaire prerempli
  // (inscription reprise apres avoir quitte l'application).
  const init = useCallback(async () => {
    setLoading(true);
    const started = await startDriverRegistration();
    if (started.error) {
      setLoadError(started.error);
      setLoading(false);
      return;
    }
    const d = await reload();
    if (d) {
      const docOf = (t: RegistryDocumentType) => d.documents.find(x => x.document_type === t);
      setFullName(d.full_name ?? '');
      setFirstName(d.first_name ?? '');
      setStoredFirst(d.first_name ?? null);
      setCities(d.activity_cities ?? []);
      setCinNumber(docOf('cin')?.document_number ?? '');
      setBirthDate(d.birth_date ? d.birth_date.slice(0, 10) : null);
      setCinExpiry(docOf('cin')?.expiry_date ? docOf('cin')!.expiry_date!.slice(0, 10) : null);
      setLicenseNumber(docOf('driver_license')?.document_number ?? '');
      setLicenseExpiry(docOf('driver_license')?.expiry_date ? docOf('driver_license')!.expiry_date!.slice(0, 10) : null);
      console.log('[FTM-DEBUG] Registration - Opened', { driverId: d.driver_id });
    }
    setLoading(false);
  }, [reload]);

  useEffect(() => { init(); }, [init]);

  // Bouton « retour » d'Android : de l'étape 2 vers l'étape 1
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (step === 2) { setStep(1); return true; }
      return false;
    });
    return () => sub.remove();
  }, [step]);

  const docOf = (t: RegistryDocumentType) => data?.documents.find(d => d.document_type === t);

  // ------------------------------------------------------------- Étape 1
  const today = todayIsoDate();
  const age = ageFromBirthDate(birthDate);
  const step1Complete =
    fullName.trim().length >= 3 && firstName.trim().length >= 2 && cities.length > 0 &&
    cinNumber.trim().length > 0 && !!birthDate && !!cinExpiry &&
    licenseNumber.trim().length > 0 && !!licenseExpiry;

  async function saveStep1() {
    setFormError(null);
    const name = fullName.trim().replace(/\s+/g, ' ');
    if (name.length < 3) { setFormError('Saisissez votre nom et votre prénom, comme sur votre CIN.'); return; }
    const first = firstNameToSave(firstName, storedFirst);   // lot 4, F5
    if (first.length < 2) { setFormError('Saisissez votre prénom, comme sur votre CIN.'); return; }
    if (cities.length === 0) { setFormError("Choisissez au moins une ville d'activité."); return; }
    if (age !== null && age < 18) { setFormError('Vous devez avoir au moins 18 ans.'); return; }
    if (cinExpiry && cinExpiry < today) { setFormError("Votre CIN est expirée : renouvelez-la avant de vous inscrire."); return; }
    if (licenseExpiry && licenseExpiry < today) { setFormError('Votre permis est expiré : renouvelez-le avant de vous inscrire.'); return; }

    setSaving(true);
    const steps: Array<() => Promise<{ error?: string }>> = [
      () => saveNameAndCities(name, cities, first),
      () => saveDocumentInfo('cin', cinNumber.trim().toUpperCase(), cinExpiry!, birthDate),
      () => saveDocumentInfo('driver_license', licenseNumber.trim().toUpperCase(), licenseExpiry!),
    ];
    for (const run of steps) {
      const result = await run();
      if (result.error) {
        setSaving(false);
        setFormError(result.error);
        return;
      }
    }
    await reload();
    setSaving(false);
    console.log('[FTM-DEBUG] Registration - Step 1 saved');
    setStep(2);
  }

  // ------------------------------------------------------------- Étape 2
  async function sendFace(t: RegistryDocumentType, side: string, source: 'camera' | 'file' | 'selfie') {
    if (!data) return;
    const key = `${t}:${side}`;
    const picked = source === 'selfie' ? await pickSelfieFromCamera()
      : source === 'camera' ? await pickImageFromCamera() : await pickDocument();
    if (!picked) return;
    if (docOf(t)?.status === 'verified') {
      const ok = await confirmAction('Confirmation', REPLACE_VALID_WARNING, { confirmLabel: 'Continuer' });
      if (!ok) return;
    }
    setChoosing(null);
    setBusy(key);
    const result = await uploadDocumentFace(data.driver_id, t, side, picked.uri, picked.mimeType);
    setBusy(null);
    if (result.error) {
      showMessage('Envoi impossible', result.error);
      return;
    }
    await reload();
  }

  async function openFile(file: string) {
    const link = await getDocumentFileLink(file);
    if (link.error || !link.url) {
      showMessage('Ouverture impossible', link.error ?? "Le document n'a pas pu être ouvert.");
      return;
    }
    Linking.openURL(link.url);
  }

  function renderFaces(t: RegistryDocumentType, doc: RegistryDocument | undefined) {
    const sides = DOCUMENT_SIDES[t] ?? [];
    const isSelfie = t === 'selfies';
    return sides.map(side => {
      const key  = `${t}:${side}`;
      const file = doc?.files.find(f => f.side === side);
      return (
        <React.Fragment key={side}>
        <View style={styles.faceRow}>
          <Text style={styles.faceLabel}>{SIDE_LABELS[side] ?? side}</Text>
          <Text style={[styles.faceState, file ? styles.faceSent : styles.faceMissing]}>
            {file ? (isSelfie ? '✅ Pris' : '✅ Envoyé') : (isSelfie ? 'Non pris' : 'Non envoyé')}
          </Text>
          {busy === key ? (
            <ActivityIndicator color={COLORS.primary} />
          ) : (
            <View style={styles.faceButtons}>
              {file ? (
                <TouchableOpacity style={styles.viewBtn} onPress={() => openFile(file.file)}>
                  <Text style={styles.viewBtnText}>Voir</Text>
                </TouchableOpacity>
              ) : null}
              {isSelfie ? (
                <TouchableOpacity style={file ? styles.replaceBtn : styles.primaryBtn}
                  onPress={() => sendFace(t, side, 'selfie')} disabled={busy !== null}>
                  <Text style={file ? styles.replaceBtnText : styles.primaryBtnText}>
                    {file ? 'Remplacer' : '📷 Prendre'}
                  </Text>
                </TouchableOpacity>
              ) : file && choosing !== key ? (
                <TouchableOpacity style={styles.replaceBtn} onPress={() => setChoosing(key)} disabled={busy !== null}>
                  <Text style={styles.replaceBtnText}>Remplacer</Text>
                </TouchableOpacity>
              ) : (
                <>
                  <TouchableOpacity style={styles.primaryBtn} onPress={() => sendFace(t, side, 'camera')} disabled={busy !== null}>
                    <Text style={styles.primaryBtnText}>📷 Photo</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.primaryBtn} onPress={() => sendFace(t, side, 'file')} disabled={busy !== null}>
                    <Text style={styles.primaryBtnText}>📁 Fichier</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          )}
        </View>
        {isSelfie && side === 'visage' ? <Text style={styles.hint}>{SELFIE_SHOWN_NOTE}</Text> : null}
        </React.Fragment>
      );
    });
  }

  // ----------------------------------------------------------- Affichage
  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={COLORS.primary} size="large" />
      </View>
    );
  }
  if (loadError && !data) {
    return (
      <View style={styles.center}>
        <LogoutButton />
        <Text style={styles.formError}>{loadError}</Text>
        <TouchableOpacity style={styles.viewBtn} onPress={init}>
          <Text style={styles.viewBtnText}>Réessayer</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (step === 1) {
    return (
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <LogoutButton />
        <StepProgress step={1} />
        <Text style={styles.title}>Vous</Text>

        <Text style={styles.fieldLabel}>Nom et prénom (comme sur la CIN)</Text>
        <TextInput style={styles.input} value={fullName} onChangeText={setFullName}
          placeholder="Nom et prénom" maxLength={100} />

        <Text style={styles.fieldLabel}>Prénom (montré aux clients)</Text>
        <TextInput style={styles.input} value={firstName} onChangeText={setFirstName}
          placeholder="Prénom" maxLength={50} />

        <Text style={styles.fieldLabel}>Téléphone</Text>
        <Text style={[styles.input, styles.readOnly]}>{data?.phone_number ?? ''}</Text>

        <Text style={styles.fieldLabel}>Villes d'activité</Text>
        <View style={styles.chips}>
          {cities.map(c => (
            <TouchableOpacity key={c} style={styles.chip} onPress={() => setCities(cities.filter(x => x !== c))}>
              <Text style={styles.chipText}>{c} ✕</Text>
            </TouchableOpacity>
          ))}
        </View>
        <CityPicker
          value=""
          placeholder="＋ Ajouter une ville"
          onChange={c => { if (!cities.includes(c)) setCities([...cities, c]); }}
        />

        <Text style={styles.sectionTitle}>{REGISTRY_LABELS.cin.icon} {REGISTRY_LABELS.cin.fr}</Text>
        <Text style={styles.fieldLabel}>Numéro de CIN</Text>
        <TextInput style={styles.input} value={cinNumber} onChangeText={v => setCinNumber(v.toUpperCase())}
          placeholder="Ex. : AB123456" autoCapitalize="characters" maxLength={30} />
        <DateOnlyField label="Date de naissance" value={birthDate} onChange={setBirthDate}
          maxDate={today} openOn={yearsAgoIsoDate(30)}
          error={age !== null && age < 18 ? 'Vous devez avoir au moins 18 ans.' : null} />
        <DateOnlyField label="Date d'expiration" value={cinExpiry} onChange={setCinExpiry}
          minDate={today} />

        <Text style={styles.sectionTitle}>{REGISTRY_LABELS.driver_license.icon} {REGISTRY_LABELS.driver_license.fr}</Text>
        <Text style={styles.fieldLabel}>Numéro de permis</Text>
        <TextInput style={styles.input} value={licenseNumber} onChangeText={v => setLicenseNumber(v.toUpperCase())}
          placeholder="Ex. : B123456" autoCapitalize="characters" maxLength={30} />
        <DateOnlyField label="Date d'expiration" value={licenseExpiry} onChange={setLicenseExpiry}
          minDate={today} />

        {formError ? <Text style={styles.formError}>{formError}</Text> : null}

        <TouchableOpacity
          style={[styles.nextBtn, (!step1Complete || saving) && styles.btnDisabled]}
          onPress={saveStep1}
          disabled={!step1Complete || saving}
        >
          {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.nextBtnText}>Suivant</Text>}
        </TouchableOpacity>
      </ScrollView>
    );
  }

  const ready = facesComplete(data);
  return (
    <ScrollView contentContainerStyle={styles.container}>
      <StepProgress step={2} />
      <Text style={styles.title}>Vos pièces</Text>
      <Text style={styles.noteYellow}>{PHOTO_QUALITY_NOTE}</Text>
      <Text style={styles.noteBlue}>{DOCUMENTS_PURPOSE_NOTE}</Text>

      {PERSON_TYPES.map(t => {
        const doc = docOf(t);
        const lbl = REGISTRY_LABELS[t];
        return (
          <View key={t} style={styles.card}>
            <Text style={styles.cardTitle}>{lbl.icon} {lbl.fr}</Text>
            {doc?.status === 'rejected' && doc.rejection_reason ? (
              <Text style={styles.formError}>Raison : {doc.rejection_reason}</Text>
            ) : null}
            {renderFaces(t, doc)}
            {t === 'selfies' ? (
              <Text style={styles.hint}>Visage dégagé ; pour le second, tenez votre CIN à côté du visage.</Text>
            ) : null}
          </View>
        );
      })}

      <View style={styles.navRow}>
        <TouchableOpacity style={styles.backBtn} onPress={() => setStep(1)} disabled={busy !== null}>
          <Text style={styles.backBtnText}>Retour</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.nextBtn, styles.navNext, (!ready || busy !== null) && styles.btnDisabled]}
          onPress={() => navigation.navigate('VehicleInfo')}
          disabled={!ready || busy !== null}
        >
          <Text style={styles.nextBtnText}>Suivant</Text>
        </TouchableOpacity>
      </View>
      {!ready ? <Text style={styles.hintCenter}>Envoyez toutes les pièces pour continuer.</Text> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container:    { padding: 20, paddingBottom: 40 },
  center:       { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20 },
  title:        { fontSize: 22, fontWeight: '700', color: '#1A1A2E', marginBottom: 16 },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: '#1A1A2E', marginTop: 20, marginBottom: 8 },
  fieldLabel:   { fontSize: 13, color: '#555', marginBottom: 6, marginTop: 6 },
  input: {
    borderWidth: 1, borderColor: '#DDD', borderRadius: 10, paddingHorizontal: 14,
    paddingVertical: 12, fontSize: 15, marginBottom: 10, backgroundColor: '#FFF', color: '#1A1A2E',
  },
  readOnly:     { backgroundColor: '#F1F3F5', color: '#555' },
  chips:        { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  chip:         { backgroundColor: '#E8F0FB', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
  chipText:     { color: COLORS.primary, fontWeight: '600' },
  noteYellow: {
    backgroundColor: '#FFF8E1', borderRadius: 10, padding: 12, marginBottom: 8, color: '#7A5B00', fontSize: 13,
  },
  noteBlue: {
    backgroundColor: '#E8F0FB', borderRadius: 10, padding: 12, marginBottom: 16, color: COLORS.primary, fontSize: 13,
  },
  card: {
    borderWidth: 1, borderColor: '#E0E0E0', borderRadius: 12,
    padding: 16, marginBottom: 14, backgroundColor: '#FAFAFA',
  },
  cardTitle:    { fontSize: 15, fontWeight: '700', color: '#1A1A2E', marginBottom: 8 },
  faceRow:      { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', paddingVertical: 8, gap: 8 },
  faceLabel:    { width: 70, fontWeight: '600', color: '#333' },
  faceState:    { flex: 1, minWidth: 80, fontSize: 13 },
  faceSent:     { color: '#28A745' },
  faceMissing:  { color: '#999' },
  faceButtons:  { flexDirection: 'row', gap: 8 },
  primaryBtn:   { borderWidth: 1, borderColor: COLORS.primary, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  primaryBtnText: { color: COLORS.primary, fontWeight: '600', fontSize: 13 },
  replaceBtn:   { backgroundColor: '#FFF', borderWidth: 1, borderColor: '#999', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  replaceBtnText: { color: '#333', fontWeight: '600', fontSize: 13 },
  viewBtn:      { borderWidth: 1, borderColor: COLORS.primary, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  viewBtnText:  { color: COLORS.primary, fontWeight: '600', fontSize: 13 },
  hint:         { fontSize: 12, color: '#666', fontStyle: 'italic', marginTop: 4 },
  hintCenter:   { fontSize: 12, color: '#666', textAlign: 'center', marginTop: 8 },
  formError:    { color: COLORS.alert, marginVertical: 8, fontSize: 13 },
  navRow:       { flexDirection: 'row', gap: 12, marginTop: 12 },
  navNext:      { flex: 1, marginTop: 0 },
  backBtn: {
    flex: 1, borderWidth: 1, borderColor: COLORS.primary, borderRadius: 12,
    paddingVertical: 16, alignItems: 'center',
  },
  backBtnText:  { color: COLORS.primary, fontSize: 16, fontWeight: '700' },
  nextBtn: {
    backgroundColor: COLORS.primary, borderRadius: 12, paddingVertical: 16,
    alignItems: 'center', marginTop: 20,
  },
  nextBtnText:  { color: '#FFF', fontSize: 16, fontWeight: '700' },
  btnDisabled:  { opacity: 0.45 },
});
