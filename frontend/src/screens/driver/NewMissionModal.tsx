import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Modal,
  Animated,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { createMissionOffer, exactAddressHint, descriptionHint, getMyPhotosReminder, PHOTOS_REMINDER_TEXT } from '../../services/missionService';
import type { MissionSummary } from '../../services/missionService';
import { cleanServerMessage } from '../../services/settingsService';
import { formatCargo } from '../../utils/cargo';
import ClientRecordLine from '../../components/ClientRecordLine';

interface Props {
  mission: MissionSummary;
  driverId: string;
  onOfferCreated: (offer: { id: string; mission_id: string }) => void;
  onDismiss: () => void;
  // A1 F2 : false depuis l'ecran « Missions disponibles » (decision 4 du
  // porteur, 28/10/2026) : meme formulaire, sans compte a rebours.
  withCountdown?: boolean;
}

// A1 (correction 13) : 60 secondes pour repondre (decision du porteur, 23/10/2026)
const COUNTDOWN_SECONDS = 60;

export default function NewMissionModal({
  mission,
  driverId,
  onOfferCreated,
  onDismiss,
  withCountdown = true,
}: Props) {
  const [timeLeft, setTimeLeft] = useState(COUNTDOWN_SECONDS);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [offeredPrice, setOfferedPrice] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const progressAnim = useRef(new Animated.Value(1)).current;
  // Lot 3, suite de l'etape 3c (migration 102) : rappel des photos du vehicule
  const [photosReminder, setPhotosReminder] = useState(false);

  useEffect(() => {
    let active = true;
    getMyPhotosReminder().then((due) => { if (active) setPhotosReminder(due); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!withCountdown) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);

    Animated.timing(progressAnim, {
      toValue: 0,
      duration: COUNTDOWN_SECONDS * 1000,
      useNativeDriver: false,
    }).start();

    const interval = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(interval);
  }, []);

  // A1 (correction 13) : la fermeture a la fin du compte a rebours se fait ici,
  // apres l'affichage, et non pendant le calcul du compteur (avertissement React
  // « Cannot update a component while rendering a different component »).
  // Pas de fermeture pendant l'envoi d'une offre.
  useEffect(() => {
    if (withCountdown && timeLeft === 0 && !isSubmitting) onDismiss();
  }, [timeLeft, isSubmitting]);

  const handleCreateOffer = async () => {
    setErrorMessage(null);
    const price = Number(offeredPrice);
    if (!price || price <= 0) {
      setErrorMessage('Veuillez saisir un prix valide.');
      return;
    }
    setIsSubmitting(true);
    const result = await createMissionOffer(mission.id, driverId, price);
    setIsSubmitting(false);

    if (result.error) {
      setErrorMessage(cleanServerMessage(result.error));
    } else if (result.offer) {
      onOfferCreated(result.offer);
    }
  };

  const progressWidth = progressAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0%', '100%'],
  });

  return (
    <Modal transparent animationType="slide" visible>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <Text style={styles.badge}>{withCountdown ? '🔔 NOUVELLE MISSION' : '📋 MISSION DISPONIBLE'}</Text>
          <Text style={styles.missionNumber}>N° {mission.mission_number}</Text>
          {/* A1 (migration 076) : historique du client */}
          <ClientRecordLine missionId={mission.id} style={styles.clientRecord} />

          <View style={styles.addressSection}>
            <Text style={styles.addressLabel}>📍 Chargement</Text>
            <Text style={styles.addressText}>{mission.pickup_address}</Text>
            <Text style={styles.addressLabel}>🏁 Livraison</Text>
            <Text style={styles.addressText}>{mission.dropoff_address}</Text>
            {/* A1 (migration 072) : quartier et ville seulement avant la commission */}
            <Text style={styles.hintText}>{exactAddressHint(mission.scheduled_pickup_time)}</Text>
          </View>

          <View style={styles.infoRow}>
            <View style={styles.infoItem}>
              <Text style={styles.infoIcon}>📏</Text>
              <Text style={styles.infoLabel}>Distance</Text>
              <Text style={styles.infoValue}>
                {mission.estimated_distance_km ? `~${mission.estimated_distance_km} km` : 'N/A'}
              </Text>
            </View>
            <View style={styles.infoItem}>
              <Text style={styles.infoIcon}>💰</Text>
              {/* A1 (migration 073) : libelle explicite, ce n'est pas un prix */}
              <Text style={styles.infoLabel}>Commission</Text>
              <Text style={styles.infoValue}>
                {mission.commission_amount ? `${Number(mission.commission_amount)} DH` : 'N/A'}
              </Text>
            </View>
            <View style={styles.infoItem}>
              <Text style={styles.infoIcon}>💪</Text>
              <Text style={styles.infoLabel}>Aide chargement</Text>
              <Text style={styles.infoValue}>{mission.needs_loading_help ? 'Oui' : 'Non'}</Text>
            </View>
          </View>

          {/* A1 F6 : poids et volume du chargement */}
          <Text style={styles.cargoText}>
            ⚖️ {formatCargo(mission.cargo_weight_kg, mission.cargo_volume_m3) ?? 'Poids et volume non indiqués'}
          </Text>
          {/* A1 (R-DESC, migration 077) : le client a ecrit une description, visible plus tard */}
          {mission.has_description && (
            <Text style={styles.hintText}>{descriptionHint(mission.scheduled_pickup_time)}</Text>
          )}

          {withCountdown && (
            <>
              <View style={styles.progressContainer}>
                <Animated.View
                  style={[styles.progressBar, { width: progressWidth }]}
                />
              </View>
              <Text style={styles.countdown}>{timeLeft}s</Text>
            </>
          )}

          {errorMessage && (
            <Text style={styles.errorText}>{errorMessage}</Text>
          )}

          {photosReminder && (
            <Text style={styles.photosReminder}>{PHOTOS_REMINDER_TEXT}</Text>
          )}

          <TextInput
            style={styles.priceInput}
            keyboardType="numeric"
            placeholder="Votre prix proposé (DH)"
            placeholderTextColor={COLORS.textSecondary}
            value={offeredPrice}
            onChangeText={setOfferedPrice}
            editable={!isSubmitting}
          />

          <View style={styles.actionRow}>
            <TouchableOpacity
              style={styles.refuseButton}
              onPress={onDismiss}
              disabled={isSubmitting}
            >
              <Text style={styles.refuseButtonText}>{withCountdown ? '❌ Refuser' : '✖️ Fermer'}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.acceptButton, isSubmitting && styles.buttonDisabled]}
              onPress={handleCreateOffer}
              disabled={isSubmitting}
            >
              <Text style={styles.acceptButtonText}>💰 Proposer ce prix</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  photosReminder: {
    backgroundColor: '#FFF3CD', borderWidth: 1, borderColor: '#F39C12', borderRadius: 8,
    color: '#7A4A00', fontSize: 13, padding: 10, marginBottom: SPACING.sm,
  },
  clientRecord: { textAlign: 'center', marginBottom: SPACING.xs },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'flex-end',
  },
  card: {
    backgroundColor: COLORS.background,
    borderTopLeftRadius: BORDER_RADIUS.xl ?? 24,
    borderTopRightRadius: BORDER_RADIUS.xl ?? 24,
    padding: SPACING.lg,
    gap: SPACING.md,
  },
  badge: {
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.text,
    textAlign: 'center',
    letterSpacing: 0.5,
  },
  missionNumber: {
    fontSize: 14,
    color: COLORS.textSecondary,
    textAlign: 'center',
  },
  addressSection: {
    backgroundColor: COLORS.surface,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.md,
    gap: SPACING.xs,
  },
  addressLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.textSecondary,
    letterSpacing: 1,
  },
  addressText: { fontSize: 15, color: COLORS.text, marginBottom: SPACING.xs },
  hintText: { fontSize: 12, color: COLORS.textSecondary, fontStyle: 'italic' },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
  },
  infoItem: { alignItems: 'center', gap: 4 },
  infoIcon: { fontSize: 20 },
  infoValue: { fontSize: 14, fontWeight: '600', color: COLORS.text },
  infoLabel: { fontSize: 11, color: COLORS.textSecondary },
  cargoText: { fontSize: 14, fontWeight: '600', color: COLORS.text, textAlign: 'center', marginBottom: 8 },
  progressContainer: {
    height: 6,
    backgroundColor: COLORS.border,
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressBar: {
    height: '100%',
    backgroundColor: COLORS.alert ?? '#E53E3E',
    borderRadius: 3,
  },
  countdown: {
    textAlign: 'center',
    fontSize: 13,
    color: COLORS.textSecondary,
    marginTop: -SPACING.xs,
  },
  priceInput: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.sm,
    fontSize: 16,
    color: COLORS.text,
  },
  errorText: {
    color: COLORS.alert ?? '#E53E3E',
    fontSize: 13,
    textAlign: 'center',
  },
  actionRow: { flexDirection: 'row', gap: SPACING.sm },
  acceptButton: {
    flex: 1,
    backgroundColor: COLORS.success ?? '#38A169',
    borderRadius: BORDER_RADIUS.lg,
    padding: SPACING.md,
    alignItems: 'center',
  },
  acceptButtonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  refuseButton: {
    flex: 1,
    backgroundColor: (COLORS.alert ?? '#E53E3E') + '15',
    borderRadius: BORDER_RADIUS.lg,
    padding: SPACING.md,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.alert ?? '#E53E3E',
  },
  refuseButtonText: { color: COLORS.alert ?? '#E53E3E', fontSize: 16, fontWeight: '700' },
  buttonDisabled: { opacity: 0.5 },
});
