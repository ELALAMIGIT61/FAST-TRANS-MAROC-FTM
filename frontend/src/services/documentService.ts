// /services/documentService.ts
// Fast Trans Maroc — P2

import { supabase } from '../lib/supabaseClient';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { readLocalFileBytes } from './fileUploadService';
import { cleanServerMessage } from './settingsService';

// Lot 4 (Q53) : anciennes fonctions des colonnes de la fiche du chauffeur retirees
// (plus appelees depuis les lots 2 et 3 ; tout passe par le registre).

/**
 * Launch the native picker (camera/gallery/file) and return uri + mimeType.
 * Uses expo-image-picker for images and expo-document-picker for PDFs.
 */
export async function pickDocument(): Promise<{
  uri: string;
  mimeType: string;
  name: string;
} | null> {
  // Ask user via DocumentPicker (supports images + PDF)
  const result = await DocumentPicker.getDocumentAsync({
    type: ['image/jpeg', 'image/png', 'application/pdf'],
    copyToCacheDirectory: true,
  });

  if (result.canceled || !result.assets || result.assets.length === 0) {
    return null;
  }

  const asset = result.assets[0];
  return {
    uri:      asset.uri,
    mimeType: asset.mimeType ?? 'image/jpeg',
    name:     asset.name ?? 'document',
  };
}

/**
 * Launch camera picker via expo-image-picker.
 */
export async function pickImageFromCamera(): Promise<{
  uri: string;
  mimeType: string;
  name: string;
} | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) return null;

  const result = await ImagePicker.launchCameraAsync({
    mediaTypes: ImagePicker.MediaTypeOptions.Images,
    quality: 0.6,   // lot 4 (F8, Q51 a) : photos moins lourdes (limite de 5 Mo)
    allowsEditing: false,
  });

  if (result.canceled || !result.assets || result.assets.length === 0) return null;

  const asset = result.assets[0];
  return {
    uri:      asset.uri,
    mimeType: 'image/jpeg',
    name:     'photo.jpg',
  };
}

/**
 * Volet 4b-5 / C.1.2 — Changement de vehicule : enregistre les informations
 * du vehicule saisies par le chauffeur (comme a l'inscription, etape 1).
 * N'ecrit que les champs modifies. La plaque est ecrite dans license_plate ET
 * vehicle_registration_number (doublon historique : un seul numero, la plaque).
 * Cote base (migration 044) : la carte grise repasse en attente et le
 * chauffeur devient indisponible jusqu'a la validation de l'administrateur.
 * Verifie qu'une ligne a bien ete modifiee (RLS : 0 ligne, aucune erreur).
 */
export type VehicleCategoryCode = 'fourgonnette' | 'plateau' | 'grand_fourgon';

export interface VehicleChangeInput {
  vehicle_category:    VehicleCategoryCode;
  vehicle_brand:       string | null;
  vehicle_model:       string | null;
  license_plate:       string;
  vehicle_capacity_kg: number | null;
}

export async function saveVehicleChange(
  driverId: string,
  changes: Partial<VehicleChangeInput>
): Promise<{ success?: boolean; error?: string }> {
  const update: Record<string, string | number | null> = { ...changes };
  if (changes.license_plate) {
    update.vehicle_registration_number = changes.license_plate;
  }
  if (Object.keys(update).length === 0) {
    return { error: 'Aucune modification à enregistrer.' };
  }

  console.log('[FTM-DEBUG] Vehicle - Saving vehicle change', { driverId, fields: Object.keys(update) });

  const { data, error } = await supabase
    .from('drivers')
    .update(update)
    .eq('id', driverId)
    .select('id');

  if (error) {
    console.log('[FTM-DEBUG] Vehicle - Save vehicle change error', { code: error.code, error: error.message });
    if (error.code === '23505') {
      return { error: 'Cette plaque est déjà enregistrée pour un autre chauffeur. Vérifiez la saisie ou contactez l\'administrateur.' };
    }
    return { error: cleanServerMessage(error.message) };
  }
  if (!data || data.length !== 1) {
    console.log('[FTM-DEBUG] Vehicle - Save vehicle change: no row updated', { driverId });
    return { error: "Les informations du véhicule n'ont pas pu être enregistrées (aucune ligne modifiée)." };
  }

  console.log('[FTM-DEBUG] Vehicle - Vehicle change saved', { driverId });
  return { success: true };
}

