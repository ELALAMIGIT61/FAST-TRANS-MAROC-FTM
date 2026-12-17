import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Switch,
} from 'react-native';
import { showMessage, confirmAction } from '../../utils/dialogs';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { VEHICLE_CATEGORIES } from '../../constants/vehicleCategories';
import { startBackgroundTracking, stopBackgroundTracking } from '../../services/locationService';
import { subscribeToNewMissions, subscribeToMissionUpdates, unsubscribeChannel } from '../../services/realtimeService';
import { supabase } from '../../lib/supabaseClient';
import NewMissionModal from './NewMissionModal';
import NotificationBell from '../../components/NotificationBell';
import { signOutAndUnregisterDevice as handleSignOut } from '../../services/pushSetup';
import { getDriverOpenMissions } from '../../services/missionService';
import { getMyDocuments, displayFirstName } from '../../services/documentService';
import { getMyWalletStatus, cleanServerMessage, type MyWalletStatus } from '../../services/settingsService';
import type { Mission, VehicleCategory } from '../../services/missionService';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useFocusEffect } from '@react-navigation/native';
import { usePendingNavigation } from '../../hooks/usePendingNavigation';

type RootStackParamList = {
  // A1 F1 : openMission = mission a afficher, transmise par la notification
  // « Nouvelle mission » touchee par le chauffeur.
  DriverHome: { driverId: string; vehicleCategory: VehicleCategory; openMission?: string };
  MissionActive: { mission: Record<string, unknown> };
  MissionOffer: { missionId: string; driverId: string };
  WalletDashboard: { driverId: string };
  DocumentStatus: undefined;
  DriverOpenMissions: { driverId: string };
};

type Props = NativeStackScreenProps<RootStackParamList, 'DriverHome'>;

// Migration 093 : noms des 3 categories de VUL, lus dans le fichier commun
const VEHICLE_LABELS: Record<string, string> = Object.fromEntries(
  VEHICLE_CATEGORIES.map((c) => [c.code, c.label])
);

