// /components/driver/StepProgress.tsx
// Fast Trans Maroc — lot 2, etape 2c (maquette planche A v3)
// Inscription du chauffeur : « Étape n sur 5 » et 5 traits separes, comme
// « Nouvelle mission ».

import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { COLORS } from '../../constants/theme';

export const REGISTRATION_STEPS = 5;

export default function StepProgress({ step }: { step: number }) {
  return (
    <View style={styles.wrapper}>
      <Text style={styles.counter}>Étape {step} sur {REGISTRATION_STEPS}</Text>
      <View style={styles.row}>
        {Array.from({ length: REGISTRATION_STEPS }, (_, i) => i + 1).map(n => (
          <View key={n} style={[styles.segment, n <= step && styles.segmentActive]} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper:       { marginBottom: 20 },
  counter:       { color: '#888', fontSize: 13, marginBottom: 6 },
  row:           { flexDirection: 'row', gap: 6 },
  segment:       { flex: 1, height: 6, borderRadius: 3, backgroundColor: '#E0E0E0' },
  segmentActive: { backgroundColor: COLORS.primary },
});
