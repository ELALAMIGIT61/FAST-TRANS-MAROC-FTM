import { supabase } from '../lib/supabaseClient';
import { notifyMissionAccepted } from './notificationTemplates';

export type VehicleCategory = 'fourgonnette' | 'plateau' | 'grand_fourgon';
export type MissionType = 'transport' | 'ecommerce_parcel';
export type MissionStatus =
  | 'pending'
  | 'accepted'
  | 'in_progress'
  | 'completed'
  | 'cancelled_client'
  | 'cancelled_driver'
  | 'expired';

export interface CreateMissionData {
  mission_type?: MissionType;
  vehicle_category: VehicleCategory;
  pickup_lat: number;
  pickup_lng: number;
  pickup_address: string;
  pickup_city: string;
  dropoff_lat: number;
  dropoff_lng: number;
  dropoff_address: string;
  dropoff_city: string;
  // A1 (migration 072) : quartier deduit de la position, sans saisie du client
  pickup_district?: string | null;
  dropoff_district?: string | null;
  // Lot 5 (C1, migration 078) : reperes facultatifs, ranges par le serveur avec l'adresse exacte
  pickup_landmark?: string;
  dropoff_landmark?: string;
  description?: string;
  needs_loading_help?: boolean;
  negotiated_price?: number;
  client_notes?: string;
  scheduled_pickup_time: string;
  // A1 F6 (migration 068) ; facultatif pour toutes les categories depuis la migration 093
  cargo_weight_kg?: number;
  cargo_volume_m3?: number;
  // Etape « Cartes et adresses » (migration 086) : point confirme par le client sur la carte.
  // Renseigne seulement a la creation ; ensuite, l'application ne peut plus le modifier.
  pickup_pin_confirmed?: boolean;
  dropoff_pin_confirmed?: boolean;
}

export interface Mission {
  id: string;
  mission_number: string;
  client_id: string | null;
  driver_id: string | null;
  mission_type: MissionType;
  vehicle_category: VehicleCategory;
  pickup_address: string;
  pickup_city: string;
  dropoff_address: string;
  dropoff_city: string;
  estimated_distance_km: number | null;
  description: string | null;
  // A1 (migration 077) : la mission a une description (rangee dans la partie verrouillee)
  has_description?: boolean;
  needs_loading_help: boolean;
  negotiated_price: number | null;
  commission_amount: number | null;
  commission_charged_at: string | null;
  // Etape « Cartes et adresses » (migration 086) : point confirme par le client sur la carte
  pickup_pin_confirmed?: boolean;
  dropoff_pin_confirmed?: boolean;
  payment_method: string;
  status: MissionStatus;
  scheduled_pickup_time: string | null;
  actual_pickup_time: string | null;
  actual_dropoff_time: string | null;
  client_notes: string | null;
  driver_notes: string | null;
  client_rating: number | null;
  driver_rating: number | null;
  client_review: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  // A1 F4 (migration 065) : remplis par le serveur au moment de l'annulation
  cancelled_at?: string | null;
  refund_forfeited?: boolean;
  // A1 F6 (migration 068)
  cargo_weight_kg?: number | null;
  cargo_volume_m3?: number | null;
}

export interface NearbyDriver {
  id: string;
  full_name: string;
  phone_number: string;
  vehicle_category: VehicleCategory;
  vehicle_brand: string;
  vehicle_model: string;
  license_plate: string;
  rating_average: number;
  total_missions: number;
  distance_km: number;
  last_location_update: string;
}

