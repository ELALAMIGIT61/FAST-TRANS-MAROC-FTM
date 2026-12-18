import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, TouchableOpacity, TextInput, StyleSheet, AppState } from 'react-native';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { VEHICLE_CATEGORIES } from '../../constants/vehicleCategories';
import {
  counterMissionOffer,
  acceptMissionOffer,
  rejectOfferAcceptance,
  submitClientCounterOffer,
  getMissionById,
  getClientOfferDrivers,
  getMissionOffersForClient,
  getDriverOfferForMission,
} from '../../services/missionService';
import { cleanServerMessage } from '../../services/settingsService';
import type { MissionOffer, OfferDriverInfo } from '../../services/missionService';
import {
  getOfferDriverReputation,
  getOfferDriverReviews,
  formatAverage,
  formatCancellations,
} from '../../services/reputationService';
import type { DriverReputation, DriverReview } from '../../services/reputationService';
import {
  subscribeToMissionOffers,
  subscribeToDriverOffers,
  unsubscribeChannel,
} from '../../services/realtimeService';
import ClientRecordLine from '../../components/ClientRecordLine';
import { DriverPhoto, PhotoViewer } from '../../components/client/DriverPhotos';
import { formatFirstName } from '../../services/documentService';

// ─── DÉRIVATION D'ÉTAT PURE ─────────────────────────────────────────────────

type OfferDisplayState =
  | { kind: 'awaiting_response' }
  | { kind: 'can_respond_round2'; price: number }
  | { kind: 'confirmation_pending'; price: number }
  | { kind: 'waiting_other_confirmation' }
  | { kind: 'not_selected' }
  | { kind: 'accepted' };

interface ClientOfferView {
  offer: MissionOffer;
  state: OfferDisplayState;
}

interface ClientOffersDerivedState {
  views: ClientOfferView[];
  isAnyAcceptancePending: boolean;
  isMissionResolved: boolean;
}

function deriveClientOffersState(offers: MissionOffer[]): ClientOffersDerivedState {
  const isAnyAcceptancePending = offers.some(
    (o) => o.status === 'pending' && o.client_accepted === true
  );
  const isMissionResolved = offers.some((o) => o.status === 'accepted');

  const views: ClientOfferView[] = offers.map((offer) => {
    if (offer.status === 'accepted') {
      return { offer, state: { kind: 'accepted' } };
    }
    if (offer.status === 'not_selected') {
      return { offer, state: { kind: 'not_selected' } };
    }
    if (offer.client_accepted && !offer.driver_accepted) {
      return { offer, state: { kind: 'waiting_other_confirmation' } };
    }
    if (offer.driver_accepted && !offer.client_accepted) {
      return { offer, state: { kind: 'confirmation_pending', price: offer.offered_price } };
    }
    return { offer, state: { kind: 'awaiting_response' } };
  });

  return { views, isAnyAcceptancePending, isMissionResolved };
}

function deriveDriverOfferState(offer: MissionOffer | null): OfferDisplayState | null {
  if (!offer) return null;

  if (offer.status === 'accepted') {
    return { kind: 'accepted' };
  }
  if (offer.status === 'not_selected') {
    return { kind: 'not_selected' };
  }
  if (offer.driver_accepted && !offer.client_accepted) {
    return { kind: 'waiting_other_confirmation' };
  }
  if (offer.client_accepted && !offer.driver_accepted) {
    return { kind: 'confirmation_pending', price: offer.offered_price };
  }
  if (offer.round_number === 2) {
    return { kind: 'can_respond_round2', price: offer.offered_price };
  }
  return { kind: 'awaiting_response' };
}

// ─── COMPOSANT ───────────────────────────────────────────────────────────────

interface Props {
  missionId: string;
  role: 'client' | 'driver';
  driverId?: string;
  onMissionResolved: (mission: Record<string, unknown>) => void;
}


