// /components/driver/PersonalDocumentsSection.tsx
// Fast Trans Maroc — lot 2, etape 2b (maquette planche B v2, partie « Moi »)
// « Mes documents » : nom et villes d'activite, CIN, permis (recto et verso),
// selfies. Lot 3 (etape 3b) : prenom en champ separe (Q39).
// Tout passe par les fonctions du serveur (registre des documents,
// migrations 097 et 098). Chaque envoi remet le document en attente.

import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Linking,
  ActivityIndicator,
} from 'react-native';
import { showMessage, confirmAction } from '../../utils/dialogs';
import {
  getMyDocuments, saveNameAndCities, saveDocumentInfo, uploadDocumentFace, firstNameToSave, formatFirstName, SELFIE_SHOWN_NOTE,
  getDocumentFileLink, pickSelfieFromCamera, pickDocument, pickImageFromCamera,
  DriverDocumentsData, RegistryDocument, RegistryDocumentType,
  REGISTRY_LABELS, SIDE_LABELS, DOCUMENT_SIDES,
} from '../../services/documentService';
import DateOnlyField, { todayIsoDate, formatIsoDateFr, yearsAgoIsoDate } from '../DateOnlyField';
import CityPicker from '../CityPicker';
import { COLORS } from '../../constants/theme';

type Props = {
  // Appele apres chaque enregistrement (l'ecran peut rafraichir le reste)
  onChanged?: () => void;
};

const PERSONAL_TYPES: RegistryDocumentType[] = ['cin', 'driver_license', 'selfies'];

const REPLACE_VALID_WARNING =
  "Ce document sera revérifié par l'administrateur. Vous serez indisponible " +
  "jusqu'à sa validation. Continuer ?";

const NAME_CHANGE_WARNING =
  "Votre carte d'identité (CIN) repassera en attente de vérification avec le " +
  "nouveau nom. Vous serez indisponible jusqu'à sa validation. Continuer ?";

function badge(doc: RegistryDocument | undefined) {
  if (!doc) return { label: 'À compléter', color: '#DC3545', icon: '✏️' };
  if (doc.status === 'rejected') return { label: 'Refusé', color: '#DC3545', icon: '❌' };
  if (doc.missing_sides.length > 0) return { label: 'À compléter', color: '#DC3545', icon: '✏️' };
  if (doc.status === 'verified') return { label: 'Vérifié', color: '#28A745', icon: '✅' };
  if (doc.status === 'expired') return { label: 'Expiré', color: '#DC3545', icon: '⚠️' };
  return { label: 'En attente', color: '#F39C12', icon: '🟡' };
}