export async function createMission(
  clientProfileId: string,
  missionData: CreateMissionData
): Promise<{ success?: boolean; mission?: Mission; error?: string }> {
  console.log('[FTM-DEBUG] Mission - Creating mission', {
    clientId: clientProfileId,
    vehicleCategory: missionData.vehicle_category,
    pickupCity: missionData.pickup_city,
    dropoffCity: missionData.dropoff_city,
    needsLoading: missionData.needs_loading_help,
    missionType: missionData.mission_type,
  });

  const { data, error } = await supabase
    .from('missions')
    .insert({
      client_id: clientProfileId,
      mission_type: missionData.mission_type ?? 'transport',
      vehicle_category: missionData.vehicle_category,
      pickup_location: `POINT(${missionData.pickup_lng} ${missionData.pickup_lat})`,
      pickup_address: missionData.pickup_address,
      pickup_city: missionData.pickup_city,
      dropoff_location: `POINT(${missionData.dropoff_lng} ${missionData.dropoff_lat})`,
      dropoff_address: missionData.dropoff_address,
      dropoff_city: missionData.dropoff_city,
      pickup_district: missionData.pickup_district ?? null,
      dropoff_district: missionData.dropoff_district ?? null,
      pickup_landmark: missionData.pickup_landmark?.trim() || null,
      dropoff_landmark: missionData.dropoff_landmark?.trim() || null,
      description: missionData.description ?? null,
      needs_loading_help: missionData.needs_loading_help ?? false,
      negotiated_price: missionData.negotiated_price ?? null,
      client_notes: missionData.client_notes ?? null,
      scheduled_pickup_time: missionData.scheduled_pickup_time,
      cargo_weight_kg: missionData.cargo_weight_kg ?? null,
      cargo_volume_m3: missionData.cargo_volume_m3 ?? null,
      pickup_pin_confirmed: missionData.pickup_pin_confirmed ?? false,
      dropoff_pin_confirmed: missionData.dropoff_pin_confirmed ?? false,
      payment_method: 'cash',
      status: 'pending',
    })
    .select()
    .single();

  if (error) {
    console.log('[FTM-DEBUG] Mission - Creation error', { error: error.message });
    return { error: error.message };
  }

  console.log('[FTM-DEBUG] Mission - Created successfully', {
    missionId: data.id,
    missionNumber: data.mission_number,
    commission: data.commission_amount,
    distanceKm: data.estimated_distance_km,
    status: data.status,
  });

  return { success: true, mission: data as Mission };
}

export async function findNearbyDrivers(
  clientLat: number,
  clientLng: number,
  vehicleCategory: VehicleCategory,
  radiusKm = 60
): Promise<{ success?: boolean; drivers?: NearbyDriver[]; error?: string }> {
  console.log('[FTM-DEBUG] GPS - Searching nearby drivers', {
    clientLat,
    clientLng,
    vehicleCategory,
    radiusKm,
  });

  const radiusMeters = radiusKm * 1000;
  const clientPoint = `POINT(${clientLng} ${clientLat})`;

  const { data, error } = await supabase.rpc('find_nearby_drivers', {
    client_point: clientPoint,
    radius_meters: radiusMeters,
    p_vehicle_category: vehicleCategory,
  });

  if (error) {
    console.log('[FTM-DEBUG] GPS - Find nearby drivers error', { error: error.message });
    return { error: error.message };
  }

  console.log('[FTM-DEBUG] GPS - Nearby drivers found', {
    count: data?.length ?? 0,
    vehicleCategory,
    radiusKm,
    drivers: (data as NearbyDriver[])?.map((d) => ({
      driverId: d.id,
      name: d.full_name,
      distanceKm: d.distance_km,
      rating: d.rating_average,
    })),
  });

  return { success: true, drivers: (data as NearbyDriver[]) ?? [] };
}

export async function acceptMission(
  missionId: string,
  driverId: string
): Promise<{ success?: boolean; mission?: Mission; error?: string }> {
  console.log('[FTM-DEBUG] Mission - Driver accepting mission', { missionId, driverId });

  const { data, error } = await supabase
    .from('missions')
    .update({
      driver_id: driverId,
      status: 'accepted',
    })
    .eq('id', missionId)
    .eq('status', 'pending')
    .select()
    .single();

  if (error) {
    console.log('[FTM-DEBUG] Mission - Accept error', { error: error.message });
    return { error: error.message };
  }

  if (!data) {
    console.log('[FTM-DEBUG] Mission - Accept failed: mission already taken', { missionId });
    return { error: 'Cette mission a déjà été acceptée par un autre chauffeur.' };
  }

  console.log('[FTM-DEBUG] Mission - Accepted successfully', {
    missionId: data.id,
    missionNumber: data.mission_number,
    driverId: data.driver_id,
    status: data.status,
  });

  if (data.client_id) {
    try {
      const { data: driverProfile } = await supabase
        .from('drivers')
        .select('profiles ( full_name )')
        .eq('id', driverId)
        .single();
      const driverName = (driverProfile?.profiles as { full_name?: string } | null)?.full_name ?? 'Votre chauffeur';
      await notifyMissionAccepted(data.client_id, { id: data.id, mission_number: data.mission_number }, driverName);
    } catch (notifyError) {
      console.log('[FTM-DEBUG] Mission - Notify accepted failed (non-blocking)', { notifyError });
    }
  }

  return { success: true, mission: data as Mission };
}

export async function startMission(
  missionId: string,
  driverId: string
): Promise<{ success?: boolean; mission?: Mission; error?: string }> {
  console.log('[FTM-DEBUG] Mission - Starting mission', { missionId, driverId });

  const { data, error } = await supabase
    .from('missions')
    .update({
      status: 'in_progress',
      actual_pickup_time: new Date().toISOString(),
    })
    .eq('id', missionId)
    .eq('driver_id', driverId)
    .eq('status', 'accepted')
    .select()
    .single();

  if (error) {
    console.log('[FTM-DEBUG] Mission - Start error', { error: error.message });
    return { error: error.message };
  }

  console.log('[FTM-DEBUG] Mission - Started', {
    missionId,
    pickupTime: data.actual_pickup_time,
  });

  // A1 F8 (migration 069) : la notification de l'autre partie est envoyee par le
  // serveur au changement de statut (l'envoi depuis l'application etait refuse).

  return { success: true, mission: data as Mission };
}

