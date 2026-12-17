// /components/driver/VehicleDocumentsSection.tsx
// Fast Trans Maroc — lot 3, etape 3b (maquette planche B v2, partie « Mon vehicule »)
// « Mes documents » : cases Q6 et Q7, carte grise (recto et verso), assurance
// (page 1, page 2 facultative), visite technique (Q37 : 1 an), photos du
// vehicule (avant, cote), procuration ou contrat et CIN du proprietaire si
// « pas le proprietaire ». Tout passe par les fonctions du serveur (registre des
// documents, migrations 099 et 100). Chaque envoi remet le document en attente.
// Seance 3b (proposition du porteur) : case Q6 dans l'encadre Assurance et case
// Q7 dans l'encadre Carte grise, avant « Modifier les informations ».

import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import { confirmAction } from '../../utils/dialogs';
import {
  getMyDocuments, saveVehicleOptions, saveVehicleDocumentInfo,
  DriverDocumentsData, RegistryDocument, RegistryDocumentType, REGISTRY_LABELS,
  VEHICLE_DOCUMENT_TYPES, OWNER_DOCUMENT_TYPES,
  TECHNICAL_INSPECTION_NOTE, OWNER_AUTHORIZATION_NOTE, VEHICLE_PHOTOS_NOTE, addYearIso,
  vehiclePhotosAdvised, VEHICLE_PHOTOS_ADVISED_BADGE, VEHICLE_PHOTOS_ADVISED_NOTE,
} from '../../services/documentService';
import DocumentFaces from './DocumentFaces';
import DateOnlyField, { todayIsoDate, formatIsoDateFr } from '../DateOnlyField';
import { COLORS } from '../../constants/theme';

type Props = {
  onChanged?: () => void;
};

type InfoType = 'vehicle_registration' | 'insurance' | 'technical_inspection' | 'owner_authorization';

const REPLACE_VALID_WARNING =
  "Ce document sera revérifié par l'administrateur. Vous serez indisponible " +
  "jusqu'à sa validation. Continuer ?";
const NOT_OWNER_WARNING =
  "Vous devrez joindre la procuration (ou le contrat de location) et la CIN du " +
  "propriétaire. Vous serez indisponible jusqu'à leur validation. Continuer ?";

export function documentBadge(doc: RegistryDocument | undefined) {
  if (!doc) return { label: 'À compléter', color: '#DC3545', icon: '✏️' };
  if (doc.status === 'rejected') return { label: 'Refusé', color: '#DC3545', icon: '❌' };
  if (doc.missing_sides.length > 0) return { label: 'À compléter', color: '#DC3545', icon: '✏️' };
  if (doc.status === 'verified') return { label: 'Vérifié', color: '#28A745', icon: '✅' };
  if (doc.status === 'expired') return { label: 'Expiré', color: '#DC3545', icon: '⚠️' };
  return { label: 'En attente', color: '#F39C12', icon: '🟡' };
}