// =============================================================================
// Lot 2, etape 2b (migrations 097 et 098) : documents ranges dans le registre
// (CIN, permis recto et verso, selfies). Les fonctions du serveur font tous les
// controles ; l'application n'ecrit jamais directement dans le registre.
// =============================================================================

export type RegistryDocumentType =
  | 'cin' | 'driver_license' | 'selfies'
  | 'vehicle_registration' | 'insurance' | 'technical_inspection'
  | 'vehicle_photos' | 'owner_authorization' | 'owner_cin';

export type RegistryStatus = 'pending' | 'verified' | 'rejected' | 'expired';

export interface RegistryFile {
  side: string;
  file: string;   // emplacement dans l'espace prive, ou ancien lien complet (https)
}

export interface RegistryDocument {
  document_type:      RegistryDocumentType;
  document_number:    string | null;
  expiry_date:        string | null;
  first_service_date: string | null;
  status:             RegistryStatus;
  rejection_reason:   string | null;
  updated_at:         string;
  in_registry:        boolean;
  required:           boolean;
  optional_sides?:    string[];   // 099 : faces facultatives (page 2 de l'assurance)
  missing_sides:      string[];
  files:              RegistryFile[];
}

export interface DriverDocumentsData {
  driver_id:           string;
  full_name:           string | null;
  first_name?:         string | null;   // 099 : prenom (champ separe)
  phone_number:        string | null;
  insurance_third_party?: boolean;      // 099 : Q6
  not_owner?:          boolean;          // 099 : Q7
  dossier_validated_at?: string | null;
  registration_submitted_at?: string | null;   // 100
  all_sent?:           boolean;          // 100 : toutes les pieces obligatoires jointes
  birth_date:          string | null;
  activity_cities:     string[];
  vehicle_category:    string | null;
  vehicle_brand:       string | null;
  vehicle_model:       string | null;
  license_plate:       string | null;
  vehicle_capacity_kg: number | null;
  is_verified:         boolean;
  is_available:        boolean;
  created_at:          string;
  required_types:      RegistryDocumentType[];
  missing_types:       RegistryDocumentType[];
  documents:           RegistryDocument[];
}

export const REGISTRY_LABELS: Record<RegistryDocumentType, { fr: string; icon: string }> = {
  cin:                  { fr: "Carte d'identité (CIN)",  icon: '🪪' },
  driver_license:       { fr: 'Permis de conduire',      icon: '🪪' },
  selfies:              { fr: 'Selfies',                 icon: '🤳' },
  vehicle_registration: { fr: 'Carte grise',             icon: '📄' },
  insurance:            { fr: 'Assurance',               icon: '🛡️' },
  technical_inspection: { fr: 'Visite technique',        icon: '🔧' },
  vehicle_photos:       { fr: 'Photos du véhicule',      icon: '🚚' },
  owner_authorization:  { fr: 'Procuration ou contrat',  icon: '📝' },
  owner_cin:            { fr: 'CIN du propriétaire',     icon: '🪪' },
};

export const SIDE_LABELS: Record<string, string> = {
  recto:    'Recto',
  verso:    'Verso',
  visage:   'Visage',
  avec_cin: 'Avec CIN',
  avant:    'Avant',
  cote:     'Côté',
  unique:   'Document',
  page2:    'Page 2',
};

// Lot 3 (etape 3b) : nom d'une face selon le document
export function sideLabel(documentType: RegistryDocumentType, side: string): string {
  if (side === 'unique' && documentType === 'insurance') return 'Page 1';
  if (side === 'unique' && (documentType === 'driver_license' || documentType === 'vehicle_registration')) return 'Ancienne photo';
  if (side === 'page2') return "Page 2 (s'il y a lieu)";
  return SIDE_LABELS[side] ?? side;
}