export async function completeMission(
  missionId: string,
  driverId: string,
  driverNotes?: string
): Promise<{ success?: boolean; mission?: Mission; error?: string }> {
  console.log('[FTM-DEBUG] Mission - Completing mission', { missionId, driverId });

  const { data, error } = await supabase
    .from('missions')
    .update({
      status: 'completed',
      actual_dropoff_time: new Date().toISOString(),
      completed_at: new Date().toISOString(),
      driver_notes: driverNotes ?? null,
    })
    .eq('id', missionId)
    .eq('driver_id', driverId)
    .eq('status', 'in_progress')
    .select()
    .single();

  if (error) {
    console.log('[FTM-DEBUG] Mission - Complete error', { error: error.message });
    return { error: error.message };
  }

  console.log('[FTM-DEBUG] Mission - Completed successfully', {
    missionId: data.id,
    missionNumber: data.mission_number,
    commission: data.commission_amount,
    dropoffTime: data.actual_dropoff_time,
  });

  // A1 F8 (migration 069) : la notification de l'autre partie est envoyee par le
  // serveur au changement de statut (l'envoi depuis l'application etait refuse).

  return { success: true, mission: data as Mission };
}

export async function cancelMission(
  missionId: string,
  userId: string,
  cancelledBy: 'client' | 'driver'
): Promise<{ success?: boolean; mission?: Mission; error?: string }> {
  const newStatus: MissionStatus =
    cancelledBy === 'client' ? 'cancelled_client' : 'cancelled_driver';
  console.log('[FTM-DEBUG] Mission - Cancelling mission', {
    missionId,
    cancelledBy,
    newStatus,
  });
  const { data, error } = await supabase
    .from('missions')
    .update({ status: newStatus })
    .eq('id', missionId)
    .in('status', ['pending', 'accepted'])
    .select()
    .single();
  if (error) {
    console.log('[FTM-DEBUG] Mission - Cancel error', { error: error.message });
    return { error: error.message };
  }
  console.log('[FTM-DEBUG] Mission - Cancelled', {
    missionId,
    status: data.status,
  });

  // A1 F8 (migration 069) : la notification de l'autre partie est envoyee par le
  // serveur au changement de statut (l'envoi depuis l'application etait refuse).

  return { success: true, mission: data as Mission };
}

// A1 (migration 076) : annulation d'une mission conclue par le client, avec la
// raison (visible de l'admin seulement) et quelques mots facultatifs.
export type ClientCancelReason = 'report' | 'malentendu_chauffeur' | 'autre';

export const CLIENT_CANCEL_REASONS: { value: ClientCancelReason; label: string }[] = [
  { value: 'report', label: 'Report de la mission' },
  { value: 'malentendu_chauffeur', label: 'Malentendu avec le chauffeur' },
  { value: 'autre', label: 'Autre raison' },
];

export async function cancelMissionByClient(
  missionId: string,
  reason: ClientCancelReason,
  reasonText: string
): Promise<{ success?: boolean; mission?: Mission; error?: string }> {
  console.log('[FTM-DEBUG] Mission - Client cancelling concluded mission', { missionId, reason });
  const { data, error } = await supabase.rpc('cancel_mission_by_client', {
    p_mission_id: missionId,
    p_reason: reason,
    p_reason_text: reasonText.trim() || null,
  });
  if (error) {
    console.log('[FTM-DEBUG] Mission - Client cancel error', { error: error.message });
    return { error: error.message };
  }
  return { success: true, mission: data as Mission };
}

// A1 (migration 076) : historique du client montre aux chauffeurs (des nombres
// seulement, jamais les raisons).
export interface ClientRecord {
  completed_missions: number;
  cancelled_missions: number;
  late_cancelled_missions: number;
  window_months: number;
  is_new: boolean;
}

export async function getMissionClientRecord(missionId: string): Promise<ClientRecord | null> {
  const { data, error } = await supabase.rpc('get_mission_client_record', { p_mission_id: missionId });
  if (error) {
    console.log('[FTM-DEBUG] Mission - Client record error', { error: error.message });
    return null;
  }
  const row = Array.isArray(data) ? data[0] : data;
  return row ? (row as ClientRecord) : null;
}

