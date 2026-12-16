// /screens/driver/DocumentStatusScreen.tsx
// Fast Trans Maroc — P2 — Suivi vérifications post-onboarding
// Volet 4b-5 : saisie de la nouvelle date à chaque remplacement, remplacement
// possible quel que soit le statut (renouvellement anticipé), affichage de la
// carte grise (expiration + 1re mise en circulation), erreurs visibles.
// C.1.2 : bloc « Mon véhicule » + changement de véhicule (même saisie qu'à
// l'inscription, étape 1) ; tout changement est revalidé par l'administrateur.
// Lot 3 (etape 3b, migration 100) : documents du vehicule lus dans le registre
// (VehicleDocumentsSection) ; changer de vehicule retire tous les documents du
// vehicule, a renvoyer (Q40).

import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { showMessage, confirmAction } from '../../utils/dialogs';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { supabase } from '../../lib/supabaseClient';
import {
  saveVehicleChange, VehicleChangeInput, VehicleCategoryCode,
  PHOTO_QUALITY_NOTE, DOCUMENTS_PURPOSE_NOTE,
} from '../../services/documentService';
import PersonalDocumentsSection from '../../components/driver/PersonalDocumentsSection';
import VehicleDocumentsSection from '../../components/driver/VehicleDocumentsSection';
import { COLORS } from '../../constants/theme';
import {
  VEHICLE_CATEGORIES as VEHICLE_CATEGORY_LIST,
  VEHICLE_CATEGORIES_INFO,
  MAX_VEHICLE_CAPACITY_KG,
} from '../../constants/vehicleCategories';

type Props = {
  navigation: NativeStackNavigationProp<any>;
};

interface VehicleInfo {
  vehicle_category:    VehicleCategoryCode;
  vehicle_brand:       string | null;
  vehicle_model:       string | null;
  license_plate:       string;
  vehicle_capacity_kg: number | null;
}

// Mêmes catégories et même contrôle de plaque qu'à l'inscription (étape 1).
// Migration 093 : les 3 catégories de VUL viennent du fichier commun (noms et exemples).
const VEHICLE_CATEGORIES: { value: VehicleCategoryCode; label: string; examples: string; icon: string }[] =
  VEHICLE_CATEGORY_LIST.map((c) => ({ value: c.code, label: c.label, examples: c.examples, icon: c.icon }));

const LICENSE_PLATE_REGEX = /^[0-9]{1,6}-[A-Z]-[0-9]+$/;

// Lot 3 (Q40) : tous les documents du vehicule sont a renvoyer
const VEHICLE_CHANGE_WARNING =
  "Tous les documents du véhicule (carte grise, assurance, visite technique, " +
  "photos et, s'il y a lieu, procuration et CIN du propriétaire) seront à " +
  "renvoyer pour le nouveau véhicule. Vous serez indisponible jusqu'à leur " +
  "validation. Continuer ?";

function categoryLabel(code: string | null | undefined): string {
  const cat = VEHICLE_CATEGORIES.find(c => c.value === code);
  return cat ? `${cat.icon} ${cat.label}` : (code ?? '');
}

// Session 2.28 : messages et confirmations du module commun utils/dialogs.ts
function askConfirmation(message: string): Promise<boolean> {
  return confirmAction('Confirmation', message, { confirmLabel: 'Continuer' });
}

