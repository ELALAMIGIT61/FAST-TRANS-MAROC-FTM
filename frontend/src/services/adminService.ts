import { supabase } from '../lib/supabaseClient';
import { cleanServerMessage } from './settingsService';

// Lot 2 (etape 2b) : tous les documents du registre (CIN, selfies, permis, vehicule...)
type DocumentType = string;

export async function getPendingDrivers() {
  console.log('[FTM-DEBUG] Admin - Fetching pending drivers');

  const { data, error } = await supabase
    .from('drivers')
    .select(`
      id,
      profile_id,
      vehicle_category,
      vehicle_brand,
      vehicle_model,
      license_plate,
      vehicle_capacity_kg,
      driver_license_number,
      driver_license_expiry,
      driver_license_verified,
      driver_license_url,
      vehicle_registration_number,
      vehicle_registration_verified,
      vehicle_registration_url,
      vehicle_registration_expiry,
      vehicle_first_service_date,
      insurance_number,
      insurance_expiry,
      insurance_verified,
      insurance_url,
      technical_inspection_expiry,
      technical_inspection_verified,
      technical_inspection_url,
      is_verified,
      created_at,
      profiles (
        id,
        full_name,
        phone_number,
        language_preference,
        is_active,
        created_at
      )
    `)
    .or(
      'driver_license_verified.eq.pending,' +
      'vehicle_registration_verified.eq.pending,' +
      'insurance_verified.eq.pending,' +
      'technical_inspection_verified.eq.pending'
    )
    .order('created_at', { ascending: true });

  if (error) {
    console.log('[FTM-DEBUG] Admin - Fetch pending drivers error', { error: error.message });
    return { error };
  }

  console.log('[FTM-DEBUG] Admin - Pending drivers fetched', { count: data?.length || 0 });
  return { success: true, drivers: (data ?? []) as unknown[] };
}

// Migration 084 : le serveur fait l'action ET envoie la notification au chauffeur
// (« Document validé », et « Dossier complet validé » quand tout est approuvé ;
// « Document refusé » avec le motif), en une seule operation : soit tout est
// fait, soit rien. L'application n'envoie plus ces notifications elle-meme.
// profileId est garde pour ne pas modifier l'ecran (le serveur le retrouve seul).
export async function verifyDocument(driverId: string, documentType: DocumentType, profileId: string) {
  console.log('[FTM-DEBUG] Admin - Verifying document', { driverId, documentType, profileId });

  const { data, error } = await supabase.rpc('admin_verify_document', {
    p_driver_id: driverId,
    p_document_type: documentType,
  });

  if (error) {
    console.log('[FTM-DEBUG] Admin - Verify document error', { error: error.message, driverId, documentType });
    return { error: cleanServerMessage(error.message) };
  }

  const isFullyVerified = (data as { is_fully_verified?: boolean } | null)?.is_fully_verified === true;
  console.log('[FTM-DEBUG] Admin - Document verified', { driverId, documentType, isFullyVerified });
  return { success: true, isFullyVerified };
}

export async function rejectDocument(driverId: string, documentType: DocumentType, profileId: string, reason: string) {
  console.log('[FTM-DEBUG] Admin - Rejecting document', { driverId, documentType, reason, profileId });

  const { error } = await supabase.rpc('admin_reject_document', {
    p_driver_id: driverId,
    p_document_type: documentType,
    p_reason: reason,
  });

  if (error) {
    console.log('[FTM-DEBUG] Admin - Reject document error', { error: error.message });
    return { error: cleanServerMessage(error.message) };
  }

  console.log('[FTM-DEBUG] Admin - Document rejected', { driverId, documentType, reason });
  return { success: true };
}

// Lot 4 (A6) : profils des clients ou des administrateurs, pour l'ecran
// « Gestion utilisateurs » (lecture permise a l'admin par la policy profiles_select_admin).
export async function getProfilesByRole(role: 'client' | 'admin') {
  console.log('[FTM-DEBUG] Admin - Fetching profiles by role', { role });
  const { data, error } = await supabase
    .from('profiles')
    .select('id, full_name, phone_number, is_active, role, created_at')
    .eq('role', role)
    .order('created_at', { ascending: false });
  if (error) {
    console.log('[FTM-DEBUG] Admin - Fetch profiles by role error', { role, error: error.message });
    return { error: error.message };
  }
  return { success: true as const, profiles: data ?? [] };
}