export function formatClientRecord(r: ClientRecord): string {
  if (r.is_new) return '👤 Nouveau client';
  const done = Number(r.completed_missions);
  const cancelled = Number(r.cancelled_missions);
  const late = Number(r.late_cancelled_missions);
  const doneText = `${done} mission${done > 1 ? 's' : ''} réalisée${done > 1 ? 's' : ''}`;
  let cancelText = 'aucune annulation';
  if (cancelled > 0) {
    cancelText = `${cancelled} annulation${cancelled > 1 ? 's' : ''}`;
    cancelText += late > 0 ? `, dont ${late} tardive${late > 1 ? 's' : ''}` : ', aucune tardive';
  }
  const m = Number(r.window_months);
  return `👤 Client : ${doneText} · ${cancelText} (${m} dernier${m > 1 ? 's' : ''} mois)`;
}
// A1 F5 (migration 067) : notation sur 3 criteres (1 a 5), tous obligatoires.
// La note globale interne (client_rating) est calculee par le serveur ; un
// commentaire eventuel n'est visible des autres clients qu'apres moderation.
export interface CriteriaRating {
  punctuality: number;
  care: number;
  service: number;
}

export async function submitClientRating(
  missionId: string,
  ratings: CriteriaRating,
  review?: string
): Promise<{ success?: boolean; mission?: Mission; error?: string }> {
  console.log('[FTM-DEBUG] Mission - Submitting client rating', {
    missionId,
    ratings,
    hasReview: !!review,
  });

  const { data, error } = await supabase
    .from('missions')
    .update({
      rating_punctuality: ratings.punctuality,
      rating_care: ratings.care,
      rating_service: ratings.service,
      client_review: review ?? null,
    })
    .eq('id', missionId)
    .eq('status', 'completed')
    .select()
    .single();

  if (error) {
    console.log('[FTM-DEBUG] Mission - Rating error', { error: error.message });
    return { error: error.message };
  }

  console.log('[FTM-DEBUG] Mission - Rating submitted', {
    missionId,
    ratings,
  });

  return { success: true, mission: data as Mission };
}

export async function expireMission(
  missionId: string
): Promise<{ success?: boolean; mission?: Mission; error?: string }> {
  console.log('[FTM-DEBUG] Mission - Expiring mission', { missionId });

  const { data, error } = await supabase
    .from('missions')
    .update({ status: 'expired' })
    .eq('id', missionId)
    .eq('status', 'pending')
    .select()
    .single();

  if (error) {
    console.log('[FTM-DEBUG] Mission - Expire error', { error: error.message });
    return { error: error.message };
  }

  if (!data) {
    console.log('[FTM-DEBUG] Mission - Expire skipped: mission no longer pending', { missionId });
    return { error: 'Cette mission a déjà changé de statut.' };
  }

  console.log('[FTM-DEBUG] Mission - Expired successfully', {
    missionId: data.id,
    missionNumber: data.mission_number,
  });

  return { success: true, mission: data as Mission };
}

export type OfferStatus = 'pending' | 'accepted' | 'not_selected';

export interface MissionOffer {
  id: string;
  mission_id: string;
  driver_id: string;
  round_number: 1 | 2;
  offered_price: number;
  client_accepted: boolean;
  driver_accepted: boolean;
  status: OfferStatus;
  message: string | null;
  created_at: string;
  updated_at: string;
}

export async function createMissionOffer(
  missionId: string,
  driverId: string,
  offeredPrice: number,
  message?: string
): Promise<{ success?: boolean; offer?: MissionOffer; error?: string }> {
  console.log('[FTM-DEBUG] MissionOffer - Creating offer', {
    missionId,
    driverId,
    offeredPrice,
  });

  const { data: mission, error: missionError } = await supabase
    .from('missions')
    .select('id, mission_number, client_id, status')
    .eq('id', missionId)
    .single();

  if (missionError || !mission) {
    console.log('[FTM-DEBUG] MissionOffer - Creation refused: mission not found', { missionId });
    return { error: 'Mission introuvable.' };
  }

  if (mission.status !== 'pending') {
    console.log('[FTM-DEBUG] MissionOffer - Creation refused: mission not pending', {
      missionId,
      status: mission.status,
    });
    return { error: 'Cette mission n\'est plus disponible.' };
  }

  const { data, error } = await supabase
    .from('mission_offers')
    .insert({
      mission_id: missionId,
      driver_id: driverId,
      round_number: 1,
      offered_price: offeredPrice,
      client_accepted: false,
      driver_accepted: false,
      status: 'pending',
      message: message ?? null,
    })
    .select()
    .single();

  if (error) {
    console.log('[FTM-DEBUG] MissionOffer - Creation error', { error: error.message });
    if (error.code === '23505') {
      return { error: 'Vous avez déjà une offre active sur cette mission.' };
    }
    return { error: error.message };
  }

  console.log('[FTM-DEBUG] MissionOffer - Created successfully', {
    offerId: data.id,
    missionId: data.mission_id,
    driverId: data.driver_id,
    offeredPrice: data.offered_price,
  });

  // Volet 5 lot E-ter (14/10/2026) : le client est notifie par la base
  // (trigger notify_mission_offer_events, migration 053).

  return { success: true, offer: data as MissionOffer };
}

