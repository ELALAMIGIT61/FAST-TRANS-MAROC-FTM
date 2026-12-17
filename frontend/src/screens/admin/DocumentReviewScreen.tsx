// /screens/admin/DocumentReviewScreen.tsx
// Fast Trans Maroc — verification des documents par l'administrateur.
// Lot 2, etape 2b (maquette planche B v2) : liste et detail lus dans le
// registre des documents (migrations 097 et 098). En tete du detail : age
// calcule et villes d'activite ; puis « Chauffeur » (CIN, permis, selfies)
// et « Vehicule » (carte grise, assurance, visite technique). Chaque face
// s'ouvre a part ; selfies : bouton pour comparer avec la CIN (recto).
import React, { useEffect, useState, useCallback } from 'react';
import BackButton from '../../components/BackButton';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  Modal,
  TextInput,
  RefreshControl,
  ActivityIndicator,
  Linking,
  ScrollView,
  Platform,
  Image,
} from 'react-native';
import { showMessage } from '../../utils/dialogs';
import { COLORS } from '../../constants/theme';
import { vehicleCategoryWithIcon } from '../../constants/vehicleCategories';
import {
  getDocumentReviewList, getDriverDocumentsForReview, verifyDocument, rejectDocument, ReviewListItem,
} from '../../services/adminService';
import {
  DriverDocumentsData, RegistryDocument, RegistryDocumentType,
  REGISTRY_LABELS, getDocumentFileLink, ageFromBirthDate,
  sideLabel, orderedFiles, VEHICLE_DOCUMENT_TYPES, OWNER_DOCUMENT_TYPES, addYearIso,
} from '../../services/documentService';
import { formatIsoDateFr } from '../../components/DateOnlyField';

const DRIVER_TYPES: RegistryDocumentType[] = ['cin', 'driver_license', 'selfies'];
// Lot 3 (etape 3b) : vehicule = carte grise, assurance, visite technique, photos ;
// procuration et CIN du proprietaire si le chauffeur n'est pas le proprietaire.
const VEHICLE_TYPES: RegistryDocumentType[] = VEHICLE_DOCUMENT_TYPES;
const LIST_ORDER: RegistryDocumentType[] = [...DRIVER_TYPES, ...VEHICLE_TYPES, ...OWNER_DOCUMENT_TYPES];

function statusIcon(status: string | undefined) {
  if (status === 'verified') return '✅';
  if (status === 'rejected') return '❌';
  if (!status) return '✏️';
  return '🟡';
}

function statusLabel(doc: RegistryDocument | undefined) {
  if (!doc) return 'Pas encore envoyé';
  if (doc.status === 'verified') return 'Vérifié';
  if (doc.status === 'rejected') return 'Rejeté';
  return 'En attente';
}

// Volet 4b-5 : date a partir de laquelle la visite technique est exigee,
// aide au controle de l'administrateur. Lot 3 (Q37) : 1 an apres la 1re mise
// en circulation (avant : 5 ans).
// (addYearIso rend deja la date au format JJ/MM/AAAA)
function inspectionRequiredFrom(firstServiceDate: string): string {
  return addYearIso(firstServiceDate.slice(0, 10));
}

// Lot 4 (F7, choix b) : une photo s'ouvre dans l'application (fenetre
// d'agrandissement) ; un PDF s'ouvre dans le navigateur.
function isImageFile(file: string): boolean {
  return /\.(jpe?g|png)$/i.test(file.split('?')[0]);
}

async function openFile(file: string, onImage?: (url: string) => void) {
  const link = await getDocumentFileLink(file);
  if (link.error || !link.url) {
    showMessage('Ouverture impossible', link.error ?? "Le document n'a pas pu être ouvert.");
    return;
  }
  if (onImage && isImageFile(file)) {
    onImage(link.url);
    return;
  }
  // Lot 4 (F7) : sur ordinateur, toujours le meme onglet « Document FTM »
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const w = window.open(link.url, 'ftm-document');
    if (w) { w.focus(); return; }
  }
  Linking.openURL(link.url);
}