export async function getAllDrivers(filter: string = 'all') {
  console.log('[FTM-DEBUG] Admin - Fetching all drivers', { filter });

  let query = supabase
    .from('drivers')
    .select(`
      id,
      vehicle_category,
      license_plate,
      is_verified,
      is_available,
      total_missions,
      rating_average,
      created_at,
      profiles ( id, full_name, phone_number, is_active ),
      wallet ( balance, minimum_balance, total_commissions )
    `)
    .order('created_at', { ascending: false });

  if (filter === 'verified') query = query.eq('is_verified', true);
  if (filter === 'pending') {
    query = query.or(
      'driver_license_verified.eq.pending,vehicle_registration_verified.eq.pending,' +
      'insurance_verified.eq.pending,technical_inspection_verified.eq.pending'
    );
  }

  const { data, error } = await query;

  if (error) {
    console.log('[FTM-DEBUG] Admin - Fetch all drivers error', { error: error.message });
    return { error };
  }

  console.log('[FTM-DEBUG] Admin - All drivers fetched', { count: data?.length || 0, filter });
  return { success: true, drivers: (data ?? []) as unknown[] };
}

export async function toggleUserActive(profileId: string, isActive: boolean) {
  console.log('[FTM-DEBUG] Admin - Toggling user active status', { profileId, newStatus: isActive });

  const { error } = await supabase
    .from('profiles')
    .update({ is_active: isActive })
    .eq('id', profileId);

  if (error) {
    console.log('[FTM-DEBUG] Admin - Toggle user error', { error: error.message });
    return { error: error.message };
  }

  if (!isActive) {
    await supabase
      .from('drivers')
      .update({ is_available: false })
      .eq('profile_id', profileId);
    console.log('[FTM-DEBUG] Admin - Driver availability reset on suspension', { profileId });
  }

  console.log('[FTM-DEBUG] Admin - User status updated', { profileId, isActive });
  return { success: true };
}