export async function counterMissionOffer(
  offerId: string,
  newPrice: number,
  actor: 'client' | 'driver'
): Promise<{ success?: boolean; offer?: MissionOffer; error?: string }> {
  console.log('[FTM-DEBUG] MissionOffer - Countering offer', {
    offerId,
    newPrice,
    actor,
  });

  const nextRound = actor === 'client' ? 1 : 2;

  const { data, error } = await supabase
    .from('mission_offers')
    .update({
      offered_price: newPrice,
      round_number: nextRound,
    })
    .eq('id', offerId)
    .eq('status', 'pending')
    .eq('round_number', 1)
    .select('*, missions ( id, mission_number, client_id )')
    .single();

  if (error) {
    console.log('[FTM-DEBUG] MissionOffer - Counter error', { error: error.message });
    return { error: 'Impossible de proposer un nouveau prix pour le moment.' };
  }

  if (!data) {
    console.log('[FTM-DEBUG] MissionOffer - Counter failed: offer state changed concurrently', { offerId });
    return { error: 'Cette offre ne peut plus être modifiée à ce stade.' };
  }

  console.log('[FTM-DEBUG] MissionOffer - Countered successfully', {
    offerId: data.id,
    newPrice: data.offered_price,
    roundNumber: data.round_number,
  });

  // Volet 5 lot E-ter (14/10/2026) : l'autre partie est notifiee par la base
  // (trigger notify_mission_offer_events, migration 053).

  return { success: true, offer: data as unknown as MissionOffer };
}

export async function acceptMissionOffer(
  offerId: string,
  acceptedBy: 'client' | 'driver'
): Promise<{ success?: boolean; offer?: MissionOffer; mission?: Record<string, unknown> | null; error?: string }> {
  console.log('[FTM-DEBUG] MissionOffer - Accepting offer', { offerId, acceptedBy });

  const updatePayload =
    acceptedBy === 'client' ? { client_accepted: true } : { driver_accepted: true };

  const { data, error } = await supabase
    .from('mission_offers')
    .update(updatePayload)
    .eq('id', offerId)
    .eq('status', 'pending')
    .select('*, missions ( id, mission_number, client_id, status, pickup_address, pickup_city, dropoff_address, dropoff_city, driver_id, vehicle_category, actual_pickup_time )')
    .single();

  if (error) {
    console.log('[FTM-DEBUG] MissionOffer - Accept error', { error: error.message });
    return { error: error.message };
  }

  if (!data) {
    console.log('[FTM-DEBUG] MissionOffer - Accept failed: offer no longer pending', { offerId });
    return { error: 'Cette offre a déjà été traitée.' };
  }

  console.log('[FTM-DEBUG] MissionOffer - Accepted successfully', {
    offerId: data.id,
    status: data.status,
    clientAccepted: data.client_accepted,
    driverAccepted: data.driver_accepted,
  });

  const mission = data.missions as { id: string; mission_number: string; client_id: string | null; status: string; pickup_address: string; pickup_city: string; dropoff_address: string; dropoff_city: string; driver_id: string | null; vehicle_category: string; actual_pickup_time: string | null } | null;

  // Volet 5 lot E-ter (14/10/2026) : toutes les notifications d'acceptation
  // (confirmation attendue, offres non retenues) sont deposees par la base
  // (migrations 051 et 053).

  return { success: true, offer: data as unknown as MissionOffer, mission: mission as Record<string, unknown> | null };
}