// Faces de chaque document du registre (meme liste que le serveur)
export const DOCUMENT_SIDES: Partial<Record<RegistryDocumentType, string[]>> = {
  cin:            ['recto', 'verso'],
  driver_license: ['recto', 'verso'],
  selfies:        ['visage', 'avec_cin'],
  // Lot 3 (etape 3b, migration 100)
  vehicle_registration: ['recto', 'verso'],
  insurance:            ['unique', 'page2'],   // page 2 facultative
  technical_inspection: ['unique'],
  vehicle_photos:       ['avant', 'cote'],
  owner_authorization:  ['unique'],
  owner_cin:            ['recto', 'verso'],
};

// Faces facultatives (meme liste que le serveur)
export const OPTIONAL_SIDES: Partial<Record<RegistryDocumentType, string[]>> = {
  insurance: ['page2'],
};

// Ordre d'affichage des faces (finition du 15/12 : plus l'ordre alphabetique)
export function orderedFiles(doc: RegistryDocument): RegistryFile[] {
  const order = DOCUMENT_SIDES[doc.document_type] ?? [];
  const rank = (side: string) => { const i = order.indexOf(side); return i === -1 ? order.length : i; };
  return [...doc.files].sort((a, b) => rank(a.side) - rank(b.side));
}

// Documents du vehicule (partie « Mon vehicule »)
export const VEHICLE_DOCUMENT_TYPES: RegistryDocumentType[] =
  ['vehicle_registration', 'insurance', 'technical_inspection', 'vehicle_photos'];
export const OWNER_DOCUMENT_TYPES: RegistryDocumentType[] = ['owner_authorization', 'owner_cin'];

// Q37 (16/12/2026) : visite technique exigee 1 an apres la 1re mise en circulation
export const TECHNICAL_INSPECTION_NOTE =
  "NB : véhicule de moins d'1 an — indiquez la date à laquelle la visite technique " +
  "deviendra obligatoire (date de 1re mise en circulation + 1 an) et joignez une " +
  "copie de la carte grise à la place de la visite technique.";
export const OWNER_AUTHORIZATION_NOTE =
  'Procuration légalisée ou contrat de location, légalisé depuis moins de 3 mois. ' +
  "Date de fin : seulement si le document en mentionne une.";
export const VEHICLE_PHOTOS_NOTE =
  "Avant : la plaque doit être lisible. Côté : le véhicule en entier. " +
  "La photo de côté (sans plaque) pourra être montrée aux clients.";