export default function DriverHomeScreen({ route, navigation }: Props) {
  const { driverId, vehicleCategory } = route.params;
  const openMissionId = route.params.openMission;
  // A1 (correction 31) : ecran demande par une notification (offres, mission…)
  usePendingNavigation(
    route.params as unknown as Record<string, unknown>,
    navigation as unknown as Parameters<typeof usePendingNavigation>[1]
  );
  const [isAvailable, setIsAvailable] = useState(false);
  // Lot 4 (F3) : « Bonjour, » suivi du prenom (relu a chaque retour sur l'accueil)
  const [firstName, setFirstName] = useState('');
  useFocusEffect(useCallback(() => {
    let active = true;
    getMyDocuments().then(r => {
      if (active && r.data) setFirstName(displayFirstName(r.data.first_name, r.data.full_name));
    });
    return () => { active = false; };
  }, []));
  const [walletBalance, setWalletBalance] = useState<number | null>(null);
  const [walletError, setWalletError] = useState(false);
  // A1 (migration 074) : solde disponible (commissions a venir deduites),
  // minimum et commission en vigueur, calcules par le serveur
  const [walletStatus, setWalletStatus] = useState<MyWalletStatus | null>(null);
  // A1 (correction 20) : mission conclue ou en cours, pour pouvoir la reprendre
  // apres une fermeture de l'application (auparavant : impossible d'y revenir).
  const [activeMission, setActiveMission] = useState<Record<string, unknown> | null>(null);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      supabase
        .from('missions')
        .select('*')
        .eq('driver_id', driverId)
        .in('status', ['accepted', 'in_progress'])
        .order('scheduled_pickup_time', { ascending: true })
        .limit(1)
        .then(({ data, error }) => {
          if (cancelled) return;
          if (error) {
            console.log('[FTM-DEBUG] Driver - Active mission read failed', { error: error.message });
            return;
          }
          setActiveMission(data && data.length > 0 ? (data[0] as Record<string, unknown>) : null);
        });
      return () => {
        cancelled = true;
      };
    }, [driverId])
  );
  const [pendingMission, setPendingMission] = useState<Mission | null>(null);
  // A1 F2 : nombre de missions ouvertes, affiche sur le bouton « Missions
  // disponibles » (decision 3 du porteur) ; relu a chaque retour sur
  // l'accueil et a chaque changement de disponibilite.
  const [openMissionsCount, setOpenMissionsCount] = useState<number | null>(null);
  // A1 (constat du 02/11/2026) : le nombre est aussi relu a la fermeture de la
  // fenetre « Nouvelle mission » et toutes les 30 secondes (auparavant
  // seulement au retour sur l'accueil : il restait a 0).
  const refreshOpenMissionsCount = useCallback(async () => {
    if (!isAvailable) {
      setOpenMissionsCount(null);
      return;
    }
    const result = await getDriverOpenMissions();
    setOpenMissionsCount(result.missions ? result.missions.length : null);
  }, [isAvailable]);
  const missionChannelRef = useRef<RealtimeChannel | null>(null);
  const pendingMissionUpdateChannelRef = useRef<RealtimeChannel | null>(null);

  // Session 3.4 : solde relu a chaque retour sur l'accueil ; en cas d'echec,
  // la carte reste visible et propose de reessayer (au lieu de disparaitre).
  const fetchWallet = useCallback(async () => {
    const statusResult = await getMyWalletStatus();
    if (statusResult.status) {
      setWalletStatus(statusResult.status);
      setWalletBalance(statusResult.status.balance);
      setWalletError(false);
      return;
    }
    const { data, error } = await supabase
      .from('wallet')
      .select('balance')
      .eq('driver_id', driverId)
      .single();
    if (data) {
      setWalletBalance(data.balance as number);
      setWalletError(false);
    } else {
      console.log('[FTM-DEBUG] Wallet - Balance fetch failed', { error: error?.message });
      setWalletError(true);
    }
  }, [driverId]);

  // A1 (migration 074) : le serveur peut passer le chauffeur « Hors service »
  // (solde disponible sous le minimum) ; l'accueil le constate a chaque relecture.
  const syncAvailabilityFromServer = useRef<() => Promise<void>>(async () => {});

  const refreshHome = useCallback(() => {
    fetchWallet();
    refreshOpenMissionsCount();
    syncAvailabilityFromServer.current();
  }, [fetchWallet, refreshOpenMissionsCount]);

  useFocusEffect(
    useCallback(() => {
      refreshHome();
      const timer = setInterval(refreshHome, 30000);
      return () => clearInterval(timer);
    }, [refreshHome])
  );

  const clearPendingMissionWatch = useCallback(async () => {
    if (pendingMissionUpdateChannelRef.current) {
      await unsubscribeChannel(pendingMissionUpdateChannelRef.current);
      pendingMissionUpdateChannelRef.current = null;
    }
  }, []);

  // A1 (correction 29) : un chauffeur ne voit une mission que tant qu'elle est
  // en attente (regle de securite) ; il ne recoit donc pas l'avis de son
  // annulation ou de son expiration, et la fenetre restait ouverte. Tant
  // qu'elle est affichee, on verifie toutes les 5 secondes que la mission est
  // toujours disponible.
  const pendingMissionId = pendingMission?.id ?? null;
  useEffect(() => {
    if (!pendingMissionId) return;
    let stopped = false;
    const timer = setInterval(async () => {
      const { data, error } = await supabase
        .from('missions')
        .select('id, status')
        .eq('id', pendingMissionId)
        .maybeSingle();
      if (stopped || error) return;
      if (!data || data.status !== 'pending') {
        stopped = true;
        clearInterval(timer);
        console.log('[FTM-DEBUG] Driver - Pending mission no longer available', { missionId: pendingMissionId });
        setPendingMission((current) => (current && current.id === pendingMissionId ? null : current));
        clearPendingMissionWatch();
        showMessage(
          'Mission indisponible',
          "Cette mission n'est plus disponible (annulée, expirée ou attribuée à un autre chauffeur)."
        );
      }
    }, 5000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [pendingMissionId, clearPendingMissionWatch]);

  // A1 (correction 12) : ecoute des nouvelles missions, isolee pour etre
  // relancee aussi a l'ouverture de l'ecran quand le chauffeur est deja disponible.
  const subscribeMissions = useCallback(() => {
    if (missionChannelRef.current) return;
    missionChannelRef.current = subscribeToNewMissions(
      vehicleCategory,
      null,
      async (missionData) => {
        const mission = missionData as unknown as Mission;

        // A1 F1 (migration 066) : le rayon de diffusion depend de la categorie
        // (reglable par l'admin : 60 km pour les 3 categories depuis la migration 093) ; il est
        // verifie par le serveur. En cas d'echec, la mission est affichee.
        const { data: inRange, error: rangeError } = await supabase.rpc('driver_mission_in_range', {
          p_mission_id: mission.id,
        });
        if (rangeError) {
          console.log('[FTM-DEBUG] Driver - Distance check error, showing mission by default', {
            missionId: mission.id,
            error: rangeError.message,
          });
        } else if (inRange !== true) {
          console.log('[FTM-DEBUG] Driver - Mission outside radius, skipping', {
            missionId: mission.id,
            driverId,
          });
          return;
        }

        setPendingMission(mission);
        pendingMissionUpdateChannelRef.current = subscribeToMissionUpdates(
          mission.id,
          (updated) => {
            const updatedStatus = (updated as Record<string, unknown>).status;
            if (updatedStatus !== 'pending') {
              console.log('[FTM-DEBUG] Driver - Mission no longer pending, dismissing modal', {
                missionId: mission.id,
                status: updatedStatus,
              });
              setPendingMission(null);
              clearPendingMissionWatch();
            }
          }
        );
      }
    );
  }, [driverId, vehicleCategory, clearPendingMissionWatch]);

  // A1 F1 : le chauffeur a touche la notification « Nouvelle mission » : on
  // affiche la mission si elle est encore en attente.
  useEffect(() => {
    if (!openMissionId) return;
    (async () => {
      const { data, error } = await supabase
        .from('missions')
        .select('*')
        .eq('id', openMissionId)
        .maybeSingle();
      // Parametre efface une fois traite : une nouvelle notification
      // (meme mission) pourra rouvrir la fiche.
      navigation.setParams({ openMission: undefined });
      if (error || !data || data.status !== 'pending') {
        console.log('[FTM-DEBUG] Driver - Notified mission unavailable', {
          missionId: openMissionId,
          error: error?.message,
        });
        showMessage(
          'Mission indisponible',
          "Cette mission n'est plus disponible (annulée, expirée ou attribuée à un autre chauffeur)."
        );
        return;
      }
      setPendingMission(data as unknown as Mission);
    })();
  }, [openMissionId, navigation]);

  const handleToggleAvailability = useCallback(async () => {
    const newStatus = !isAvailable;
    if (newStatus) {
      const trackResult = await startBackgroundTracking(driverId);
      if (trackResult.error) {
        showMessage('GPS requis', trackResult.error);
        return;
      }
    } else {
      await stopBackgroundTracking();
      if (missionChannelRef.current) {
        await unsubscribeChannel(missionChannelRef.current);
        missionChannelRef.current = null;
      }
      await clearPendingMissionWatch();
      setPendingMission(null);
    }
    const { error } = await supabase
      .from('drivers')
      .update({ is_available: newStatus })
      .eq('id', driverId);
    if (error) {
      showMessage(
        error.message.startsWith('indisponibilite_solde') ? 'Solde insuffisant' : 'Erreur',
        cleanServerMessage(error.message)
      );
      if (newStatus) await stopBackgroundTracking();
      return;
    }
    console.log('[FTM-DEBUG] Driver - Availability updated', { driverId, isAvailable: newStatus });
    setIsAvailable(newStatus);
    if (newStatus) subscribeMissions();
  }, [isAvailable, driverId, clearPendingMissionWatch, subscribeMissions]);

  syncAvailabilityFromServer.current = async () => {
    if (!isAvailable) return;
    const { data } = await supabase.from('drivers').select('is_available').eq('id', driverId).single();
    if (!data || data.is_available !== false) return;
    console.log('[FTM-DEBUG] Driver - Set unavailable by the server', { driverId });
    await stopBackgroundTracking();
    if (missionChannelRef.current) {
      await unsubscribeChannel(missionChannelRef.current);
      missionChannelRef.current = null;
    }
    await clearPendingMissionWatch();
    setPendingMission(null);
    setIsAvailable(false);
  };

  // A1 (correction 12) : a l'ouverture, l'ecran affiche l'etat reel enregistre
  // dans la base (choix du porteur : le chauffeur reste disponible quand il quitte
  // l'application) ; s'il est disponible, le suivi et l'ecoute reprennent.
  useEffect(() => {
    let cancelled = false;
    const restoreAvailability = async () => {
      const { data, error } = await supabase
        .from('drivers')
        .select('is_available')
        .eq('id', driverId)
        .single();
      if (cancelled) return;
      if (error || !data) {
        console.log('[FTM-DEBUG] Driver - Availability read failed', { error: error?.message });
        return;
      }
      if (data.is_available !== true) return;
      const trackResult = await startBackgroundTracking(driverId);
      if (cancelled) return;
      if (trackResult.error) showMessage('GPS requis', trackResult.error);
      setIsAvailable(true);
      subscribeMissions();
      console.log('[FTM-DEBUG] Driver - Availability restored from database', { driverId });
    };
    if (driverId) restoreAvailability();
    return () => {
      cancelled = true;
    };
  }, [driverId, subscribeMissions]);

  const handleLogout = async () => {
    const ok = await confirmAction('Déconnexion', 'Voulez-vous vraiment vous déconnecter ?', {
      confirmLabel: 'Se déconnecter',
      destructive: true,
    });
    if (!ok) return;
    const result = await handleSignOut();
    if (result.error) showMessage('Erreur', result.error);
  };

  useEffect(() => {
    return () => {
      stopBackgroundTracking();
      unsubscribeChannel(missionChannelRef.current);
      unsubscribeChannel(pendingMissionUpdateChannelRef.current);
    };
  }, []);

  const walletLow = walletStatus
    ? !walletStatus.balance_ok
    : walletBalance !== null && walletBalance < 100;
  const walletColor = walletLow ? (COLORS.alert ?? '#E53E3E') : (COLORS.success ?? '#38A169');

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View>
          <Text style={styles.greeting}>{firstName ? `Bonjour, ${firstName}` : 'Bonjour'}</Text>
          {/* A1 : libelle lisible au lieu du code interne (plateau) */}
          <Text style={styles.vehicleInfo}>{VEHICLE_LABELS[vehicleCategory] ?? vehicleCategory}</Text>
        </View>
        <NotificationBell />
        <TouchableOpacity style={styles.logoutButton} onPress={handleLogout}>
          <Text style={styles.logoutButtonText}>🚪 Se déconnecter</Text>
        </TouchableOpacity>
      </View>
      {activeMission && (
        <TouchableOpacity
          style={styles.activeMissionCard}
          onPress={() => navigation.navigate('MissionActive', { mission: activeMission })}
        >
          <Text style={styles.activeMissionTitle}>
            {activeMission.status === 'in_progress' ? '🚚 Mission en cours' : '📅 Mission à venir'}
          </Text>
          <Text style={styles.activeMissionText}>
            N° {String(activeMission.mission_number ?? '')} — toucher pour reprendre
          </Text>
        </TouchableOpacity>
      )}
      {walletBalance !== null ? (
        <TouchableOpacity
          style={[styles.walletCard, { borderColor: walletColor }]}
          onPress={() => navigation.navigate('WalletDashboard', { driverId })}
        >
          <View style={styles.walletRow}>
            <Text style={styles.walletLabel}>💰 Wallet</Text>
            <Text style={[styles.walletAmount, { color: walletColor }]}>
              {walletBalance.toFixed(2)} DH
            </Text>
          </View>
          {walletStatus && (
            <>
              {/* A1 (migration 074) : solde disponible, commissions a venir deduites */}
              <Text style={styles.walletDetail}>
                {walletStatus.engaged > 0
                  ? `Engagé : ${walletStatus.engaged.toFixed(2)} DH  ·  Disponible : ${walletStatus.available.toFixed(2)} DH`
                  : `Disponible : ${walletStatus.available.toFixed(2)} DH`}
              </Text>
              {!walletStatus.balance_ok && (
                <Text style={[styles.walletDetail, { color: walletColor, fontWeight: '700' }]}>
                  Sous le minimum de {walletStatus.minimum} DH : rechargez pour recevoir des missions
                </Text>
              )}
              {/* A1 (migration 073) : commission en vigueur pour la categorie */}
              <Text style={styles.walletDetail}>
                Commission en vigueur : {walletStatus.commission} DH par mission (
                {VEHICLE_LABELS[walletStatus.vehicle_category] ?? walletStatus.vehicle_category})
              </Text>
            </>
          )}
        </TouchableOpacity>
      ) : (
        <TouchableOpacity
          style={[styles.walletCard, { borderColor: COLORS.border }]}
          onPress={fetchWallet}
          disabled={!walletError}
        >
          <Text style={styles.walletLabel}>💰 Wallet</Text>
          <Text style={styles.walletPending}>
            {walletError ? 'Solde indisponible — toucher pour réessayer' : 'Chargement…'}
          </Text>
        </TouchableOpacity>
      )}
      <View style={styles.toggleCard}>
        <Text style={styles.toggleCardTitle}>JE SUIS</Text>
        <View style={styles.toggleRow}>
          <Text style={[styles.toggleStatus, isAvailable ? styles.statusOn : styles.statusOff]}>
            {isAvailable ? '● DISPONIBLE' : '○ HORS SERVICE'}
          </Text>
          <Switch
            value={isAvailable}
            onValueChange={handleToggleAvailability}
            trackColor={{ false: COLORS.border, true: COLORS.success ?? '#38A169' }}
            thumbColor="#fff"
          />
        </View>
      </View>
      <TouchableOpacity
        style={styles.openMissionsButton}
        onPress={() => navigation.navigate('DriverOpenMissions', { driverId })}
      >
        <Text style={styles.openMissionsButtonText}>
          📋 Missions disponibles{openMissionsCount !== null ? ` (${openMissionsCount})` : ''}
        </Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={styles.documentsButton}
        onPress={() => navigation.navigate('DocumentStatus')}
      >
        <Text style={styles.documentsButtonText}>📄 Mes documents</Text>
      </TouchableOpacity>
      {pendingMission && (
        <NewMissionModal
          mission={pendingMission}
          driverId={driverId}
          onOfferCreated={() => {
            const missionId = pendingMission.id;
            setPendingMission(null);
            clearPendingMissionWatch();
            navigation.navigate('MissionOffer', { missionId, driverId });
          }}
          onDismiss={() => {
            setPendingMission(null);
            clearPendingMissionWatch();
            refreshOpenMissionsCount();
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background, padding: SPACING.lg },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: SPACING.lg,
  },
  greeting: { fontSize: 22, fontWeight: '700', color: COLORS.text },
  vehicleInfo: { fontSize: 14, color: COLORS.textSecondary, marginTop: 2 },
  activeMissionCard: {
    backgroundColor: COLORS.primary,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  activeMissionTitle: { color: '#fff', fontSize: 16, fontWeight: '700' },
  activeMissionText: { color: '#fff', fontSize: 14, marginTop: 4 },
  walletCard: {
    backgroundColor: COLORS.surface,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.md,
    borderWidth: 1.5,
    marginBottom: SPACING.md,
    gap: 4,
  },
  walletRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  walletDetail: { fontSize: 13, color: COLORS.textSecondary },
  walletLabel: { fontSize: 16, color: COLORS.text, fontWeight: '600' },
  walletAmount: { fontSize: 22, fontWeight: '700' },
  walletPending: { fontSize: 13, color: COLORS.textSecondary, flexShrink: 1, marginLeft: 8, textAlign: 'right' },
  toggleCard: {
    backgroundColor: COLORS.surface,
    borderRadius: BORDER_RADIUS.lg,
    padding: SPACING.lg,
    alignItems: 'center',
    gap: SPACING.md,
    marginBottom: SPACING.lg,
  },
  toggleCardTitle: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 2,
    color: COLORS.textSecondary,
  },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md },
  toggleStatus: { fontSize: 17, fontWeight: '700' },
  statusOn: { color: COLORS.success ?? '#38A169' },
  statusOff: { color: COLORS.textSecondary },
  openMissionsButton: {
    backgroundColor: COLORS.primary,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.md,
    alignItems: 'center',
    marginBottom: SPACING.md,
  },
  openMissionsButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#fff',
  },
  documentsButton: {
    backgroundColor: COLORS.surface,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.md,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: SPACING.md,
  },
  documentsButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.text,
  },
  logoutButton: {
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  logoutButtonText: {
    fontSize: 12,
    color: '#DC3545',
  },
});