export async function submitClientCounterOffer(
  missionId: string,
  newPrice: number
): Promise<{ success?: boolean; updatedCount?: number; failedOfferIds?: string[]; error?: string }> {
  console.log('[FTM-DEBUG] MissionOffer - Submitting client counter offer', { missionId, newPrice });

  const { data: offers, error: fetchError } = await supabase
    .from('mission_offers')
    .select('id, driver_id')
    .eq('mission_id', missionId)
    .eq('status', 'pending')
    .eq('round_number', 1);

  if (fetchError) {
    console.log('[FTM-DEBUG] MissionOffer - Counter offer fetch error', { error: fetchError.message });
    return { error: fetchError.message };
  }

  if (!offers || offers.length === 0) {
    console.log('[FTM-DEBUG] MissionOffer - No round-1 pending offers to counter', { missionId });
    return { error: 'Aucune offre en attente pour cette mission.' };
  }

  const failedOfferIds: string[] = [];
  let updatedCount = 0;

  for (const offer of offers) {
    try {
      const result = await counterMissionOffer(offer.id, newPrice, 'client');
      if (result.success) {
        updatedCount += 1;
      } else {
        failedOfferIds.push(offer.id);
        console.log('[FTM-DEBUG] MissionOffer - Counter offer failed for one driver', {
          offerId: offer.id,
          error: result.error,
        });
      }
    } catch (err: unknown) {
      failedOfferIds.push(offer.id);
      const msg = err instanceof Error ? err.message : String(err);
      console.log('[FTM-DEBUG] MissionOffer - Counter offer exception for one driver', {
        offerId: offer.id,
        error: msg,
      });
    }
  }

  console.log('[FTM-DEBUG] MissionOffer - Client counter offer completed', {
    missionId,
    updatedCount,
    failedCount: failedOfferIds.length,
  });

  return { success: updatedCount > 0, updatedCount, failedOfferIds };
}

export async function rejectOfferAcceptance(
  offerId: string,
  rejectedBy: 'client' | 'driver'
): Promise<{ success?: boolean; offer?: MissionOffer; error?: string }> {
  console.log('[FTM-DEBUG] MissionOffer - Rejecting offer acceptance', { offerId, rejectedBy });

  const { data, error } = await supabase
    .from('mission_offers')
    .update({
      client_accepted: false,
      driver_accepted: false,
      status: 'not_selected',
    })
    .eq('id', offerId)
    .eq('status', 'pending')
    .select('*, missions ( id, mission_number, client_id )')
    .single();

  if (error) {
    console.log('[FTM-DEBUG] MissionOffer - Reject error', { error: error.message });
    return { error: error.message };
  }

  if (!data) {
    console.log('[FTM-DEBUG] MissionOffer - Reject failed: offer no longer pending', { offerId });
    return { error: 'Cette offre ne peut plus être annulée à ce stade.' };
  }

  console.log('[FTM-DEBUG] MissionOffer - Acceptance rejected successfully', {
    offerId: data.id,
    rejectedBy,
  });

  // Volet 5 lot E-ter (14/10/2026) : l'autre partie est notifiee par la base
  // (trigger notify_mission_offer_events, migration 053).

  return { success: true, offer: data as unknown as MissionOffer };
}

export async function getMissionById(
  missionId: string
): Promise<{ success?: boolean; mission?: Mission; error?: string }> {
  console.log('[FTM-DEBUG] Mission - Fetching mission by id', { missionId });

  const { data, error } = await supabase
    .from('missions')
    .select()
    .eq('id', missionId)
    .single();

  if (error) {
    console.log('[FTM-DEBUG] Mission - Fetch error', { error: error.message });
    return { error: error.message };
  }

  return { success: true, mission: data as Mission };
}

// ─── A1 (migration 072) : masquage de l'adresse exacte ────────────────────────
// La fiche de la mission ne contient que « quartier, ville » et un point
// approche. L'adresse et le point exacts sont dans une partie verrouillee :
// lisibles par le client, l'admin, et le chauffeur retenu une fois la
// commission prelevee. Renvoie null tant que l'adresse n'est pas visible.

export interface MissionExactLocation {
  pickup_address: string | null;
  pickup_lat: number | null;
  pickup_lng: number | null;
  dropoff_address: string | null;
  dropoff_lat: number | null;
  dropoff_lng: number | null;
  // A1 (R-DESC, migration 077) : description rangee avec l'adresse exacte
  description: string | null;
  // Lot 5 (C1, migration 078) : reperes du depart et de l'arrivee
  pickup_landmark: string | null;
  dropoff_landmark: string | null;
}

export async function getMissionExactLocation(
  missionId: string
): Promise<{ location: MissionExactLocation | null; error?: string }> {
  const { data, error } = await supabase
    .from('mission_exact_locations')
    .select('pickup_address, pickup_lat, pickup_lng, dropoff_address, dropoff_lat, dropoff_lng, description, pickup_landmark, dropoff_landmark')
    .eq('mission_id', missionId)
    .maybeSingle();
  if (error) {
    console.log('[FTM-DEBUG] Mission - Exact location error', { missionId, error: error.message });
    return { location: null, error: error.message };
  }
  return { location: (data as MissionExactLocation | null) ?? null };
}

// Prenom et plaque du chauffeur, pour le client, au prelevement de la commission
// Lot 3, etape 3c (migration 101) : + selfie « Visage » et photo avant (validees),
// donnes comme le prenom et la plaque, 24 h avant le chargement.
export interface MissionDriverIdentity {
  first_name: string;
  license_plate: string;
  selfie_file: string | null;
  front_file: string | null;
}