// Migration 093 : noms des 3 categories de VUL, lus dans le fichier commun
const VEHICLE_LABELS: Record<string, string> = Object.fromEntries(
  VEHICLE_CATEGORIES.map((c) => [c.code, c.label])
);

export default function MissionOfferScreen({ missionId, role, driverId, onMissionResolved }: Props) {
  const [clientOffers, setClientOffers] = useState<MissionOffer[]>([]);
  const [driversInfo, setDriversInfo] = useState<Record<string, OfferDriverInfo>>({});
  // A1 F5 : moyennes par critere, annulations et commentaires publies
  const [reputations, setReputations] = useState<Record<string, DriverReputation>>({});
  const [reviews, setReviews] = useState<Record<string, DriverReview[]>>({});
  const [driverOffer, setDriverOffer] = useState<MissionOffer | null>(null);
  const [counterPrice, setCounterPrice] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Lot 3, etape 3c (C3) : photo agrandie
  const [viewer, setViewer] = useState<{ url: string; title: string; subtitle: string } | null>(null);
  const channelRef = React.useRef<RealtimeChannel | null>(null);
  const hasResolvedRef = React.useRef(false);

  useEffect(() => {
    if (role === 'client') {
      channelRef.current = subscribeToMissionOffers(missionId, (offer) => {
        const updated = offer as unknown as MissionOffer;
        setClientOffers((prev) => {
          const idx = prev.findIndex((o) => o.id === updated.id);
          if (idx === -1) return [...prev, updated];
          const next = [...prev];
          next[idx] = updated;
          return next;
        });
      });
    } else if (role === 'driver' && driverId) {
      channelRef.current = subscribeToDriverOffers(driverId, (offer) => {
        const updated = offer as unknown as MissionOffer;
        if (updated.mission_id === missionId) {
          setDriverOffer(updated);
        }
      });
    }

    return () => {
      unsubscribeChannel(channelRef.current);
    };
  }, [role, missionId, driverId]);

  // Volet 5 lot E-bis : charger les offres deja existantes a l'ouverture ;
  // l'ecoute en direct prend ensuite le relais pour les changements.
  useEffect(() => {
    let cancelled = false;
    if (role === 'client') {
      getMissionOffersForClient(missionId).then((result) => {
        if (cancelled || !result.offers) return;
        const loaded = result.offers;
        setClientOffers((prev) => {
          const byId = new Map(prev.map((o) => [o.id, o]));
          loaded.forEach((o) => { if (!byId.has(o.id)) byId.set(o.id, o); });
          return Array.from(byId.values());
        });
      });
    } else if (role === 'driver' && driverId) {
      getDriverOfferForMission(missionId, driverId).then((result) => {
        if (cancelled || !result.offer) return;
        const loaded = result.offer;
        setDriverOffer((prev) => prev ?? loaded);
      });
    }
    return () => { cancelled = true; };
  }, [role, missionId, driverId]);

  // A1 (verification A5) : application revenue au premier plan (ecoute en
  // direct interrompue en arriere-plan) : les offres sont relues, pour ne pas
  // rester sur « en attente de confirmation » alors que l'accord est conclu.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      if (role === 'client') {
        getMissionOffersForClient(missionId).then((result) => {
          if (!result.offers) return;
          const loaded = result.offers;
          setClientOffers((prev) => {
            const byId = new Map(prev.map((o) => [o.id, o]));
            loaded.forEach((o) => byId.set(o.id, o));
            return Array.from(byId.values());
          });
        });
      } else if (role === 'driver' && driverId) {
        getDriverOfferForMission(missionId, driverId).then((result) => {
          if (result.offer) setDriverOffer(result.offer);
        });
      }
    });
    return () => sub.remove();
  }, [role, missionId, driverId]);

  useEffect(() => {
    if (role !== 'client' || clientOffers.length === 0) return;
    getClientOfferDrivers(missionId).then((result) => {
      if (result.drivers) {
        const map: Record<string, OfferDriverInfo> = {};
        result.drivers.forEach((d) => { map[d.driver_id] = d; });
        setDriversInfo(map);
      }
    });
    getOfferDriverReputation(missionId).then((result) => {
      if (result.reputations) setReputations(result.reputations);
    });
    getOfferDriverReviews(missionId).then((result) => {
      if (result.reviews) setReviews(result.reviews);
    });
  }, [role, clientOffers, missionId]);

  useEffect(() => {
    const clientState = role === 'client' ? deriveClientOffersState(clientOffers) : null;
    const driverState = role === 'driver' ? deriveDriverOfferState(driverOffer) : null;

    const isResolved =
      (role === 'client' && clientState?.isMissionResolved) ||
      (role === 'driver' && driverState?.kind === 'accepted');

    if (isResolved && !hasResolvedRef.current) {
      hasResolvedRef.current = true;
      getMissionById(missionId).then((result) => {
        if (result.success && result.mission) {
          onMissionResolved(result.mission as unknown as Record<string, unknown>);
        }
      });
    }
  }, [role, clientOffers, driverOffer, missionId, onMissionResolved]);

  const handleClientAccept = useCallback(async (offerId: string) => {
    setIsSubmitting(true);
    setErrorMessage(null);
    const result = await acceptMissionOffer(offerId, 'client');
    if (result.error) setErrorMessage(cleanServerMessage(result.error));
    setIsSubmitting(false);
  }, []);

  const handleClientCounter = useCallback(async () => {
    setErrorMessage(null);
    const price = Number(counterPrice);
    if (!price || price <= 0) {
      setErrorMessage('Veuillez saisir un prix valide.');
      return;
    }
    setIsSubmitting(true);
    const result = await submitClientCounterOffer(missionId, price);
    if (result.error) setErrorMessage(cleanServerMessage(result.error));
    setCounterPrice('');
    setIsSubmitting(false);
  }, [missionId, counterPrice]);

  const handleClientConfirm = useCallback(async (offerId: string) => {
    setIsSubmitting(true);
    setErrorMessage(null);
    const result = await acceptMissionOffer(offerId, 'client');
    if (result.error) setErrorMessage(cleanServerMessage(result.error));
    setIsSubmitting(false);
  }, []);

  const handleClientReject = useCallback(async (offerId: string) => {
    setIsSubmitting(true);
    setErrorMessage(null);
    const result = await rejectOfferAcceptance(offerId, 'client');
    if (result.error) setErrorMessage(cleanServerMessage(result.error));
    setIsSubmitting(false);
  }, []);

  const handleDriverAccept = useCallback(async (offerId: string) => {
    setIsSubmitting(true);
    setErrorMessage(null);
    const result = await acceptMissionOffer(offerId, 'driver');
    if (result.error) setErrorMessage(cleanServerMessage(result.error));
    setIsSubmitting(false);
  }, []);

  const handleDriverCounter = useCallback(async (offerId: string) => {
    setErrorMessage(null);
    const price = Number(counterPrice);
    if (!price || price <= 0) {
      setErrorMessage('Veuillez saisir un prix valide.');
      return;
    }
    setIsSubmitting(true);
    const result = await counterMissionOffer(offerId, price, 'driver');
    if (result.error) setErrorMessage(cleanServerMessage(result.error));
    setCounterPrice('');
    setIsSubmitting(false);
  }, [counterPrice]);

  const handleDriverConfirm = useCallback(async (offerId: string) => {
    setIsSubmitting(true);
    setErrorMessage(null);
    const result = await acceptMissionOffer(offerId, 'driver');
    if (result.error) setErrorMessage(cleanServerMessage(result.error));
    setIsSubmitting(false);
  }, []);

  const handleDriverReject = useCallback(async (offerId: string) => {
    setIsSubmitting(true);
    setErrorMessage(null);
    const result = await rejectOfferAcceptance(offerId, 'driver');
    if (result.error) setErrorMessage(cleanServerMessage(result.error));
    setIsSubmitting(false);
  }, []);

  const clientState = role === 'client' ? deriveClientOffersState(clientOffers) : null;
  const driverState = role === 'driver' ? deriveDriverOfferState(driverOffer) : null;

  return (
    <View style={styles.container}>
      {errorMessage && (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{errorMessage}</Text>
        </View>
      )}

      {role === 'client' && clientState && (
        <View style={styles.section}>
          <Text style={styles.title}>Offres reçues</Text>
          {clientState.views.length === 0 && (
            <Text style={styles.emptyText}>En attente d'offres de chauffeurs…</Text>
          )}
          {clientState.views.map(({ offer, state }) => (
            <View key={offer.id} style={styles.offerCard}>
              {/* Lot 3, etape 3c (planche C, C1 et C2) : selfie « Visage », prenom,
                  prix, photo de cote du vehicule (validee, sans plaque) */}
              {driversInfo[offer.driver_id] ? (() => {
                const info = driversInfo[offer.driver_id];
                const name = formatFirstName(info.first_name) || 'Chauffeur';   // lot 4, F5
                const vehicleText = [
                  // A1 : libelle lisible au lieu du code interne (plateau)
                  VEHICLE_LABELS[info.vehicle_category] ?? info.vehicle_category,
                  // A1 : capacite du camion, a ne pas confondre avec le poids du chargement
                  info.vehicle_capacity_kg != null
                    ? `capacité utile ${Number(info.vehicle_capacity_kg).toLocaleString('fr-FR')} kg`
                    : null,
                ].filter(Boolean).join('\n');
                return (
                  <View>
                    <View style={styles.offerTop}>
                      <DriverPhoto file={info.selfie_file} style={styles.avatar} placeholder="👤"
                        onPress={(url) => setViewer({ url, title: name, subtitle: 'Photo du chauffeur' })} />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.driverName}>{name}</Text>
                        <Text style={styles.verifiedText}>✅ Identité vérifiée par BiniBinak</Text>
                      </View>
                      <Text style={styles.offerPrice}>{offer.offered_price} DH</Text>
                    </View>
                    <View style={styles.vehicleRow}>
                      <DriverPhoto file={info.side_file} style={styles.sidePhoto}
                        placeholder={'Photo du véhicule pas encore disponible'} placeholderSmall
                        onPress={(url) => setViewer({ url, title: name, subtitle: vehicleText.replace('\n', ' · ') })} />
                      <Text style={[styles.driverInfoText, { flex: 1 }]}>{vehicleText}</Text>
                    </View>
                  </View>
                );
              })() : (
                <Text style={styles.offerPrice}>{offer.offered_price} DH</Text>
              )}
              {reputations[offer.driver_id] && (
                <View style={styles.reputationBox}>
                  <Text style={styles.driverInfoText}>
                    {`Ponctualité \u2605 ${formatAverage(reputations[offer.driver_id].avg_punctuality)}  \u00b7  ` +
                      `Soin de la marchandise \u2605 ${formatAverage(reputations[offer.driver_id].avg_care)}  \u00b7  ` +
                      `Services \u2605 ${formatAverage(reputations[offer.driver_id].avg_service)}`}
                  </Text>
                  <Text style={styles.driverInfoText}>
                    {`${reputations[offer.driver_id].completed_missions} mission${
                      reputations[offer.driver_id].completed_missions > 1 ? 's' : ''
                    } réalisée${reputations[offer.driver_id].completed_missions > 1 ? 's' : ''}  \u00b7  ` +
                      formatCancellations(reputations[offer.driver_id])}
                  </Text>
                  {(reviews[offer.driver_id] ?? []).map((r, i) => (
                    <Text key={i} style={styles.reviewText}>
                      {`« ${r.review} » — ${new Date(r.review_date).toLocaleDateString('fr-FR')}`}
                    </Text>
                  ))}
                </View>
              )}

              {state.kind === 'awaiting_response' && (
                <TouchableOpacity
                  style={[styles.acceptButton, clientState.isAnyAcceptancePending && styles.buttonDisabled]}
                  onPress={() => handleClientAccept(offer.id)}
                  disabled={isSubmitting || clientState.isAnyAcceptancePending}
                >
                  <Text style={styles.acceptButtonText}>Accepter ce prix</Text>
                </TouchableOpacity>
              )}

              {state.kind === 'waiting_other_confirmation' && (
                <Text style={styles.waitingText}>En attente de confirmation du chauffeur…</Text>
              )}

              {state.kind === 'confirmation_pending' && (
                <View style={styles.actionRow}>
                  <TouchableOpacity
                    style={styles.acceptButton}
                    onPress={() => handleClientConfirm(offer.id)}
                    disabled={isSubmitting}
                  >
                    <Text style={styles.acceptButtonText}>Confirmer</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.refuseButton}
                    onPress={() => handleClientReject(offer.id)}
                    disabled={isSubmitting}
                  >
                    <Text style={styles.refuseButtonText}>Refuser</Text>
                  </TouchableOpacity>
                </View>
              )}

              {state.kind === 'not_selected' && (
                <Text style={styles.notSelectedText}>Offre non retenue</Text>
              )}
            </View>
          ))}

          {!clientState.isAnyAcceptancePending && clientState.views.length > 0 && (
            <View style={styles.counterSection}>
              <TextInput
                style={styles.priceInput}
                keyboardType="numeric"
                placeholder="Nouveau prix (DH)"
                value={counterPrice}
                onChangeText={setCounterPrice}
              />
              <TouchableOpacity
                style={styles.counterButton}
                onPress={handleClientCounter}
                disabled={isSubmitting}
              >
                <Text style={styles.counterButtonText}>Proposer ce prix à tous les chauffeurs</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      )}

      <PhotoViewer url={viewer?.url ?? null} title={viewer?.title} subtitle={viewer?.subtitle}
        onClose={() => setViewer(null)} />

      {role === 'driver' && driverState && (
        <View style={styles.section}>
          <Text style={styles.title}>Votre offre</Text>
          {/* A1 (migration 076) : historique du client */}
          <ClientRecordLine missionId={missionId} style={{ marginBottom: 8 }} />

          {driverState.kind === 'awaiting_response' && (
            <View>
              {/* A1 : prix rappele pendant l'attente (constat du 02/11/2026) */}
              {driverOffer && <Text style={styles.offerPrice}>Votre prix : {driverOffer.offered_price} DH</Text>}
              <Text style={styles.waitingText}>En attente de réponse du client…</Text>
            </View>
          )}

          {driverState.kind === 'can_respond_round2' && (
            <View>
              <Text style={styles.offerPrice}>Le client propose {driverState.price} DH</Text>
              <View style={styles.actionRow}>
                <TouchableOpacity
                  style={styles.acceptButton}
                  onPress={() => driverOffer && handleDriverAccept(driverOffer.id)}
                  disabled={isSubmitting}
                >
                  <Text style={styles.acceptButtonText}>Accepter</Text>
                </TouchableOpacity>
              </View>
              <View style={styles.counterSection}>
                <TextInput
                  style={styles.priceInput}
                  keyboardType="numeric"
                  placeholder="Nouveau prix (DH)"
                  value={counterPrice}
                  onChangeText={setCounterPrice}
                />
                <TouchableOpacity
                  style={styles.counterButton}
                  onPress={() => driverOffer && handleDriverCounter(driverOffer.id)}
                  disabled={isSubmitting}
                >
                  <Text style={styles.counterButtonText}>Reproposer un prix</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {driverState.kind === 'confirmation_pending' && (
            <View>
              <Text style={styles.offerPrice}>{driverState.price} DH</Text>
              <View style={styles.actionRow}>
                <TouchableOpacity
                  style={styles.acceptButton}
                  onPress={() => driverOffer && handleDriverConfirm(driverOffer.id)}
                  disabled={isSubmitting}
                >
                  <Text style={styles.acceptButtonText}>Confirmer</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.refuseButton}
                  onPress={() => driverOffer && handleDriverReject(driverOffer.id)}
                  disabled={isSubmitting}
                >
                  <Text style={styles.refuseButtonText}>Refuser</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {driverState.kind === 'waiting_other_confirmation' && (
            <View>
              {driverOffer && <Text style={styles.offerPrice}>Prix accepté : {driverOffer.offered_price} DH</Text>}
              <Text style={styles.waitingText}>En attente de confirmation du client…</Text>
            </View>
          )}

          {driverState.kind === 'not_selected' && (
            <Text style={styles.notSelectedText}>Cette offre n'a pas été retenue.</Text>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background, padding: SPACING.lg },
  section: { gap: SPACING.md },
  title: { fontSize: 18, fontWeight: '700', color: COLORS.text },
  emptyText: { color: COLORS.textSecondary, fontStyle: 'italic' },
  offerCard: {
    backgroundColor: COLORS.surface,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.md,
    gap: SPACING.sm,
  },
  offerPrice: { fontSize: 18, fontWeight: '700', color: COLORS.text },
  driverInfoText: { fontSize: 13, color: COLORS.textMuted ?? '#666' },
  // Lot 3, etape 3c : haut de la carte d'une offre (planche C)
  offerTop:     { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 },
  avatar:       { width: 56, height: 56, borderRadius: 28, borderWidth: 2, borderColor: COLORS.primary },
  driverName:   { fontSize: 16, fontWeight: '800', color: COLORS.text },
  verifiedText: { fontSize: 12, color: '#198754', marginTop: 2 },
  vehicleRow:   { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 },
  sidePhoto:    { width: 112, height: 72, borderRadius: 8 },
  reputationBox: { gap: 2 },
  reviewText: { fontSize: 12, color: COLORS.text, fontStyle: 'italic' },
  actionRow: { flexDirection: 'row', gap: SPACING.sm },
  // A1 (correction 16) : flex: 1 ecrasait la hauteur du bouton dans une colonne
  // (texte coupe, invisible sur Android) ; flexGrow garde le partage en ligne.
  acceptButton: {
    flexGrow: 1,
    backgroundColor: COLORS.success ?? '#38A169',
    borderRadius: BORDER_RADIUS.lg,
    padding: SPACING.md,
    alignItems: 'center',
  },
  acceptButtonText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  refuseButton: {
    flexGrow: 1,
    backgroundColor: (COLORS.alert ?? '#E53E3E') + '15',
    borderRadius: BORDER_RADIUS.lg,
    padding: SPACING.md,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.alert ?? '#E53E3E',
  },
  refuseButtonText: { color: COLORS.alert ?? '#E53E3E', fontSize: 15, fontWeight: '700' },
  buttonDisabled: { opacity: 0.5 },
  waitingText: { color: COLORS.textSecondary },
  notSelectedText: { color: COLORS.textSecondary, fontStyle: 'italic' },
  counterSection: { gap: SPACING.sm, marginTop: SPACING.sm },
  priceInput: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.sm,
    fontSize: 16,
  },
  counterButton: {
    backgroundColor: COLORS.primary,
    borderRadius: BORDER_RADIUS.lg,
    padding: SPACING.md,
    alignItems: 'center',
  },
  counterButtonText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  errorBanner: {
    backgroundColor: (COLORS.alert ?? '#E53E3E') + '15',
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.sm,
    marginBottom: SPACING.md,
  },
  errorText: { color: COLORS.alert ?? '#E53E3E' },
});
