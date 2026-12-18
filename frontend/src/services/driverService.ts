// /services/driverService.ts
// Fast Trans Maroc — P2

import { supabase } from '../lib/supabaseClient';

export type VehicleCategory = 'fourgonnette' | 'plateau' | 'grand_fourgon';

export interface VehicleData {
  vehicle_category:    VehicleCategory;
  vehicle_brand:       string;
  vehicle_model:       string;
  license_plate:       string;
  vehicle_capacity_kg: number;
}

/**
 * STEP 1 — Create driver row + wallet
 */
export async function createDriverProfile(
  profileId: string,
  vehicleData: VehicleData
): Promise<{ success?: boolean; driver?: Record<string, unknown>; error?: string }> {
  console.log('[FTM-DEBUG] Driver - Creating driver profile', {
    profileId,
    vehicleCategory: vehicleData.vehicle_category,
    licensePlate:    vehicleData.license_plate,
  });

  const { data, error } = await supabase
    .from('drivers')
    .insert({
      profile_id:          profileId,
      vehicle_category:    vehicleData.vehicle_category,
      vehicle_brand:       vehicleData.vehicle_brand,
      vehicle_model:       vehicleData.vehicle_model,
      license_plate:       vehicleData.license_plate.toUpperCase(),
      vehicle_capacity_kg: vehicleData.vehicle_capacity_kg,
      is_available:        false,
    })
    .select()
    .single();

  if (error) {
    console.log('[FTM-DEBUG] Driver - Create error', { error: error.message });
    if (error.code === '23505') {
      return { error: "Cette plaque d'immatriculation est déjà enregistrée." };
    }
    return { error: error.message };
  }

  console.log('[FTM-DEBUG] Driver - Profile created', {
    driverId: data.id,
    category: data.vehicle_category,
  });

  await createDriverWallet(data.id as string);

  return { success: true, driver: data as Record<string, unknown> };
}

async function createDriverWallet(driverId: string): Promise<void> {
  console.log('[FTM-DEBUG] Wallet - Creating wallet for driver', { driverId });

  const { error } = await supabase.from('wallet').insert({
    driver_id:         driverId,
    balance:           0,
    minimum_balance:   100.00,
    total_earned:      0,
    total_commissions: 0,
  });

  if (error) {
    console.log('[FTM-DEBUG] Wallet - Creation error', { error: error.message });
  } else {
    console.log('[FTM-DEBUG] Wallet - Created successfully', { driverId });
  }
}

// Lot 5 (migration 103) : anciennes fonctions des documents (enregistrement des
// numeros et dates, rappels, lecture de la fiche, remise en attente) retirees :
// plus appelees depuis les lots 2 et 3 ; tout passe par le registre (documentService).