// Lot 3, suite de l'etape 3c (migration 102) : rappel des photos du vehicule a
// afficher dans la fenetre « Nouvelle mission » (faux en cas d'erreur).
export const PHOTOS_REMINDER_TEXT =
  '📸 Ajoutez les photos de votre véhicule dans « Mes documents » : elles permettent au client de choisir votre offre.';

export async function getMyPhotosReminder(): Promise<boolean> {
  const { data, error } = await supabase.rpc('driver_my_photos_reminder');
  if (error) {
    console.log('[FTM-DEBUG] Mission - Photos reminder error', { error: error.message });
    return false;
  }
  return data === true;
}

export async function getMissionDriverIdentity(
  missionId: string
): Promise<{ identity: MissionDriverIdentity | null; error?: string }> {
  const { data, error } = await supabase.rpc('get_mission_driver_identity', { p_mission_id: missionId });
  if (error) {
    console.log('[FTM-DEBUG] Mission - Driver identity error', { missionId, error: error.message });
    return { identity: null, error: error.message };
  }
  const row = Array.isArray(data) ? data[0] : null;
  return {
    identity: row ? {
      first_name: row.first_name, license_plate: row.license_plate,
      selfie_file: row.selfie_file ?? null, front_file: row.front_file ?? null,
    } : null,
  };
}

// Texte affiche au chauffeur tant que l'adresse exacte n'est pas visible
export function exactAddressHint(scheduledPickupTime: string | null | undefined): string {
  const t = scheduledPickupTime ? new Date(scheduledPickupTime).getTime() : NaN;
  if (Number.isFinite(t) && t - Date.now() > 24 * 60 * 60 * 1000) {
    return '🔒 L’adresse exacte sera visible 24 h avant le chargement.';
  }
  return '🔒 L’adresse exacte sera visible dès le prélèvement de la commission.';
}

// A1 (R-DESC, migration 077) : description masquee au chauffeur avant le prelevement
export function descriptionHint(scheduledPickupTime: string | null | undefined): string {
  const t = scheduledPickupTime ? new Date(scheduledPickupTime).getTime() : NaN;
  if (Number.isFinite(t) && t - Date.now() > 24 * 60 * 60 * 1000) {
    return '🔒 La description sera visible 24 h avant le chargement.';
  }
  return '🔒 La description sera visible dès le prélèvement de la commission.';
}

export async function getDriverProfileId(
  driverId: string
): Promise<{ success?: boolean; profileId?: string; error?: string }> {
  console.log('[FTM-DEBUG] Mission - Resolving driver profile id', { driverId });

  const { data, error } = await supabase
    .from('drivers')
    .select('profile_id')
    .eq('id', driverId)
    .single();

  if (error) {
    console.log('[FTM-DEBUG] Mission - Resolve driver profile id error', { error: error.message });
    return { error: error.message };
  }

  return { success: true, profileId: (data as { profile_id: string }).profile_id };
}

// ─── CHOIX DU CHAUFFEUR (vue securisee client_offer_drivers) ─────────────────

export interface OfferDriverInfo {
  driver_id: string;
  vehicle_category: VehicleCategory;
  vehicle_capacity_kg: number | null;
  rating_average: number | null;
  total_missions: number | null;
  // Lot 3, etape 3c (migration 101) : prenom et photos validees montrees au client
  first_name?: string | null;
  selfie_file?: string | null;
  side_file?: string | null;
}

export async function getClientOfferDrivers(
  missionId: string
): Promise<{ drivers?: OfferDriverInfo[]; error?: string }> {
  console.log('[FTM-DEBUG] Mission - Fetching client offer drivers', { missionId });
  // A1 (correction 19, migration 058) : la vue client_offer_drivers renvoyait
  // toujours une liste vide depuis la migration 034 ; fonction serveur securisee.
  const { data, error } = await supabase.rpc('get_client_offer_drivers', {
    p_mission_id: missionId,
  });
  if (error) {
    console.log('[FTM-DEBUG] Mission - Fetch client offer drivers error', { error: error.message });
    return { error: error.message };
  }
  return { drivers: (data as OfferDriverInfo[]) ?? [] };
}

// ─── Volet 5 lot E-bis (14/10/2026) : chargement initial des offres ──────────
// L'ecran des offres ne recevait que les changements en direct : les offres
// deja existantes a son ouverture n'apparaissaient jamais.