export default function PersonalDocumentsSection({ onChanged }: Props) {
  const [data,    setData]    = useState<DriverDocumentsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy,    setBusy]    = useState<string | null>(null);   // « type:face » en cours d'envoi
  const [choosing, setChoosing] = useState<string | null>(null); // « type:face » : choix Photo / Fichier

  // Nom et villes
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [draftName,   setDraftName]   = useState('');
  const [draftFirst,  setDraftFirst]  = useState('');
  const [draftCities, setDraftCities] = useState<string[]>([]);
  const [identityError, setIdentityError] = useState<string | null>(null);

  // Informations de la CIN ou du permis
  const [editingInfo, setEditingInfo] = useState<'cin' | 'driver_license' | null>(null);
  const [draftNumber, setDraftNumber] = useState('');
  const [draftExpiry, setDraftExpiry] = useState<string | null>(null);
  const [draftBirth,  setDraftBirth]  = useState<string | null>(null);
  const [infoError,   setInfoError]   = useState<string | null>(null);
  const [savingForm,  setSavingForm]  = useState(false);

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

  // ---------------------------------------------------------------- Nom et villes
  function openIdentity() {
    setDraftName(data?.full_name ?? '');
    setDraftFirst(data?.first_name ?? '');
    setDraftCities(data?.activity_cities ?? []);
    setIdentityError(null);
    setEditingIdentity(true);
  }

  async function saveIdentity() {
    const name = draftName.trim().replace(/\s+/g, ' ');
    if (name.length < 3) {
      setIdentityError('Saisissez votre nom et votre prénom, comme sur votre CIN.');
      return;
    }
    const first = firstNameToSave(draftFirst, data?.first_name);   // lot 4, F5
    if (first.length < 2) {
      setIdentityError('Saisissez votre prénom, comme sur votre CIN.');
      return;
    }
    if (draftCities.length === 0) {
      setIdentityError("Choisissez au moins une ville d'activité.");
      return;
    }
    // Un nom corrige, ou un prenom deja saisi puis corrige, remet la CIN en attente
    const firstChanged = !!data?.first_name && first !== data.first_name;
    if ((name !== (data?.full_name ?? '') || firstChanged) && docOf('cin')) {
      const ok = await confirmAction('Confirmation', NAME_CHANGE_WARNING, { confirmLabel: 'Continuer' });
      if (!ok) return;
    }
    setSavingForm(true);
    const result = await saveNameAndCities(name, draftCities, first);
    setSavingForm(false);
    if (result.error) {
      setIdentityError(result.error);
      return;
    }
    setEditingIdentity(false);
    await afterChange();
  }

  // ------------------------------------------------- Informations CIN / permis
  function openInfo(t: 'cin' | 'driver_license') {
    const doc = docOf(t);
    setDraftNumber(doc?.document_number ?? '');
    setDraftExpiry(doc?.expiry_date ? doc.expiry_date.slice(0, 10) : null);
    setDraftBirth(t === 'cin' && data?.birth_date ? data.birth_date.slice(0, 10) : null);
    setInfoError(null);
    setEditingInfo(t);
  }

  async function saveInfo() {
    if (!editingInfo) return;
    const number = draftNumber.trim().toUpperCase();
    if (!number) {
      setInfoError('Saisissez le numéro du document.');
      return;
    }
    if (editingInfo === 'cin' && !draftBirth) {
      setInfoError('Saisissez votre date de naissance.');
      return;
    }
    if (!draftExpiry) {
      setInfoError("Saisissez la date d'expiration.");
      return;
    }
    if (draftExpiry < todayIsoDate()) {
      setInfoError("La date d'expiration ne peut pas être déjà passée.");
      return;
    }
    const doc = docOf(editingInfo);
    if (doc?.status === 'verified') {
      const ok = await confirmAction('Confirmation', REPLACE_VALID_WARNING, { confirmLabel: 'Continuer' });
      if (!ok) return;
    }
    setSavingForm(true);
    const result = await saveDocumentInfo(editingInfo, number, draftExpiry,
      editingInfo === 'cin' ? draftBirth : null);
    setSavingForm(false);
    if (result.error) {
      setInfoError(result.error);
      return;
    }
    setEditingInfo(null);
    await afterChange();
  }

  // ------------------------------------------------------------- Envoi d'une face
  async function sendFace(t: RegistryDocumentType, side: string, source: 'camera' | 'file' | 'selfie') {
    if (!data) return;
    const key = `${t}:${side}`;
    const picked = source === 'selfie' ? await pickSelfieFromCamera()
      : source === 'camera' ? await pickImageFromCamera() : await pickDocument();
    if (!picked) return;

    const doc = docOf(t);
    if (doc?.status === 'verified') {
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
    await afterChange();
  }

  async function openFile(file: string) {
    const link = await getDocumentFileLink(file);
    if (link.error || !link.url) {
      showMessage('Ouverture impossible', link.error ?? "Le document n'a pas pu être ouvert.");
      return;
    }
    Linking.openURL(link.url);
  }

  // ----------------------------------------------------------------- Affichage
  if (loading) {
    return <ActivityIndicator color={COLORS.primary} style={{ marginVertical: 16 }} />;
  }
  if (loadError || !data) {
    return (
      <View style={styles.card}>
        <Text style={styles.formError}>{loadError}</Text>
        <TouchableOpacity style={styles.viewBtn} onPress={() => { setLoading(true); load(); }}>
          <Text style={styles.viewBtnText}>Réessayer</Text>
        </TouchableOpacity>
      </View>
    );
  }

  function renderFaces(t: RegistryDocumentType, doc: RegistryDocument | undefined) {
    const sides = DOCUMENT_SIDES[t] ?? [];
    const isSelfie = t === 'selfies';
    return sides.map(side => {
      const key  = `${t}:${side}`;
      const file = doc?.files.find(f => f.side === side);
      const sentLabel = isSelfie ? '✅ Pris' : '✅ Envoyé';
      const missingLabel = isSelfie ? 'Non pris' : 'Non envoyé';
      return (
        <View key={side}>
          <View style={styles.faceRow}>
            <Text style={styles.faceLabel}>{SIDE_LABELS[side] ?? side}</Text>
            <Text style={[styles.faceState, file ? styles.faceSent : styles.faceMissing]}>
              {file ? sentLabel : missingLabel}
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
        </View>
      );
    });
  }

  function renderInfoForm(t: 'cin' | 'driver_license') {
    return (
      <View style={styles.form}>
        <Text style={styles.fieldLabel}>{t === 'cin' ? 'Numéro de CIN' : 'Numéro de permis'}</Text>
        <TextInput
          style={styles.input}
          placeholder={t === 'cin' ? 'Ex. : AB123456' : 'Ex. : B123456'}
          value={draftNumber}
          onChangeText={v => setDraftNumber(v.toUpperCase())}
          autoCapitalize="characters"
          maxLength={30}
        />
        {t === 'cin' ? (
          <DateOnlyField label="Date de naissance" value={draftBirth} onChange={setDraftBirth}
            maxDate={todayIsoDate()} openOn={yearsAgoIsoDate(30)} />
        ) : null}
        <DateOnlyField label="Date d'expiration" value={draftExpiry} onChange={setDraftExpiry}
          minDate={todayIsoDate()} />
        {infoError ? <Text style={styles.formError}>{infoError}</Text> : null}
        {savingForm ? <ActivityIndicator color={COLORS.primary} /> : (
          <View style={styles.actionRow}>
            <TouchableOpacity style={styles.replaceBtn} onPress={saveInfo}>
              <Text style={styles.replaceBtnText}>💾 Enregistrer</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.cancelBtn} onPress={() => setEditingInfo(null)}>
              <Text style={styles.cancelBtnText}>Annuler</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    );
  }

  function renderDocument(t: RegistryDocumentType) {
    const doc  = docOf(t);
    const cfg  = badge(doc);
    const lbl  = REGISTRY_LABELS[t];
    const oldPhoto = t === 'driver_license' ? doc?.files.find(f => f.side === 'unique') : undefined;
    const hasInfo = t === 'cin' || t === 'driver_license';
    return (
      <View key={t} style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>{lbl.icon} {lbl.fr}</Text>
          <Text style={[styles.statusBadge, { color: cfg.color }]}>{cfg.icon} {cfg.label}</Text>
        </View>
        {doc?.status === 'rejected' && doc.rejection_reason ? (
          <Text style={styles.reason}>Raison : {doc.rejection_reason}</Text>
        ) : null}
        {doc?.document_number ? (
          <Text style={styles.detail}>
            N° : {doc.document_number}
            {t === 'cin' && data?.birth_date ? `  ·  Né(e) le ${formatIsoDateFr(data.birth_date)}` : ''}
          </Text>
        ) : null}
        {doc?.expiry_date ? <Text style={styles.detail}>Expire : {formatIsoDateFr(doc.expiry_date)}</Text> : null}
        {t === 'selfies' ? (
          <Text style={styles.hint}>Visage dégagé ; pour le second, tenez votre CIN à côté du visage.</Text>
        ) : null}

        {hasInfo && editingInfo !== t ? (
          <TouchableOpacity style={styles.linkBtn} onPress={() => openInfo(t as 'cin' | 'driver_license')}>
            <Text style={styles.linkBtnText}>
              ✏️ {doc?.document_number ? 'Modifier les informations' : 'Saisir les informations'}
            </Text>
          </TouchableOpacity>
        ) : null}
        {hasInfo && editingInfo === t ? renderInfoForm(t as 'cin' | 'driver_license') : null}

        {renderFaces(t, doc)}

        {oldPhoto ? (
          <View style={styles.faceRow}>
            <Text style={styles.faceLabel}>Ancienne photo</Text>
            <Text style={styles.faceState}> </Text>
            <TouchableOpacity style={styles.viewBtn} onPress={() => openFile(oldPhoto.file)}>
              <Text style={styles.viewBtnText}>Voir</Text>
            </TouchableOpacity>
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View>
      <Text style={styles.sectionTitle}>👤 Moi</Text>

      <View style={styles.card}>
        <Text style={styles.identity}>
          {data.full_name ?? ''}{data.phone_number ? `  ·  ${data.phone_number}` : ''}
        </Text>
        <Text style={data.first_name ? styles.detail : styles.reason}>
          Prénom : {data.first_name ? formatFirstName(data.first_name) : 'à compléter'}
        </Text>
        <Text style={styles.detail}>
          Villes d'activité : {data.activity_cities.length > 0 ? data.activity_cities.join(', ') : 'à choisir'}
        </Text>
        {!editingIdentity ? (
          <TouchableOpacity style={styles.linkBtn} onPress={openIdentity}>
            <Text style={styles.linkBtnText}>✏️ Modifier nom, prénom et villes</Text>
          </TouchableOpacity>
        ) : (
          <View style={styles.form}>
            <Text style={styles.fieldLabel}>Nom et prénom (comme sur la CIN)</Text>
            <TextInput style={styles.input} value={draftName} onChangeText={setDraftName}
              placeholder="Nom et prénom" maxLength={100} />
            <Text style={styles.fieldLabel}>Prénom (montré aux clients)</Text>
            <TextInput style={styles.input} value={draftFirst} onChangeText={setDraftFirst}
              placeholder="Prénom" maxLength={50} />
            <Text style={styles.fieldLabel}>Villes d'activité</Text>
            <View style={styles.chips}>
              {draftCities.map(c => (
                <TouchableOpacity key={c} style={styles.chip}
                  onPress={() => setDraftCities(draftCities.filter(x => x !== c))}>
                  <Text style={styles.chipText}>{c} ✕</Text>
                </TouchableOpacity>
              ))}
            </View>
            <CityPicker
              value=""
              placeholder="+ Ajouter une ville"
              onChange={c => { if (!draftCities.includes(c)) setDraftCities([...draftCities, c]); }}
            />
            {identityError ? <Text style={styles.formError}>{identityError}</Text> : null}
            {savingForm ? <ActivityIndicator color={COLORS.primary} /> : (
              <View style={styles.actionRow}>
                <TouchableOpacity style={styles.replaceBtn} onPress={saveIdentity}>
                  <Text style={styles.replaceBtnText}>💾 Enregistrer</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.cancelBtn} onPress={() => setEditingIdentity(false)}>
                  <Text style={styles.cancelBtnText}>Annuler</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        )}
      </View>

      {PERSONAL_TYPES.map(renderDocument)}
    </View>
  );
}

const styles = StyleSheet.create({
  sectionTitle: {
    fontSize: 17, fontWeight: '700', color: COLORS.primary, marginTop: 4, marginBottom: 10,
    paddingBottom: 4, borderBottomWidth: 2, borderBottomColor: COLORS.primary,
  },
  card: {
    borderWidth: 1, borderColor: '#E0E0E0', borderRadius: 12,
    padding: 16, marginBottom: 14, backgroundColor: '#FAFAFA',
  },
  cardHeader:  { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 },
  cardTitle:   { fontSize: 15, fontWeight: '700', color: '#1A1A2E', flexShrink: 1 },
  statusBadge: { fontSize: 13, fontWeight: '600' },
  identity:    { fontSize: 14, fontWeight: '700', color: '#1A1A2E', marginBottom: 4 },
  detail:      { fontSize: 13, color: '#555', marginBottom: 4 },
  hint:        { fontSize: 12, color: '#666', fontStyle: 'italic', marginBottom: 6 },
  reason:      { fontSize: 13, color: '#DC3545', fontWeight: '600', marginBottom: 6 },
  faceRow:     { flexDirection: 'row', alignItems: 'center', marginTop: 10, minHeight: 40 },
  faceLabel:   { width: 76, fontSize: 13, color: '#333' },
  faceState:   { flex: 1, fontSize: 13 },
  faceSent:    { color: '#28A745', fontWeight: '600' },
  faceMissing: { color: '#888' },
  faceButtons: { flexDirection: 'row', gap: 6 },
  viewBtn: {
    borderWidth: 1, borderColor: COLORS.primary, borderRadius: 8,
    paddingVertical: 7, paddingHorizontal: 12, alignSelf: 'flex-start',
  },
  viewBtnText:    { color: COLORS.primary, fontWeight: '600', fontSize: 13 },
  primaryBtn: {
    borderWidth: 1, borderColor: COLORS.primary, borderRadius: 8,
    paddingVertical: 7, paddingHorizontal: 10, backgroundColor: '#F0F4FF',
  },
  primaryBtnText: { color: COLORS.primary, fontWeight: '600', fontSize: 13 },
  replaceBtn: {
    borderWidth: 1, borderColor: '#DC3545', borderRadius: 8,
    paddingVertical: 7, paddingHorizontal: 12,
  },
  replaceBtnText: { color: '#DC3545', fontWeight: '600', fontSize: 13 },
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
  cancelBtn: {
    borderWidth: 1, borderColor: '#999', borderRadius: 8,
    paddingVertical: 8, paddingHorizontal: 14,
  },
  cancelBtnText: { color: '#555', fontWeight: '600', fontSize: 13 },
  chips:    { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  chip: {
    backgroundColor: '#E7F1FF', borderWidth: 1, borderColor: '#B6D4FE',
    borderRadius: 16, paddingVertical: 5, paddingHorizontal: 10,
  },
  chipText: { color: '#084298', fontSize: 13, fontWeight: '600' },
});