export default function DocumentReviewScreen() {
  const [drivers, setDrivers] = useState<ReviewListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DriverDocumentsData | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  // Lot 4 (F7, choix b) : photo agrandie dans l'application
  const [viewer, setViewer] = useState<{ url: string; title: string } | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectTarget, setRejectTarget] = useState<RegistryDocumentType | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  const loadDrivers = useCallback(async () => {
    const result = await getDocumentReviewList();
    if (result.error) {
      showMessage('Erreur', result.error);
    } else {
      setDrivers(result.drivers ?? []);
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  const loadDetail = useCallback(async (driverId: string) => {
    setDetailLoading(true);
    const result = await getDriverDocumentsForReview(driverId);
    setDetailLoading(false);
    if (result.error || !result.data) {
      showMessage('Erreur', result.error ?? 'Documents introuvables.');
      return;
    }
    setDetail(result.data);
  }, []);

  useEffect(() => { loadDrivers(); }, [loadDrivers]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    loadDrivers();
  }, [loadDrivers]);

  const openDriver = (id: string) => {
    setSelectedId(id);
    setDetail(null);
    setRejectTarget(null);
    setRejectReason('');
    loadDetail(id);
  };

  const closeDriver = () => {
    setSelectedId(null);
    setDetail(null);
    setRejectTarget(null);
    setRejectReason('');
  };

  // Apres une action : detail et liste relus (le chauffeur peut sortir de la liste)
  const refreshAll = async (driverId: string) => {
    await Promise.all([loadDetail(driverId), loadDrivers()]);
  };

  const handleVerify = async (docType: RegistryDocumentType) => {
    if (!detail) return;
    setIsProcessing(true);
    const result = await verifyDocument(detail.driver_id, docType, '');
    if (result.success) {
      await refreshAll(detail.driver_id);
    } else {
      showMessage('Erreur', result.error ?? 'Une erreur est survenue');
    }
    setIsProcessing(false);
  };

  const handleRejectConfirm = async () => {
    if (!detail || !rejectTarget || !rejectReason.trim()) {
      showMessage('Requis', 'Veuillez saisir un motif de rejet.');
      return;
    }
    setIsProcessing(true);
    const result = await rejectDocument(detail.driver_id, rejectTarget, '', rejectReason.trim());
    if (result.success) {
      setRejectTarget(null);
      setRejectReason('');
      await refreshAll(detail.driver_id);
    } else {
      showMessage('Erreur', result.error ?? 'Une erreur est survenue');
    }
    setIsProcessing(false);
  };

  const renderDriverCard = ({ item }: { item: ReviewListItem }) => {
    const statuses = item.statuses ?? {};
    const shown = LIST_ORDER.filter(t => statuses[t] !== undefined || DRIVER_TYPES.includes(t) || VEHICLE_TYPES.includes(t));
    return (
      <TouchableOpacity style={styles.card} onPress={() => openDriver(item.driver_id)}>
        <Text style={styles.cardName}>👤 {item.full_name}</Text>
        <Text style={styles.cardSub}>
          {item.vehicle_category ? vehicleCategoryWithIcon(item.vehicle_category) : '🚚 Véhicule non indiqué'}
          {item.license_plate ? ` — ${item.license_plate}` : ''}
        </Text>
        <Text style={styles.cardSub}>Inscrit le {new Date(item.created_at).toLocaleDateString('fr-MA')}</Text>
        {item.activity_cities.length > 0 ? (
          <Text style={styles.cardSub}>Villes : {item.activity_cities.join(', ')}</Text>
        ) : null}
        <View style={styles.docRow}>
          {shown.map(t => (
            // Pastille et nom dans deux textes separes : sur certains telephones
            // Android, la pastille 🟡 faussait la largeur et coupait le dernier mot.
            <View key={t} style={styles.docBadgeRow}>
              <Text style={styles.docBadgeIcon}>{statusIcon(statuses[t])}</Text>
              <Text style={styles.docBadge}> {REGISTRY_LABELS[t].fr}</Text>
            </View>
          ))}
        </View>
        <Text style={styles.viewDocs}>Voir les documents →</Text>
      </TouchableOpacity>
    );
  };

  const renderDocument = (t: RegistryDocumentType) => {
    if (!detail) return null;
    const doc = detail.documents.find(d => d.document_type === t);
    const label = REGISTRY_LABELS[t];
    const cinRecto = detail.documents.find(d => d.document_type === 'cin')?.files.find(f => f.side === 'recto');
    const firstService = detail.documents.find(d => d.document_type === 'vehicle_registration')?.first_service_date;
    return (
      <View key={t} style={styles.docSection}>
        <Text style={styles.docSectionTitle}>── {label.icon} {label.fr} ──</Text>
        <Text style={styles.docStatus}>{statusIcon(doc?.status)} {statusLabel(doc)}</Text>
        {doc?.status === 'rejected' && doc.rejection_reason ? (
          <Text style={styles.reason}>Raison : {doc.rejection_reason}</Text>
        ) : null}
        {doc && doc.missing_sides.length > 0 ? (
          <Text style={styles.missing}>
            À compléter par le chauffeur : {doc.missing_sides.map(s => sideLabel(t, s)).join(', ')}
          </Text>
        ) : null}
        {doc?.document_number ? <Text style={styles.docInfo}>N° : {doc.document_number}</Text> : null}
        {doc?.expiry_date ? <Text style={styles.docInfo}>Expire : {formatIsoDateFr(doc.expiry_date)}</Text> : null}
        {t === 'vehicle_registration' && doc?.first_service_date ? (
          <Text style={styles.docInfo}>1re mise en circulation : {formatIsoDateFr(doc.first_service_date)}</Text>
        ) : null}
        {/* Seance 3b : cases Q7 (carte grise) et Q6 (assurance) dans leur partie */}
        {t === 'vehicle_registration' ? (
          <Text style={styles.docInfo}>{detail.not_owner ? '✅' : '⬜'} N'est pas le propriétaire du véhicule</Text>
        ) : null}
        {t === 'insurance' ? (
          <Text style={styles.docInfo}>{detail.insurance_third_party ? '✅' : '⬜'} Conduite par un tiers autorisée</Text>
        ) : null}
        {t === 'technical_inspection' && firstService ? (
          <Text style={styles.docHint}>
            Véhicule mis en circulation le {formatIsoDateFr(firstService)} → visite technique exigée à partir du {inspectionRequiredFrom(firstService)}
          </Text>
        ) : null}
        {t === 'selfies' ? (
          <Text style={styles.docHint}>Comparez les visages avec la photo de la CIN.</Text>
        ) : null}
        {t === 'owner_authorization' ? (
          <Text style={styles.docHint}>
            Vérifiez que la légalisation date de moins de 3 mois et que le nom du propriétaire correspond à la carte grise.
            {doc?.expiry_date ? '' : ' (Pas de date de fin indiquée.)'}
          </Text>
        ) : null}
        {t === 'owner_cin' ? (
          <Text style={styles.docHint}>Vérifiez que le nom correspond au propriétaire sur la carte grise.</Text>
        ) : null}
        {t === 'vehicle_photos' ? (
          <Text style={styles.docHint}>Vérifiez que la plaque est lisible sur la photo avant et que le véhicule correspond à la carte grise.</Text>
        ) : null}

        <View style={styles.faceButtons}>
          {(doc ? orderedFiles(doc) : []).map(f => (
            <TouchableOpacity key={f.side} style={styles.faceBtn} onPress={() => openFile(f.file, url => setViewer({ url, title: `${REGISTRY_LABELS[t].fr} — ${sideLabel(t, f.side)}` }))}>
              <Text style={styles.faceBtnText}>
                🔍 {sideLabel(t, f.side)}
              </Text>
            </TouchableOpacity>
          ))}
          {t === 'selfies' && cinRecto ? (
            <TouchableOpacity style={styles.faceBtn} onPress={() => openFile(cinRecto.file, url => setViewer({ url, title: "Carte d'identité (CIN) — Recto" }))}>
              <Text style={styles.faceBtnText}>🔍 CIN recto</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        {doc?.status === 'pending' && (
          <View style={styles.actionRow}>
            <TouchableOpacity
              style={[styles.actionBtn, styles.validateBtn]}
              onPress={() => handleVerify(t)}
              disabled={isProcessing}
            >
              <Text style={styles.actionBtnText}>✅ Valider</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.actionBtn, styles.rejectBtn]}
              onPress={() => setRejectTarget(t)}
              disabled={isProcessing}
            >
              <Text style={styles.actionBtnText}>❌ Rejeter</Text>
            </TouchableOpacity>
          </View>
        )}
        {rejectTarget === t && (
          <View style={styles.rejectForm}>
            <TextInput
              style={styles.rejectInput}
              placeholder="Ex: Document illisible"
              value={rejectReason}
              onChangeText={setRejectReason}
              multiline
            />
            <TouchableOpacity
              style={styles.confirmRejectBtn}
              onPress={handleRejectConfirm}
              disabled={isProcessing}
            >
              <Text style={styles.confirmRejectText}>Confirmer le rejet</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    );
  };

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  const age = ageFromBirthDate(detail?.birth_date);

  return (
    <View style={styles.container}>
      <BackButton />
      <FlatList
        data={drivers}
        keyExtractor={item => item.driver_id}
        renderItem={renderDriverCard}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListHeaderComponent={
          <Text style={styles.header}>Documents en attente ({drivers.length})</Text>
        }
        ListEmptyComponent={
          <Text style={styles.empty}>✅ Aucun document en attente.</Text>
        }
      />

      <Modal visible={!!selectedId} animationType="slide" onRequestClose={closeDriver}>
        <ScrollView style={styles.modal}>
          <TouchableOpacity onPress={closeDriver} style={styles.closeBtn}>
            <Text style={styles.closeBtnText}>✕ Fermer</Text>
          </TouchableOpacity>
          {detailLoading && !detail ? <ActivityIndicator color={COLORS.primary} /> : null}
          {detail ? (
            <>
              <Text style={styles.modalName}>👤 {detail.full_name}</Text>
              <Text style={styles.modalSub}>Prénom montré aux clients : {detail.first_name ?? 'non indiqué'}</Text>
              <Text style={styles.modalSub}>📞 {detail.phone_number}</Text>
              <Text style={styles.modalSub}>
                {detail.birth_date ? `Né(e) le ${formatIsoDateFr(detail.birth_date)} (${age} ans)` : 'Date de naissance non indiquée'}
                {detail.activity_cities.length > 0 ? `  ·  Villes : ${detail.activity_cities.join(', ')}` : ''}
              </Text>
              <Text style={styles.modalSub}>
                {detail.vehicle_category ? vehicleCategoryWithIcon(detail.vehicle_category) : '🚚 Véhicule non indiqué'}
                {detail.vehicle_brand || detail.vehicle_model ? ` | ${[detail.vehicle_brand, detail.vehicle_model].filter(Boolean).join(' ')}` : ''}
              </Text>
              {detail.license_plate ? <Text style={styles.modalSub}>Plaque : {detail.license_plate}</Text> : null}
              {detail.vehicle_capacity_kg ? (
                <Text style={styles.modalSub}>Capacité utile : {detail.vehicle_capacity_kg} kg</Text>
              ) : null}
              {detail.license_plate ? (
                <Text style={styles.docHint}>
                  ⚠️ Avant de valider : vérifiez que la plaque {detail.license_plate} figure sur la carte grise, l'assurance et la visite technique, et que la catégorie correspond à la carte grise.
                </Text>
              ) : null}

              {detail.is_verified && (
                <View style={styles.verifiedBanner}>
                  <Text style={styles.verifiedBannerText}>✅ Dossier complet validé !</Text>
                </View>
              )}

              <Text style={styles.partTitle}>👤 Chauffeur</Text>
              {DRIVER_TYPES.map(renderDocument)}
              <Text style={styles.partTitle}>🚚 Véhicule</Text>
              {VEHICLE_TYPES.map(renderDocument)}
              {detail.not_owner ? (
                <>
                  <Text style={styles.partTitle}>👥 Propriétaire</Text>
                  {OWNER_DOCUMENT_TYPES.map(renderDocument)}
                </>
              ) : null}
              <View style={{ height: 30 }} />
            </>
          ) : null}
        </ScrollView>
        <Modal visible={!!viewer} transparent animationType="fade" onRequestClose={() => setViewer(null)}>
          <View style={styles.viewerBg}>
            <View style={styles.viewerBox}>
              <TouchableOpacity onPress={() => setViewer(null)} style={styles.viewerClose}>
                <Text style={styles.viewerCloseText}>× Fermer</Text>
              </TouchableOpacity>
              {viewer ? <Text style={styles.viewerTitle}>{viewer.title}</Text> : null}
              {viewer ? <Image source={{ uri: viewer.url }} style={styles.viewerImage} resizeMode="contain" /> : null}
            </View>
          </View>
        </Modal>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F7FA' },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { fontSize: 18, fontWeight: '700', color: COLORS.primary, padding: 16, paddingBottom: 8 },
  card: {
    backgroundColor: '#FFF',
    margin: 12,
    marginBottom: 0,
    borderRadius: 12,
    padding: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
    elevation: 2,
  },
  cardName: { fontSize: 15, fontWeight: '700', color: '#1A1A2E', marginBottom: 4 },
  cardSub: { fontSize: 13, color: '#666', marginBottom: 2 },
  docRow: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 8, gap: 6 },
  docBadge: { fontSize: 12, color: '#555' },
  docBadgeRow: { flexDirection: 'row', alignItems: 'center', marginRight: 8 },
  // Largeur fixe : evite que la pastille 🟡 soit coupee sur certains telephones Android
  docBadgeIcon: { fontSize: 12, width: 20, textAlign: 'center' },
  viewDocs: { marginTop: 10, color: COLORS.primary, fontWeight: '600', fontSize: 13 },
  empty: { textAlign: 'center', color: '#888', marginTop: 40, fontSize: 15 },
  modal: { flex: 1, backgroundColor: '#F5F7FA', padding: 16 },
  closeBtn: { alignSelf: 'flex-end', padding: 8, marginBottom: 8 },
  closeBtnText: { color: '#888', fontSize: 14 },
  modalName: { fontSize: 18, fontWeight: '700', color: '#1A1A2E', marginBottom: 4 },
  modalSub: { fontSize: 13, color: '#666', marginBottom: 2 },
  verifiedBanner: {
    backgroundColor: '#D1FAE5',
    borderRadius: 8,
    padding: 10,
    marginVertical: 12,
    alignItems: 'center',
  },
  verifiedBannerText: { color: '#065F46', fontWeight: '700', fontSize: 14 },
  docSection: {
    backgroundColor: '#FFF',
    borderRadius: 10,
    padding: 14,
    marginTop: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 1,
  },
  docSectionTitle: { fontSize: 14, fontWeight: '700', color: '#333', marginBottom: 6 },
  docStatus: { fontSize: 13, color: '#555', marginBottom: 4 },
  docInfo: { fontSize: 13, color: '#444', marginBottom: 2 },
  docHint: { fontSize: 12, color: '#555', fontStyle: 'italic', marginTop: 2, marginBottom: 2 },
  reason: { fontSize: 13, color: '#DC3545', fontWeight: '600', marginBottom: 4 },
  missing: { fontSize: 13, color: '#B45309', marginBottom: 4 },
  partTitle: {
    fontSize: 16, fontWeight: '700', color: COLORS.primary, marginTop: 16,
    paddingBottom: 4, borderBottomWidth: 2, borderBottomColor: COLORS.primary,
  },
  faceButtons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  faceBtn: {
    borderWidth: 1, borderColor: COLORS.primary, borderRadius: 8,
    paddingVertical: 6, paddingHorizontal: 10,
  },
  faceBtnText: { color: COLORS.primary, fontWeight: '600', fontSize: 13 },
  viewDocBtn: { color: COLORS.primary, fontWeight: '600', fontSize: 13, marginTop: 6 },
  actionRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  actionBtn: {
    flex: 1,
    borderRadius: 8,
    padding: 10,
    alignItems: 'center',
  },
  validateBtn: { backgroundColor: '#10B981' },
  rejectBtn: { backgroundColor: '#EF4444' },
  actionBtnText: { color: '#FFF', fontWeight: '700', fontSize: 13 },
  rejectForm: { marginTop: 10 },
  rejectInput: {
    borderWidth: 1,
    borderColor: '#DDD',
    borderRadius: 8,
    padding: 10,
    fontSize: 13,
    color: '#333',
    backgroundColor: '#FFF',
    minHeight: 60,
  },
  confirmRejectBtn: {
    backgroundColor: '#EF4444',
    borderRadius: 8,
    padding: 10,
    alignItems: 'center',
    marginTop: 8,
  },
  confirmRejectText: { color: '#FFF', fontWeight: '700', fontSize: 13 },
  viewerBg:        { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', padding: 12 },
  viewerBox:       { backgroundColor: '#fff', borderRadius: 14, padding: 14 },
  viewerClose:     { alignSelf: 'flex-end', paddingVertical: 4 },
  viewerCloseText: { color: '#888', fontSize: 16 },
  viewerTitle:     { fontSize: 16, fontWeight: '700', color: '#1A1A2E' },
  viewerImage:     { width: '100%', height: 460, borderRadius: 10, marginTop: 10, backgroundColor: '#F1F3F5' },
});