export default function VehicleDocumentsSection({ onChanged }: Props) {
  const [data,      setData]      = useState<DriverDocumentsData | null>(null);
  const [loading,   setLoading]   = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [editing,     setEditing]     = useState<InfoType | null>(null);
  const [draftNumber, setDraftNumber] = useState('');
  const [draftExpiry, setDraftExpiry] = useState<string | null>(null);
  const [draftFirst,  setDraftFirst]  = useState<string | null>(null);
  const [formError,   setFormError]   = useState<string | null>(null);
  const [saving,      setSaving]      = useState(false);

  const load = useCallback(async () => {
    const result = await getMyDocuments();
    if (result.error || !result.data) {
      setLoadError(result.error ?? 'Vos documents ne peuvent pas être affichés.');
    } else {
      setLoadError(null);
      setData(result.data);
    }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const afterChange = async () => {
    await load();
    onChanged?.();
  };

  const docOf = (t: RegistryDocumentType) => data?.documents.find(d => d.document_type === t);

  // ------------------------------------------------------------- Cases Q6 et Q7
  async function toggleOption(which: 'third' | 'owner') {
    if (!data) return;
    const third = which === 'third' ? !data.insurance_third_party : !!data.insurance_third_party;
    const notOwner = which === 'owner' ? !data.not_owner : !!data.not_owner;
    if (which === 'owner' && notOwner) {
      const ok = await confirmAction('Confirmation', NOT_OWNER_WARNING, { confirmLabel: 'Continuer' });
      if (!ok) return;
    }
    setSaving(true);
    const result = await saveVehicleOptions(third, notOwner);
    setSaving(false);
    if (result.error) {
      setLoadError(result.error);
      return;
    }
    await afterChange();
  }

  // ------------------------------------------------------ Numero et dates
  function openInfo(t: InfoType) {
    const doc = docOf(t);
    setDraftNumber(doc?.document_number ?? '');
    setDraftExpiry(doc?.expiry_date ? doc.expiry_date.slice(0, 10) : null);
    setDraftFirst(doc?.first_service_date ? doc.first_service_date.slice(0, 10) : null);
    setFormError(null);
    setEditing(t);
  }

  async function saveInfo() {
    if (!editing || !data) return;
    const today = todayIsoDate();
    const number = editing === 'vehicle_registration' ? (data.license_plate ?? '')
      : editing === 'insurance' ? draftNumber.trim().toUpperCase() : null;
    if (editing === 'insurance' && !number) {
      setFormError("Saisissez le numéro de police d'assurance.");
      return;
    }
    if (editing !== 'owner_authorization' && !draftExpiry) {
      setFormError("Saisissez la date d'expiration.");
      return;
    }
    if (draftExpiry && draftExpiry < today) {
      setFormError("La date ne peut pas être déjà passée.");
      return;
    }
    if (editing === 'vehicle_registration' && (!draftFirst || draftFirst > today)) {
      setFormError('Saisissez la date de 1re mise en circulation (pas dans le futur).');
      return;
    }
    if (docOf(editing)?.status === 'verified') {
      const ok = await confirmAction('Confirmation', REPLACE_VALID_WARNING, { confirmLabel: 'Continuer' });
      if (!ok) return;
    }
    setSaving(true);
    const result = await saveVehicleDocumentInfo(editing, number, draftExpiry,
      editing === 'vehicle_registration' ? draftFirst : null);
    setSaving(false);
    if (result.error) {
      setFormError(result.error);
      return;
    }
    setEditing(null);
    await afterChange();
  }

  if (loading) {
    return <ActivityIndicator color={COLORS.primary} style={{ marginVertical: 16 }} />;
  }
  if (!data) {
    return (
      <View style={styles.card}>
        <Text style={styles.formError}>{loadError}</Text>
        <TouchableOpacity style={styles.linkBtn} onPress={() => { setLoading(true); load(); }}>
          <Text style={styles.linkBtnText}>Réessayer</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const firstService = docOf('vehicle_registration')?.first_service_date;

  function renderInfoForm(t: InfoType) {
    return (
      <View style={styles.form}>
        {t === 'insurance' ? (
          <>
            <Text style={styles.fieldLabel}>Numéro de police</Text>
            <TextInput style={styles.input} value={draftNumber} placeholder="Ex. : POL-789456"
              onChangeText={v => setDraftNumber(v.toUpperCase())} autoCapitalize="characters" maxLength={30} />
          </>
        ) : null}
        {t === 'vehicle_registration' ? (
          <Text style={styles.detail}>N° d'immatriculation : {data!.license_plate ?? '—'}</Text>
        ) : null}
        <DateOnlyField
          label={t === 'owner_authorization' ? 'Date de fin (facultative)' : "Date d'expiration"}
          value={draftExpiry} onChange={setDraftExpiry} minDate={todayIsoDate()}
          hint={t === 'technical_inspection' ? TECHNICAL_INSPECTION_NOTE : null} />
        {t === 'vehicle_registration' ? (
          <DateOnlyField label="Date de 1re mise en circulation" value={draftFirst} onChange={setDraftFirst}
            maxDate={todayIsoDate()} />
        ) : null}
        {formError ? <Text style={styles.formError}>{formError}</Text> : null}
        {saving ? <ActivityIndicator color={COLORS.primary} /> : (
          <View style={styles.actionRow}>
            <TouchableOpacity style={styles.replaceBtn} onPress={saveInfo}>
              <Text style={styles.replaceBtnText}>💾 Enregistrer</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.cancelBtn} onPress={() => setEditing(null)}>
              <Text style={styles.cancelBtnText}>Annuler</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    );
  }

  function renderDocument(t: RegistryDocumentType) {
    const doc = docOf(t);
    const advised = t === 'vehicle_photos' && vehiclePhotosAdvised(data, doc);   // lot 4, F4
    const cfg = advised ? VEHICLE_PHOTOS_ADVISED_BADGE : documentBadge(doc);
    const lbl = REGISTRY_LABELS[t];
    const infoType: InfoType | null =
      t === 'vehicle_registration' || t === 'insurance' || t === 'technical_inspection' || t === 'owner_authorization'
        ? t : null;
    return (
      <View key={t} style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>{lbl.icon} {lbl.fr}</Text>
          <Text style={[styles.statusBadge, { color: cfg.color }]}>{cfg.icon} {cfg.label}</Text>
        </View>
        {doc?.status === 'rejected' && doc.rejection_reason ? (
          <Text style={styles.reason}>Raison : {doc.rejection_reason}</Text>
        ) : null}
        {doc?.document_number ? <Text style={styles.detail}>N° : {doc.document_number}</Text> : null}
        {doc?.expiry_date ? (
          <Text style={styles.detail}>{t === 'owner_authorization' ? 'Fin' : 'Expire'} : {formatIsoDateFr(doc.expiry_date)}</Text>
        ) : null}
        {t === 'vehicle_registration' && doc?.first_service_date ? (
          <Text style={styles.detail}>1re mise en circulation : {formatIsoDateFr(doc.first_service_date)}</Text>
        ) : null}
        {t === 'technical_inspection' && firstService ? (
          <Text style={styles.hint}>Visite technique exigée à partir du {addYearIso(firstService)}.</Text>
        ) : null}
        {advised ? <Text style={styles.advised}>{VEHICLE_PHOTOS_ADVISED_NOTE}</Text> : null}
        {t === 'vehicle_photos' ? <Text style={styles.hint}>{VEHICLE_PHOTOS_NOTE}</Text> : null}
        {t === 'owner_authorization' ? <Text style={styles.hint}>{OWNER_AUTHORIZATION_NOTE}</Text> : null}

        {t === 'insurance' ? (
          <TouchableOpacity style={styles.checkRow} onPress={() => toggleOption('third')} disabled={saving}>
            <Text style={styles.checkBox}>{data!.insurance_third_party ? '☑️' : '⬜'}</Text>
            <Text style={styles.checkText}>Mon assurance autorise la conduite par un tiers</Text>
          </TouchableOpacity>
        ) : null}
        {t === 'vehicle_registration' ? (
          <>
            <TouchableOpacity style={styles.checkRow} onPress={() => toggleOption('owner')} disabled={saving}>
              <Text style={styles.checkBox}>{data!.not_owner ? '☑️' : '⬜'}</Text>
              <Text style={styles.checkText}>Je ne suis pas le propriétaire figurant sur la carte grise</Text>
            </TouchableOpacity>
            {data!.not_owner ? (
              <Text style={styles.hint}>→ Procuration et CIN du propriétaire à envoyer ci-dessous.</Text>
            ) : null}
          </>
        ) : null}

        {infoType && editing !== infoType ? (
          <TouchableOpacity style={styles.linkBtn} onPress={() => openInfo(infoType)}>
            <Text style={styles.linkBtnText}>
              ✏️ {doc?.expiry_date || doc?.document_number ? 'Modifier les informations' : 'Saisir les informations'}
            </Text>
          </TouchableOpacity>
        ) : null}
        {infoType && editing === infoType ? renderInfoForm(infoType) : null}

        <DocumentFaces driverId={data!.driver_id} type={t} doc={doc} onChanged={afterChange} />
      </View>
    );
  }

  return (
    <View>
      {loadError ? <Text style={styles.formError}>{loadError}</Text> : null}

      {VEHICLE_DOCUMENT_TYPES.map(renderDocument)}
      {data.not_owner ? OWNER_DOCUMENT_TYPES.map(renderDocument) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1, borderColor: '#E0E0E0', borderRadius: 12,
    padding: 16, marginBottom: 14, backgroundColor: '#FAFAFA',
  },
  cardHeader:  { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 },
  cardTitle:   { fontSize: 15, fontWeight: '700', color: '#1A1A2E', flexShrink: 1 },
  statusBadge: { fontSize: 13, fontWeight: '600' },
  detail:      { fontSize: 13, color: '#555', marginBottom: 4 },
  hint:        { fontSize: 12, color: '#666', fontStyle: 'italic', marginBottom: 6 },
  advised:     { fontSize: 13, color: '#E67E22', fontWeight: '600', marginBottom: 6 },
  reason:      { fontSize: 13, color: '#DC3545', fontWeight: '600', marginBottom: 6 },
  linkBtn:     { marginTop: 4, alignSelf: 'flex-start', paddingVertical: 4 },
  linkBtnText: { color: '#DC3545', fontWeight: '600', fontSize: 13 },
  form: { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#E0E0E0' },
  fieldLabel: { fontSize: 13, color: '#666', marginBottom: 4 },
  input: {
    borderWidth: 1, borderColor: '#DDD', borderRadius: 10,
    padding: 12, marginBottom: 10, fontSize: 15, backgroundColor: '#FFFFFF',
  },
  formError:  { color: '#DC3545', fontSize: 13, marginBottom: 6 },
  actionRow:  { flexDirection: 'row', gap: 8, marginTop: 6 },
  replaceBtn: {
    borderWidth: 1, borderColor: '#DC3545', borderRadius: 8,
    paddingVertical: 7, paddingHorizontal: 12,
  },
  replaceBtnText: { color: '#DC3545', fontWeight: '600', fontSize: 13 },
  cancelBtn: {
    borderWidth: 1, borderColor: '#999', borderRadius: 8,
    paddingVertical: 8, paddingHorizontal: 14,
  },
  cancelBtnText: { color: '#555', fontWeight: '600', fontSize: 13 },
  checkRow:  { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, gap: 8 },
  checkBox:  { fontSize: 18 },
  checkText: { flex: 1, fontSize: 14, color: '#1A1A2E' },
});