export async function getAdminMissions(filters: Record<string, string | undefined> = {}, page: number = 0) {
  const PAGE_SIZE = 25;
  const from = page * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  console.log('[FTM-DEBUG] Admin - Fetching missions', { filters, page });

  let query = supabase
    .from('missions')
    .select(`
      id,
      mission_number,
      mission_type,
      vehicle_category,
      status,
      pickup_city,
      dropoff_city,
      estimated_distance_km,
      negotiated_price,
      commission_amount,
      needs_loading_help,
      created_at,
      completed_at,
      profiles!client_id ( full_name, phone_number ),
      mission_cancel_reasons ( reason, reason_text ),
      drivers (
        license_plate,
        vehicle_brand,
        profiles ( full_name, phone_number )
      )
    `, { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(from, to);

  if (filters.status) query = query.eq('status', filters.status);
  if (filters.vehicleCategory) query = query.eq('vehicle_category', filters.vehicleCategory);
  if (filters.missionType) query = query.eq('mission_type', filters.missionType);
  if (filters.city) query = query.or(
    `pickup_city.ilike.%${filters.city}%,dropoff_city.ilike.%${filters.city}%`
  );
  if (filters.dateFrom) query = query.gte('created_at', filters.dateFrom);
  if (filters.dateTo) query = query.lte('created_at', filters.dateTo);

  const { data, error, count } = await query;

  if (error) {
    console.log('[FTM-DEBUG] Admin - Fetch missions error', { error: error.message });
    return { error };
  }

  console.log('[FTM-DEBUG] Admin - Missions fetched', { count: data?.length, totalCount: count, page, filters });
  return { success: true, missions: (data ?? []) as unknown[], totalCount: count };
}

export async function getAdminStats() {
  console.log('[FTM-DEBUG] Admin - Fetching global stats');

  const [
    { count: totalMissions },
    { count: completedMissions },
    { count: totalDrivers },
    { count: verifiedDrivers },
    { count: totalClients },
    { data: commissionData },
    { count: pendingTransactions },
    { count: unreconciledTransactions },
  ] = await Promise.all([
    supabase.from('missions').select('*', { count: 'exact', head: true }),
    supabase.from('missions').select('*', { count: 'exact', head: true }).eq('status', 'completed'),
    supabase.from('drivers').select('*', { count: 'exact', head: true }),
    supabase.from('drivers').select('*', { count: 'exact', head: true }).eq('is_verified', true),
    supabase.from('profiles').select('*', { count: 'exact', head: true }).eq('role', 'client'),
    supabase.from('transactions').select('amount').eq('transaction_type', 'commission').eq('status', 'completed'),
    supabase.from('transactions').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
    supabase.from('transactions').select('*', { count: 'exact', head: true }).eq('status', 'completed').is('bank_reconciled_at', null).not('metadata->>payment_method', 'eq', 'cash_agent'),
  ]);

  const totalCommissions = commissionData?.reduce((sum: number, tx: { amount: string }) => sum + parseFloat(tx.amount), 0) || 0;

  const stats = {
    totalMissions,
    completedMissions,
    completionRate: totalMissions && totalMissions > 0
      ? ((((completedMissions ?? 0) / totalMissions) * 100).toFixed(1) + '%')
      : '0%',
    totalDrivers,
    verifiedDrivers,
    pendingDrivers: (totalDrivers ?? 0) - (verifiedDrivers ?? 0),
    totalClients,
    totalCommissionsDH: totalCommissions.toFixed(2),
    pendingTransactions: pendingTransactions ?? 0,
    unreconciledTransactions: unreconciledTransactions ?? 0,
  };

  console.log('[FTM-DEBUG] Admin - Global stats fetched', stats);
  return { success: true, stats };
}

export async function adminTopupDriverWallet(driverId: string, amount: number, agentRef: string) {
  console.log('[FTM-DEBUG] Admin - Topup driver wallet', { driverId, amount, agentRef });

  const { data: wallet, error } = await supabase
    .from('wallet')
    .select('id, balance')
    .eq('driver_id', driverId)
    .single();

  if (error) {
    console.log('[FTM-DEBUG] Admin - Wallet fetch error', { error: error.message });
    return { error: error.message };
  }

  const { topupWallet } = await import('./walletService');
  const result = await topupWallet(wallet.id, amount, agentRef);

  if (result.success) {
    console.log('[FTM-DEBUG] Admin - Topup completed for driver', {
      driverId,
      walletId: wallet.id,
      amountAdded: amount,
      newBalance: result.balanceAfter,
    });
  }

  return result;
}

// =============================================================================
// Lot 2, etape 2b (migrations 097 et 098) : verification a partir du registre
// =============================================================================

export interface ReviewListItem {
  driver_id:        string;
  profile_id:       string;
  full_name:        string | null;
  phone_number:     string | null;
  vehicle_category: string | null;
  license_plate:    string | null;
  created_at:       string;
  activity_cities:  string[];
  statuses:         Record<string, string> | null;
}

/** Chauffeurs ayant au moins un document en attente (les plus anciens d'abord). */
export async function getDocumentReviewList(): Promise<{ drivers?: ReviewListItem[]; error?: string }> {
  const { data, error } = await supabase.rpc('admin_document_review_list');
  if (error) {
    console.log('[FTM-DEBUG] Admin - Review list error', { error: error.message });
    return { error: cleanServerMessage(error.message) };
  }
  return { drivers: (data ?? []) as ReviewListItem[] };
}

/** Detail des documents d'un chauffeur (meme contenu que « Mes documents »). */
export async function getDriverDocumentsForReview(driverId: string) {
  const { data, error } = await supabase.rpc('admin_driver_documents', { p_driver_id: driverId });
  if (error) {
    console.log('[FTM-DEBUG] Admin - Driver documents error', { error: error.message });
    return { error: cleanServerMessage(error.message) };
  }
  return { data: data as import('./documentService').DriverDocumentsData };
}
