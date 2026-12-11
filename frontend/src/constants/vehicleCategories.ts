// /frontend/src/constants/vehicleCategories.ts
// Trois categories de VUL (migration 093, 11/12/2026) : fiche de conception
// « Trois categories de VUL » v1, maquette v3 et fiche de travail v1.
// Seul endroit de l'application ou sont ecrits les codes, les noms, l'ordre,
// les icones, les descriptions, les exemples de modeles et les charges utiles.

export type VehicleCategoryCode = 'fourgonnette' | 'plateau' | 'grand_fourgon';

export interface VehicleCategoryInfo {
  code: VehicleCategoryCode;
  /** Nom affiche partout. */
  label: string;
  icon: string;
  /** Description montree au client (etape 3 de « Nouvelle mission »). */
  description: string;
  /** Exemples de modeles montres au chauffeur (ecran du vehicule). */
  examples: string;
  /** Charge utile habituelle indiquee au client, en kg (informative, jamais bloquante). */
  maxLoadKg: number;
  /** Commission par defaut si les reglages ne sont pas lus (les reglages font foi). */
  defaultCommission: number;
}

export const VEHICLE_CATEGORIES: VehicleCategoryInfo[] = [
  {
    code: 'fourgonnette',
    label: 'Fourgonnette / Van',
    icon: '🚐',
    description: "Caisse fermée, jusqu'à environ 6 m³ : colis, cartons, matériel fragile.",
    examples: 'Dokker Van, Kangoo, Berlingo, Partner',
    maxLoadKg: 1200,
    defaultCommission: 25,
  },
  {
    code: 'plateau',
    label: 'Plateau / Pick-up',
    icon: '🚚',
    description: 'Plateau ouvert ou benne : matériaux, quincaillerie, électroménager. Type Honda.',
    examples: 'Hyundai H100, Kia K2500, Hilux, L200',
    maxLoadKg: 1400,
    defaultCommission: 30,
  },
  {
    code: 'grand_fourgon',
    label: 'Grand fourgon',
    icon: '🚛',
    description: 'Grand volume fermé, de 10 à 20 m³ : déménagement, mobilier, longues distances.',
    examples: 'Master, Sprinter, Ducato, Daily',
    maxLoadKg: 1400,
    defaultCommission: 35,
  },
];

/** Ligne d'information de l'ecran du vehicule du chauffeur. */
export const VEHICLE_CATEGORIES_INFO = 'Véhicules utilitaires de 3,5 t maximum (permis B)';

export function findVehicleCategory(code: string | null | undefined): VehicleCategoryInfo | undefined {
  return VEHICLE_CATEGORIES.find((c) => c.code === code);
}

/** Nom lisible d'un code ; le code lui-meme s'il est inconnu, « — » s'il est vide. */
export function vehicleCategoryLabel(code: string | null | undefined): string {
  if (!code) return '—';
  return findVehicleCategory(code)?.label ?? code;
}

/** « 1 200 kg » (espace insecable entre les milliers et avant « kg »). */
export function formatKg(kg: number): string {
  return `${String(Math.round(kg)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} kg`;
}

/** « 🚚 Plateau / Pick-up » ; le code lui-meme s'il est inconnu, « — » s'il est vide (ecrans de l'administrateur). */
export function vehicleCategoryWithIcon(code: string | null | undefined): string {
  const cat = findVehicleCategory(code);
  if (cat) return `${cat.icon} ${cat.label}`;
  return code ? code : '—';
}

/** Capacite utile maximale saisie par le chauffeur, en kg (migration 094 : meme plafond sur le serveur). */
export const MAX_VEHICLE_CAPACITY_KG = 2000;