export default function DocumentStatusScreen({ navigation }: Props) {
  const [driverId,  setDriverId]  = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // Lot 3 : relecture de « Mon vehicule » apres un changement de vehicule
  const [vehicleDocsKey, setVehicleDocsKey] = useState(0);

  // Véhicule (C.1.2)
  const [vehicle,        setVehicle]        = useState<VehicleInfo | null>(null);
  const [editingVehicle, setEditingVehicle] = useState(false);
  const [savingVehicle,  setSavingVehicle]  = useState(false);
  const [vCategory,      setVCategory]      = useState<VehicleCategoryCode | null>(null);
  const [vBrand,         setVBrand]         = useState('');
  const [vModel,         setVModel]         = useState('');
  const [vPlate,         setVPlate]         = useState('');
  const [vCapacity,      setVCapacity]      = useState('');
  const [vehicleError,   setVehicleError]   = useState<string | null>(null);

  useEffect(() => {
    loadDriver();
  }, []);

  async function loadDriver() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;

    const { data: driver } = await supabase
      .from('drivers')
      .select('id, vehicle_category, vehicle_brand, vehicle_model, license_plate, vehicle_capacity_kg')
      .eq('profile_id', (
        await supabase.from('profiles').select('id').eq('user_id', user.id).single()
      ).data?.id)
      .single();

    if (!driver) { setIsLoading(false); return; }

    setDriverId(driver.id as string);
    setVehicle({
      vehicle_category:    driver.vehicle_category as VehicleCategoryCode,
      vehicle_brand:       (driver.vehicle_brand as string) ?? null,
      vehicle_model:       (driver.vehicle_model as string) ?? null,
      license_plate:       driver.license_plate as string,
      vehicle_capacity_kg: (driver.vehicle_capacity_kg as number) ?? null,
    });
    setIsLoading(false);
  }

  function openVehicleForm() {
    if (!vehicle) return;
    setVCategory(vehicle.vehicle_category);
    setVBrand(vehicle.vehicle_brand ?? '');
    setVModel(vehicle.vehicle_model ?? '');
    setVPlate(vehicle.license_plate ?? '');
    setVCapacity(vehicle.vehicle_capacity_kg ? String(vehicle.vehicle_capacity_kg) : '');
    setVehicleError(null);
    setEditingVehicle(true);
  }

  function closeVehicleForm() {
    setEditingVehicle(false);
    setVehicleError(null);
  }

  async function handleVehicleSave() {
    if (!driverId || !vehicle) return;

    const plate = vPlate.trim().toUpperCase();
    if (!vCategory) {
      setVehicleError('Choisissez la catégorie du véhicule.');
      return;
    }
    if (!LICENSE_PLATE_REGEX.test(plate)) {
      setVehicleError('Plaque invalide (format attendu : 12345-A-1).');
      return;
    }
    const capacityText = vCapacity.trim();
    const capacity = capacityText ? parseInt(capacityText, 10) : null;
    if (capacityText && (!/^[0-9]+$/.test(capacityText) || !capacity || capacity <= 0 ||
        capacity > MAX_VEHICLE_CAPACITY_KG)) {
      setVehicleError('Capacité utile invalide (nombre entier de 1 à 2 000 kg).');
      return;
    }

    // Seuls les champs réellement modifiés sont envoyés
    const brand = vBrand.trim() || null;
    const model = vModel.trim() || null;
    const changes: Partial<VehicleChangeInput> = {};
    if (vCategory !== vehicle.vehicle_category)               changes.vehicle_category    = vCategory;
    if (brand !== (vehicle.vehicle_brand?.trim() || null))    changes.vehicle_brand       = brand;
    if (model !== (vehicle.vehicle_model?.trim() || null))    changes.vehicle_model       = model;
    if (plate !== vehicle.license_plate)                      changes.license_plate       = plate;
    if (capacity !== (vehicle.vehicle_capacity_kg || null))   changes.vehicle_capacity_kg = capacity;

    if (Object.keys(changes).length === 0) {
      setVehicleError('Aucune modification à enregistrer.');
      return;
    }
    setVehicleError(null);

    const confirmed = await askConfirmation(VEHICLE_CHANGE_WARNING);
    if (!confirmed) return;

    setSavingVehicle(true);
    const saved = await saveVehicleChange(driverId, changes);
    setSavingVehicle(false);

    if (saved.error) {
      setVehicleError(saved.error);
      return;
    }

    closeVehicleForm();
    showMessage(
      'Véhicule enregistré',
      "Envoyez maintenant les documents du nouveau véhicule ci-dessous : carte grise, " +
      "assurance, visite technique et photos.",
    );
    await loadDriver();
    setVehicleDocsKey(k => k + 1);
  }

  if (isLoading) {
    return (
      <View style={styles.loader}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.container}>
      {navigation.canGoBack() ? (
        <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()}>
          <Text style={styles.backBtnText}>← Retour</Text>
        </TouchableOpacity>
      ) : null}
      <Text style={styles.title}>Mes documents</Text>

      {/* Lot 2 (etape 2b) : mentions Q8 et Q11, puis partie « Moi » (registre) */}
      <Text style={styles.photoNote}>{PHOTO_QUALITY_NOTE}</Text>
      <Text style={styles.purposeNote}>{DOCUMENTS_PURPOSE_NOTE}</Text>
      <PersonalDocumentsSection onChanged={loadDriver} />

      <Text style={styles.sectionTitle}>🚚 Mon véhicule</Text>

      {vehicle ? (
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>🚐 Véhicule</Text>
          </View>
          <Text style={styles.detail}>Catégorie : {categoryLabel(vehicle.vehicle_category)}</Text>
          {vehicle.vehicle_brand || vehicle.vehicle_model ? (
            <Text style={styles.detail}>
              Véhicule : {[vehicle.vehicle_brand, vehicle.vehicle_model].filter(Boolean).join(' ')}
            </Text>
          ) : null}
          <Text style={styles.detail}>Plaque : {vehicle.license_plate}</Text>
          {vehicle.vehicle_capacity_kg ? (
            <Text style={styles.detail}>Capacité utile : {vehicle.vehicle_capacity_kg} kg</Text>
          ) : null}

          {!editingVehicle ? (
            <View style={styles.actionRow}>
              <TouchableOpacity style={styles.reuploadBtn} onPress={openVehicleForm}>
                <Text style={styles.reuploadBtnText}>🚐 Changer de véhicule</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.form}>
              <Text style={styles.categoryInfo}>ℹ️ {VEHICLE_CATEGORIES_INFO}</Text>
              <View style={styles.categoryRow}>
                {VEHICLE_CATEGORIES.map(cat => (
                  <TouchableOpacity
                    key={cat.value}
                    style={[styles.categoryCard, vCategory === cat.value && styles.categoryCardSelected]}
                    onPress={() => setVCategory(cat.value)}
                  >
                    <Text style={styles.categoryIcon}>{cat.icon}</Text>
                    <View style={styles.categoryBody}>
                      <Text style={[styles.categoryLabel, vCategory === cat.value && styles.categoryLabelSelected]}>
                        {cat.label}
                      </Text>
                      <Text style={styles.categoryDesc}>Ex. : {cat.examples}</Text>
                    </View>
                  </TouchableOpacity>
                ))}
              </View>
              <TextInput
                style={styles.input}
                placeholder="Marque (ex: Mercedes)"
                value={vBrand}
                onChangeText={setVBrand}
              />
              <TextInput
                style={styles.input}
                placeholder="Modèle (ex: Sprinter)"
                value={vModel}
                onChangeText={setVModel}
              />
              <TextInput
                style={styles.input}
                placeholder="Plaque (ex: 12345-A-1)"
                value={vPlate}
                onChangeText={t => setVPlate(t.toUpperCase())}
                autoCapitalize="characters"
              />
              <TextInput
                style={styles.input}
                placeholder="Capacité utile max (kg)"
                value={vCapacity}
                onChangeText={setVCapacity}
                keyboardType="numeric"
              />

              {vehicleError ? <Text style={styles.formError}>{vehicleError}</Text> : null}

              {savingVehicle ? (
                <ActivityIndicator color={COLORS.primary} />
              ) : (
                <View style={styles.actionRow}>
                  <TouchableOpacity style={styles.reuploadBtn} onPress={handleVehicleSave}>
                    <Text style={styles.reuploadBtnText}>💾 Enregistrer</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.cancelBtn} onPress={closeVehicleForm}>
                    <Text style={styles.cancelBtnText}>Annuler</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          )}
        </View>
      ) : null}

      {/* Lot 3 (etape 3b) : documents du vehicule, lus dans le registre */}
      <VehicleDocumentsSection key={vehicleDocsKey} onChanged={loadDriver} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  loader:       { flex: 1, justifyContent: 'center', alignItems: 'center' },
  container:    { padding: 20, paddingBottom: 40 },
  backBtn:      { alignSelf: 'flex-start', paddingVertical: 6, marginBottom: 8 },
  backBtnText:  { color: COLORS.primary, fontWeight: '600', fontSize: 15 },
  title:        { fontSize: 22, fontWeight: '700', marginBottom: 20, color: '#1A1A2E' },
  photoNote:    {
    backgroundColor: '#FFF8E1', borderWidth: 1, borderColor: '#F5C04A', borderRadius: 10,
    padding: 10, fontSize: 13, color: '#6B4E00', marginBottom: 8,
  },
  purposeNote:  {
    backgroundColor: '#E7F1FF', borderWidth: 1, borderColor: '#B6D4FE', borderRadius: 10,
    padding: 10, fontSize: 13, color: '#084298', marginBottom: 14,
  },
  sectionTitle: {
    fontSize: 17, fontWeight: '700', color: COLORS.primary, marginTop: 4, marginBottom: 10,
    paddingBottom: 4, borderBottomWidth: 2, borderBottomColor: COLORS.primary,
  },
  card:         {
    borderWidth: 1, borderColor: '#E0E0E0', borderRadius: 12,
    padding: 16, marginBottom: 14, backgroundColor: '#FAFAFA',
  },
  cardHeader:   { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 },
  cardTitle:    { fontSize: 15, fontWeight: '700', color: '#1A1A2E' },
  statusBadge:  { fontSize: 13, fontWeight: '600' },
  detail:       { fontSize: 13, color: '#555', marginBottom: 4 },
  expiredNote:  { fontSize: 13, color: '#DC3545', marginTop: 6, marginBottom: 6 },
  actionRow:    { flexDirection: 'row', gap: 8, marginTop: 10 },
  viewBtn:      {
    borderWidth: 1, borderColor: COLORS.primary, borderRadius: 8,
    paddingVertical: 8, paddingHorizontal: 14,
  },
  viewBtnText:    { color: COLORS.primary, fontWeight: '600', fontSize: 13 },
  reuploadBtn:    {
    borderWidth: 1, borderColor: '#DC3545', borderRadius: 8,
    paddingVertical: 8, paddingHorizontal: 14,
  },
  reuploadBtnText: { color: '#DC3545', fontWeight: '600', fontSize: 13 },
  form:           {
    marginTop: 12, paddingTop: 12,
    borderTopWidth: 1, borderTopColor: '#E0E0E0',
  },
  formError:      { color: '#DC3545', fontSize: 13, marginBottom: 6 },
  fieldLabel:     { fontSize: 13, color: '#666', marginBottom: 4 },
  formHint:       { color: '#555', fontSize: 13, fontStyle: 'italic', marginBottom: 8 },
  cancelBtn:      {
    borderWidth: 1, borderColor: '#999', borderRadius: 8,
    paddingVertical: 8, paddingHorizontal: 14,
  },
  cancelBtnText:  { color: '#555', fontWeight: '600', fontSize: 13 },
  // Migration 093 : liste de 3 lignes, comme l'écran « Votre véhicule » (maquette v3)
  categoryInfo:   {
    backgroundColor: '#E7F1FF', borderWidth: 1, borderColor: '#B6D4FE', borderRadius: 8,
    padding: 8, fontSize: 13, color: '#084298', marginBottom: 8,
  },
  categoryRow:    { flexDirection: 'column', gap: 8, marginBottom: 12 },
  categoryCard:   {
    flexDirection: 'row', borderWidth: 1.5, borderColor: '#DDD', borderRadius: 10,
    padding: 8, alignItems: 'center', backgroundColor: '#FFFFFF',
  },
  categoryCardSelected: { borderColor: COLORS.primary, backgroundColor: '#F0F4FF' },
  categoryIcon:   { fontSize: 24, width: 34, textAlign: 'center', marginRight: 8 },
  categoryBody:   { flex: 1 },
  categoryLabel:  { fontWeight: '700', fontSize: 15, color: '#1A1A2E' },
  categoryLabelSelected: { color: COLORS.primary },
  categoryDesc:   { fontSize: 12, color: '#666', marginTop: 2 },
  input:          {
    borderWidth: 1, borderColor: '#DDD', borderRadius: 10,
    padding: 12, marginBottom: 10, fontSize: 15, backgroundColor: '#FFFFFF',
  },
});