// Lot 4 (F5, Q50) : prenom avec une majuscule au debut de chaque partie
// (« SIX » -> « Six », « fatima-zahra » -> « Fatima-Zahra », « m'barek » -> « M'barek »).
export function formatFirstName(name: string | null | undefined): string {
  const v = (name ?? '').trim();
  if (!v) return '';
  return v.toLowerCase().replace(/(^|[\s\-])(\S)/g, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
}

// Prenom a enregistrer : mis en forme, sauf s'il ne differe du prenom deja
// enregistre que par les majuscules (on garde alors l'ancien : pas de CIN remise
// en attente pour une simple mise en forme).
export function firstNameToSave(typed: string, stored: string | null | undefined): string {
  const t = typed.trim().replace(/\s+/g, ' ');
  if (stored && t.toLowerCase() === stored.toLowerCase()) return stored;
  return formatFirstName(t);
}

// Prenom montre (champ « Prénom », a defaut premier mot du nom complet), mis en forme
export function displayFirstName(firstName: string | null | undefined, fullName?: string | null): string {
  const v = (firstName ?? '').trim() || (fullName ?? '').trim().split(/\s+/)[0] || '';
  return formatFirstName(v);
}

// Lot 4 (F4) : chauffeur deja valide une fois (dossier_validated_at) dont les
// photos du vehicule manquent : elles ne bloquent pas, elles sont « conseillees ».
export const VEHICLE_PHOTOS_ADVISED_NOTE = 'Elles permettent au client de choisir votre offre.';
export const VEHICLE_PHOTOS_ADVISED_BADGE = { label: 'Conseillées', color: '#E67E22', icon: '📸' };
export function vehiclePhotosAdvised(data: DriverDocumentsData | null | undefined, doc: RegistryDocument | undefined): boolean {
  if (!data?.dossier_validated_at) return false;
  return !doc || (doc.status !== 'rejected' && doc.missing_sides.length > 0);
}

export function addYearIso(isoDate: string): string {
  const [y, m, d] = isoDate.slice(0, 10).split('-');
  return `${d}/${m}/${Number(y) + 1}`;
}

export const PHOTO_QUALITY_NOTE =
  '📷 Prenez des photos nettes des pièces originales (pas de photocopie), en entier et bien lisibles.';
// Lot 4 (Q48) : sous le selfie « Visage »
export const SELFIE_SHOWN_NOTE = 'Cette photo est montrée aux clients avec votre prénom.';
export const DOCUMENTS_PURPOSE_NOTE =
  '🔒 Vos documents servent uniquement à vérifier votre identité et votre véhicule.';

async function callRpc<T>(name: string, args?: Record<string, unknown>): Promise<{ data?: T; error?: string }> {
  const { data, error } = await supabase.rpc(name, args ?? {});
  if (error) {
    console.log('[FTM-DEBUG] Document - RPC error', { name, error: error.message });
    return { error: cleanServerMessage(error.message) };
  }
  return { data: data as T };
}

/**
 * Etape 2c : commence l'inscription (fiche du chauffeur creee si besoin, sans
 * vehicule ; Q25). Renvoie l'identifiant de la fiche.
 */
export function startDriverRegistration() {
  return callRpc<string>('driver_start_registration');
}

/** Documents du chauffeur connecte (registre). */
export function getMyDocuments() {
  return callRpc<DriverDocumentsData>('my_driver_documents');
}

/** Nom (comme sur la CIN) et villes d'activite. Un nom corrige remet la CIN en attente. */
export function saveNameAndCities(fullName: string, cities: string[], firstName?: string | null) {
  const args: Record<string, unknown> = { p_full_name: fullName, p_cities: cities };
  if (firstName) args.p_first_name = firstName;   // 099 : prenom (champ separe)
  return callRpc<{ full_name: string; first_name: string | null; activity_cities: string[]; cin_pending: boolean }>(
    'driver_set_name_and_cities', args);
}

/** Lot 3 (099) : cases du vehicule (Q6 conduite par un tiers ; Q7 pas le proprietaire). */
export function saveVehicleOptions(insuranceThirdParty: boolean, notOwner: boolean) {
  return callRpc<{ insurance_third_party: boolean; not_owner: boolean }>(
    'driver_set_vehicle_options', { p_insurance_third_party: insuranceThirdParty, p_not_owner: notOwner });
}

/**
 * Lot 3 (099, 100) : numero et dates des papiers du vehicule (carte grise :
 * numero = plaque, expiration, 1re mise en circulation ; assurance : police,
 * expiration ; visite technique : expiration ; procuration : date de fin
 * facultative). Toute modification remet le document en attente.
 */
export function saveVehicleDocumentInfo(
  documentType: 'vehicle_registration' | 'insurance' | 'technical_inspection' | 'owner_authorization',
  documentNumber: string | null,
  expiryDate: string | null,
  firstServiceDate: string | null = null,
) {
  return callRpc<{ document_type: string; changed: boolean }>('driver_set_vehicle_document_info', {
    p_document_type: documentType, p_number: documentNumber,
    p_expiry: expiryDate, p_first_service: firstServiceDate,
  });
}

/** Lot 3 (100) : envoi de l'inscription (refuse s'il manque une piece obligatoire). */
export function submitRegistration() {
  return callRpc<{ submitted: boolean }>('driver_submit_registration');
}

/** Numero et dates de la CIN (avec la date de naissance) ou du permis. */
export function saveDocumentInfo(
  documentType: 'cin' | 'driver_license',
  documentNumber: string,
  expiry: string,
  birthDate?: string | null,
) {
  return callRpc<{ changed: boolean }>('driver_set_document_info', {
    p_document_type: documentType,
    p_number:        documentNumber,
    p_expiry:        expiry,
    p_birth_date:    birthDate ?? null,
  });
}

/**
 * Envoie une face d'un document : fichier dans l'espace prive (dossier du
 * chauffeur), puis enregistrement de son emplacement dans le registre. Le
 * document repasse en attente de verification.
 */
export async function uploadDocumentFace(
  driverId: string,
  documentType: RegistryDocumentType,
  side: string,
  fileUri: string,
  mimeType: string,
): Promise<{ success?: boolean; error?: string }> {
  console.log('[FTM-DEBUG] Document - Face upload start', { driverId, documentType, side, mimeType });
  const read = await readLocalFileBytes(fileUri);
  if (read.error || !read.bytes) {
    return { error: read.error ?? 'Le fichier choisi ne peut pas être lu.' };
  }
  const extension = mimeType === 'application/pdf' ? 'pdf' : 'jpg';
  const filePath  = `${driverId}/${documentType}_${side}.${extension}`;
  const label     = `${REGISTRY_LABELS[documentType]?.fr ?? documentType} (${SIDE_LABELS[side] ?? side})`;

  const { error: uploadError } = await supabase.storage
    .from('driver-documents')
    .upload(filePath, read.bytes.buffer as ArrayBuffer, { contentType: mimeType, upsert: true });
  if (uploadError) {
    console.log('[FTM-DEBUG] Document - Face upload error', { documentType, side, error: uploadError.message });
    return { error: `L'envoi de « ${label} » a échoué. Vérifiez votre connexion et réessayez.` };
  }

  const saved = await callRpc('driver_add_document_file', {
    p_document_type: documentType,
    p_side:          side,
    p_path:          filePath,
  });
  if (saved.error) {
    return { error: `« ${label} » a été envoyé mais n'a pas pu être enregistré. Réessayez. (${saved.error})` };
  }
  console.log('[FTM-DEBUG] Document - Face saved', { documentType, side, path: filePath });
  return { success: true };
}

/**
 * Ouvre une piece : lien court cree a l'ouverture (Q28) pour un emplacement
 * de l'espace prive ; ancien lien complet ouvert tel quel.
 */
export async function getDocumentFileLink(file: string): Promise<{ url?: string; error?: string }> {
  if (/^https?:\/\//.test(file)) return { url: file };
  const { data, error } = await supabase.storage.from('driver-documents').createSignedUrl(file, 600);
  if (error || !data?.signedUrl) {
    console.log('[FTM-DEBUG] Document - Signed link error', { error: error?.message });
    return { error: "Le document n'a pas pu être ouvert. Réessayez." };
  }
  return { url: data.signedUrl };
}

/** Selfie : appareil photo seulement, camera avant (Q3). */
export async function pickSelfieFromCamera(): Promise<{ uri: string; mimeType: string; name: string } | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) return null;
  const result = await ImagePicker.launchCameraAsync({
    mediaTypes:    ImagePicker.MediaTypeOptions.Images,
    quality:       0.6,   // lot 4 (F8, Q51 a)
    allowsEditing: false,
    cameraType:    ImagePicker.CameraType.front,
  });
  if (result.canceled || !result.assets || result.assets.length === 0) return null;
  return { uri: result.assets[0].uri, mimeType: 'image/jpeg', name: 'selfie.jpg' };
}

/** Age en annees a partir d'une date 'YYYY-MM-DD'. */
export function ageFromBirthDate(birthDate: string | null | undefined): number | null {
  if (!birthDate) return null;
  const [y, m, d] = birthDate.slice(0, 10).split('-').map(Number);
  const now = new Date();
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age -= 1;
  return age;
}