export async function getMissionOffersForClient(
  missionId: string
): Promise<{ offers?: MissionOffer[]; error?: string }> {
  console.log('[FTM-DEBUG] MissionOffer - Loading offers (client)', { missionId });
  const { data, error } = await supabase
    .from('mission_offers')
    .select('*')
    .eq('mission_id', missionId)
    .order('created_at', { ascending: true });
  if (error) {
    console.log('[FTM-DEBUG] MissionOffer - Load offers error (client)', { error: error.message });
    return { error: error.message };
  }
  return { offers: (data ?? []) as MissionOffer[] };
}

export async function getDriverOfferForMission(
  missionId: string,
  driverId: string
): Promise<{ offer?: MissionOffer | null; error?: string }> {
  console.log('[FTM-DEBUG] MissionOffer - Loading own offer (driver)', { missionId, driverId });
  const { data, error } = await supabase
    .from('mission_offers')
    .select('*')
    .eq('mission_id', missionId)
    .eq('driver_id', driverId)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) {
    console.log('[FTM-DEBUG] MissionOffer - Load own offer error (driver)', { error: error.message });
    return { error: error.message };
  }
  return { offer: ((data ?? [])[0] as MissionOffer | undefined) ?? null };
}

// ─── A1 F4 (migration 065) : conditions d'annulation pour le chauffeur ───────
// Calculees par le serveur (heure du serveur, delai reglable par categorie) :
// l'application s'en sert pour avertir le chauffeur avant qu'il annule.
export interface DriverCancelTerms {
  delay_hours: number;
  hours_left: number | null;
  commission_charged: boolean;
  commission_amount: number | null;
  refund_lost_if_cancelled: boolean;
}

export async function getDriverCancelTerms(
  missionId: string
): Promise<{ terms?: DriverCancelTerms | null; error?: string }> {
  const { data, error } = await supabase.rpc('get_driver_cancel_terms', {
    p_mission_id: missionId,
  });
  if (error) {
    console.log('[FTM-DEBUG] Mission - Cancel terms error', { error: error.message });
    return { error: error.message };
  }
  const row = ((data ?? []) as DriverCancelTerms[])[0] ?? null;
  return { terms: row };
}

// ─── A1 F2 (migration 070) : écran « Missions disponibles » du chauffeur ─────
// Les deux listes sont calculées par le serveur pour le chauffeur connecté,
// avec les mêmes règles que la notification « Nouvelle mission » (catégorie,
// documents vérifiés, disponible, rayon, écart entre missions). Aucune
// information sur le client n'est renvoyée.

/** Informations d'une mission affichées au chauffeur avant son offre. */
export type MissionSummary = Pick<
  Mission,
  | 'id'
  | 'mission_number'
  | 'pickup_address'
  | 'dropoff_address'
  | 'estimated_distance_km'
  | 'commission_amount'
  | 'needs_loading_help'
  | 'cargo_weight_kg'
  | 'cargo_volume_m3'
> & { scheduled_pickup_time?: string | null; has_description?: boolean };

export interface DriverOpenMission extends MissionSummary {
  mission_type: MissionType;
  vehicle_category: VehicleCategory;
  pickup_city: string;
  dropoff_city: string;
  scheduled_pickup_time: string;
  description: string | null;
  status: MissionStatus;
  created_at: string;
  // A1 (migration 076) : historique du client
  client_completed_missions: number;
  client_cancelled_missions: number;
  client_late_cancelled_missions: number;
  client_window_months: number;
  client_is_new: boolean;
}

export interface DriverPendingOffer {
  offer_id: string;
  mission_id: string;
  offered_price: number;
  round_number: number;
  client_accepted: boolean;
  driver_accepted: boolean;
  offer_updated_at: string;
  mission_number: string;
  vehicle_category: VehicleCategory;
  pickup_address: string;
  pickup_city: string;
  dropoff_address: string;
  dropoff_city: string;
  scheduled_pickup_time: string;
  cargo_weight_kg: number | null;
  cargo_volume_m3: number | null;
  commission_amount: number | null;
}

/** Partie 1 : missions sur lesquelles le chauffeur peut encore faire une offre. */
export async function getDriverOpenMissions(): Promise<{ missions?: DriverOpenMission[]; error?: string }> {
  const { data, error } = await supabase.rpc('driver_open_missions');
  if (error) {
    console.log('[FTM-DEBUG] Driver - Open missions error', { error: error.message });
    return { error: error.message };
  }
  return { missions: (data ?? []) as DriverOpenMission[] };
}

/** Partie 2 : offres du chauffeur qui attendent encore une réponse. */
export async function getDriverPendingOffers(): Promise<{ offers?: DriverPendingOffer[]; error?: string }> {
  const { data, error } = await supabase.rpc('driver_pending_offers');
  if (error) {
    console.log('[FTM-DEBUG] Driver - Pending offers error', { error: error.message });
    return { error: error.message };
  }
  return { offers: (data ?? []) as DriverPendingOffer[] };
}
