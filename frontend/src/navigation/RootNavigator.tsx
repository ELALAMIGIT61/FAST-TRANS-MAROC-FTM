// /frontend/src/navigation/RootNavigator.tsx
// FTM — Navigation racine + initialisation + routing selon rôle

import React, { useEffect, useRef, useState } from "react";
import { View, ActivityIndicator, StyleSheet } from "react-native";
import { NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";

import { supabase } from "../lib/supabaseClient";
import { setRouteRefreshHandler } from "./routeRefresh";
import { loadSavedLanguage } from "../services/i18nService";
import { COLORS } from "../constants/theme";
import { navigationRef, setupDevicePush, resetDevicePush } from "../services/pushSetup";

// Auth screens
import PhoneInputScreen from "../screens/auth/PhoneInputScreen";
import OTPVerificationScreen from "../screens/auth/OTPVerificationScreen";
import ProfileSetupScreen from "../screens/auth/ProfileSetupScreen";

// Client screens
import CreateMissionScreen from "../screens/client/CreateMissionScreen";
import MissionTrackingScreen from "../screens/client/MissionTrackingScreen";
import RatingScreen from "../screens/client/RatingScreen";
import ClientMissionOfferScreen from "../screens/client/ClientMissionOfferScreen";
import ClientVoiceChatScreen from "../screens/client/ClientVoiceChatScreen";

// Driver screens
import DriverHomeScreen from "../screens/driver/DriverHomeScreen";
import DriverMissionOfferScreen from "../screens/driver/DriverMissionOfferScreen";
import DriverOpenMissionsScreen from "../screens/driver/DriverOpenMissionsScreen";
import MissionActiveScreen from "../screens/driver/MissionActiveScreen";
import DriverVoiceChatScreen from "../screens/driver/DriverVoiceChatScreen";
import WalletDashboardScreen from "../screens/driver/WalletDashboardScreen";
import WalletTopupScreen from "../screens/driver/WalletTopupScreen";
import TransactionHistoryScreen from "../screens/driver/TransactionHistoryScreen";
import DocumentStatusScreen from "../screens/driver/DocumentStatusScreen";
import DriverRegistrationScreen from "../screens/driver/onboarding/DriverRegistrationScreen";
import VehicleInfoScreen from "../screens/driver/onboarding/VehicleInfoScreen";
import LegalDocumentsScreen from "../screens/driver/onboarding/LegalDocumentsScreen";
import DocumentUploadScreen from "../screens/driver/onboarding/DocumentUploadScreen";
import PendingVerificationScreen from "../screens/driver/onboarding/PendingVerificationScreen";

// Admin screens
import AdminDashboardScreen from "../screens/admin/AdminDashboardScreen";
import AdminMissionsScreen from "../screens/admin/AdminMissionsScreen";
import AdminUsersScreen from "../screens/admin/AdminUsersScreen";
import DocumentReviewScreen from "../screens/admin/DocumentReviewScreen";
import WalletManagementScreen from "../screens/admin/WalletManagementScreen";
import PendingTransactionsScreen from "../screens/admin/PendingTransactionsScreen";
import BankReconciliationScreen from "../screens/admin/BankReconciliationScreen";
import AdminSettingsScreen from "../screens/admin/AdminSettingsScreen";
import AdminGoogleUsageScreen from "../screens/admin/AdminGoogleUsageScreen";
import AdminSmsUsageScreen from "../screens/admin/AdminSmsUsageScreen";
import AdminReviewsScreen from "../screens/admin/AdminReviewsScreen";
import NotificationCenterScreen from "../screens/notifications/NotificationCenterScreen";
import AccountSuspendedScreen from "../screens/auth/AccountSuspendedScreen";

import type { AppRoute } from "../types/database";

export type AuthStackParamList = {
  PhoneInput: undefined;
  OTPVerification: { formattedPhone: string };
  ProfileSetup: { authUserId: string; formattedPhone: string };
};

export type ClientStackParamList = {
  ClientHome: { clientProfileId?: string };
  MissionOffer: { missionId: string };
  MissionTracking: { mission: Record<string, unknown> };
  Rating: { mission: Record<string, unknown> };
  VoiceChat: { mission: Record<string, unknown> };
  NotificationCenter: undefined;
};

export type DriverStackParamList = {
  DriverHome: { driverId: string; vehicleCategory: string };
  MissionOffer: { missionId: string; driverId: string };
  MissionActive: { mission: Record<string, unknown> };
  VoiceChat: { mission: Record<string, unknown> };
  WalletDashboard: { driverId: string };
  WalletTopup: { walletId: string; currentBalance: number; minimumBalance: number; driverId: string };
  TransactionHistory: { walletId: string };
  DocumentStatus: undefined;
  NotificationCenter: undefined;
  DriverOpenMissions: { driverId: string };
};

export type DriverOnboardingStackParamList = {
  DriverRegistration: undefined;
  VehicleInfo: undefined;
  LegalDocuments: { driverId: string };
  DocumentUpload: { driverId: string };
  PendingVerification: { driverId: string };
  DocumentStatus: undefined;
};

export type DriverPendingStackParamList = {
  PendingVerification: { driverId: string };
  DocumentStatus: undefined;
};

export type AdminStackParamList = {
  AdminHome: undefined;
  DocumentReview: undefined;
  WalletManagement: undefined;
  AdminMissions: undefined;
  AdminUsers: undefined;
  PendingTransactions: undefined;
  BankReconciliation: undefined;
  NotificationCenter: undefined;
  AdminSettings: undefined;
  AdminReviews: undefined;
  AdminGoogleUsage: undefined;
  AdminSmsUsage: undefined;
};

const AuthStack = createNativeStackNavigator<AuthStackParamList>();
const ClientStack = createNativeStackNavigator<ClientStackParamList>();
const DriverStack = createNativeStackNavigator<DriverStackParamList>();
const DriverOnboardingStack = createNativeStackNavigator<DriverOnboardingStackParamList>();
const DriverPendingStack = createNativeStackNavigator<DriverPendingStackParamList>();
const AdminStack = createNativeStackNavigator<AdminStackParamList>();

function ClientNavigator({ clientProfileId }: { clientProfileId: string }) {
  return (
    <ClientStack.Navigator screenOptions={{ headerShown: false }}>
      <ClientStack.Screen
        name="ClientHome"
        component={CreateMissionScreen as any}
        initialParams={{ clientProfileId }}
      />
      <ClientStack.Screen name="MissionOffer" component={ClientMissionOfferScreen as any} />
      <ClientStack.Screen name="MissionTracking" component={MissionTrackingScreen as any} />
      <ClientStack.Screen name="Rating" component={RatingScreen as any} />
      <ClientStack.Screen name="VoiceChat" component={ClientVoiceChatScreen as any} />
      <ClientStack.Screen name="NotificationCenter" component={NotificationCenterScreen as any} />
    </ClientStack.Navigator>
  );
}

function DriverOnboardingNavigator() {
  return (
    <DriverOnboardingStack.Navigator screenOptions={{ headerShown: false }}>
      {/* Lot 2, etape 2c : inscription « la personne d'abord » (etapes 1 et 2 sur 5) */}
      <DriverOnboardingStack.Screen name="DriverRegistration" component={DriverRegistrationScreen as any} />
      <DriverOnboardingStack.Screen name="VehicleInfo" component={VehicleInfoScreen as any} />
      <DriverOnboardingStack.Screen name="LegalDocuments" component={LegalDocumentsScreen as any} />
      <DriverOnboardingStack.Screen name="DocumentUpload" component={DocumentUploadScreen as any} />
      <DriverOnboardingStack.Screen name="PendingVerification" component={PendingVerificationScreen as any} />
      {/* 4b-5 / C.1.2 : acces a « Mes documents » depuis l'ecran d'attente */}
      <DriverOnboardingStack.Screen name="DocumentStatus" component={DocumentStatusScreen as any} />
    </DriverOnboardingStack.Navigator>
  );
}

function DriverPendingNavigator({ driverId }: { driverId: string }) {
  return (
    <DriverPendingStack.Navigator screenOptions={{ headerShown: false }}>
      <DriverPendingStack.Screen
        name="PendingVerification"
        component={PendingVerificationScreen as any}
        initialParams={{ driverId }}
      />
      {/* 4b-5 / C.1.2 : acces a « Mes documents » depuis l'ecran d'attente */}
      <DriverPendingStack.Screen name="DocumentStatus" component={DocumentStatusScreen as any} />
    </DriverPendingStack.Navigator>
  );
}

function DriverNavigator({ driverId, vehicleCategory }: { driverId: string; vehicleCategory: string }) {
  return (
    <DriverStack.Navigator screenOptions={{ headerShown: false }}>
      <DriverStack.Screen
        name="DriverHome"
        component={DriverHomeScreen as any}
        initialParams={{ driverId, vehicleCategory }}
      />
      <DriverStack.Screen
        name="MissionOffer"
        component={DriverMissionOfferScreen as any}
      />
      <DriverStack.Screen
        name="MissionActive"
        component={MissionActiveScreen as any}
      />
      <DriverStack.Screen
        name="VoiceChat"
        component={DriverVoiceChatScreen as any}
      />
      <DriverStack.Screen
        name="WalletDashboard"
        component={WalletDashboardScreen as any}
      />
      <DriverStack.Screen
        name="WalletTopup"
        component={WalletTopupScreen as any}
      />
      <DriverStack.Screen
        name="TransactionHistory"
        component={TransactionHistoryScreen as any}
      />
      <DriverStack.Screen
        name="DocumentStatus"
        component={DocumentStatusScreen as any}
      />
      <DriverStack.Screen name="NotificationCenter" component={NotificationCenterScreen as any} />
      {/* A1 F2 : ecran « Missions disponibles » */}
      <DriverStack.Screen name="DriverOpenMissions" component={DriverOpenMissionsScreen as any} />
    </DriverStack.Navigator>
  );
}

function AdminNavigator() {
  return (
    <AdminStack.Navigator screenOptions={{ headerShown: false }}>
      <AdminStack.Screen
        name="AdminHome"
        component={AdminDashboardScreen as any}
      />
      <AdminStack.Screen
        name="DocumentReview"
        component={DocumentReviewScreen as any}
      />
      <AdminStack.Screen
        name="WalletManagement"
        component={WalletManagementScreen as any}
      />
      <AdminStack.Screen
        name="PendingTransactions"
        component={PendingTransactionsScreen as any}
      />
      <AdminStack.Screen
        name="BankReconciliation"
        component={BankReconciliationScreen as any}
      />
      <AdminStack.Screen
        name="AdminMissions"
        component={AdminMissionsScreen as any}
      />
      <AdminStack.Screen
        name="AdminUsers"
        component={AdminUsersScreen as any}
      />
      <AdminStack.Screen name="NotificationCenter" component={NotificationCenterScreen as any} />
      {/* A1 : reglages des regles de fonctionnement (migrations 064 a 066) */}
      <AdminStack.Screen name="AdminSettings" component={AdminSettingsScreen as any} />
      {/* A1 F5 : moderation des commentaires des clients */}
      <AdminStack.Screen name="AdminReviews" component={AdminReviewsScreen as any} />
      {/* Etape « Cartes et adresses » : tableau « Consommation Google » */}
      <AdminStack.Screen name="AdminGoogleUsage" component={AdminGoogleUsageScreen as any} />
      <AdminStack.Screen name="AdminSmsUsage" component={AdminSmsUsageScreen as any} />
    </AdminStack.Navigator>
  );
}

async function initializeApp(): Promise<{ route: AppRoute; driverId?: string; vehicleCategory?: string; clientProfileId?: string }> {
  console.log("[FTM-DEBUG] App - Initializing", {
    timestamp: new Date().toISOString(),
  });

  await loadSavedLanguage();

  const {
    data: { session },
    error,
  } = await supabase.auth.getSession();

  console.log("[FTM-DEBUG] App - Session check", {
    hasSession: !!session,
    userId: session?.user?.id,
    error: error?.message,
  });

  if (!session) {
    return { route: "AuthStack" };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, role, full_name, is_active, language_preference")
    .eq("user_id", session.user.id)
    .single();

  console.log("[FTM-DEBUG] App - Profile loaded", {
    profileId: profile?.id,
    role: profile?.role,
    isActive: profile?.is_active,
  });

  if (!profile) return { route: "ProfileSetupScreen" };
  if (!profile.is_active) return { route: "AccountSuspendedScreen" };

  switch (profile.role) {
    case "client":
      // A1 (correction 11) : le profil du client est transmis a son espace
      // (auparavant vide pour un client deja inscrit : creation de mission impossible).
      return { route: "ClientHomeStack", clientProfileId: profile.id };
    case "driver": {
        const { data: driver } = await supabase
          .from("drivers")
          .select("id, vehicle_category, is_verified, registration_submitted_at")
          .eq("profile_id", profile.id)
          .single();
        // Lot 2, etape 2c : la fiche existe des l'etape « Vous ».
        // Lot 3, etape 3b : l'inscription est finie quand le chauffeur l'a envoyee
        // (« Envoyer pour verification », date tenue par le serveur, migration 100 ;
        // chauffeurs deja inscrits : date reprise par la migration).
        if (!driver) return { route: "DriverOnboardingStack" };
        if (!driver.vehicle_category) return { route: "DriverOnboardingStack" };
        if (!driver.registration_submitted_at) return { route: "DriverOnboardingStack" };
        if (!driver.is_verified) return { route: "DriverPendingStack", driverId: driver.id };
        return { route: "DriverHomeStack", driverId: driver.id, vehicleCategory: driver.vehicle_category };
      }
    case "admin":
      return { route: "AdminStack" };
    default:
      return { route: "AuthStack" };
  }
}

export default function RootNavigator() {
  const [isLoading, setIsLoading] = useState(true);
  const [initialRoute, setInitialRoute] = useState<AppRoute>("AuthStack");
  const [clientProfileId, setClientProfileId] = useState<string>("");
  const [driverProfileId, setDriverProfileId] = useState<string>("");
  const [driverVehicleCategory, setDriverVehicleCategory] = useState<string>("");
  const initialRouteRef = useRef<AppRoute>("AuthStack");

  useEffect(() => {
    // Session 3.4 : l'identifiant du chauffeur est enregistre AVANT de changer
    // d'espace. Sur telephone, chaque changement d'etat affiche aussitot
    // l'ecran : sinon l'accueil chauffeur s'ouvrait avec un identifiant vide
    // (solde indisponible, categorie de vehicule absente).
    initializeApp().then(({ route, driverId, vehicleCategory, clientProfileId: clientId }) => {
      if (clientId) setClientProfileId(clientId);
      if (driverId) setDriverProfileId(driverId);
      if (vehicleCategory) setDriverVehicleCategory(vehicleCategory);
      setInitialRoute(route);
      initialRouteRef.current = route;
      setIsLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      console.log("[FTM-DEBUG] Auth - State change", {
        event,
        userId: session?.user?.id,
        timestamp: new Date().toISOString(),
      });

      if (event === "SIGNED_OUT") {
        setInitialRoute("AuthStack");
        initialRouteRef.current = "AuthStack";
      }
      if (event === "SIGNED_IN" && session?.user) {
        if (
          initialRouteRef.current !== "DriverOnboardingStack" &&
          initialRouteRef.current !== "AdminStack"
        ) {
          initializeApp().then(({ route, driverId, vehicleCategory, clientProfileId: clientId }) => {
            if (clientId) setClientProfileId(clientId);
            if (driverId) setDriverProfileId(driverId);
            if (vehicleCategory) setDriverVehicleCategory(vehicleCategory);
            setInitialRoute(route);
            initialRouteRef.current = route;
          });
        }
      }

      if (event === "TOKEN_REFRESHED") {
        console.log("[FTM-DEBUG] Auth - Token refreshed successfully");
      }
    });

    // Lot 3 (A10) : un ecran peut demander le recalcul de l'espace a afficher
    // (ex. dossier chauffeur valide pendant l'attente : bascule vers l'accueil).
    setRouteRefreshHandler(() => {
      initializeApp().then(({ route, driverId, vehicleCategory, clientProfileId: clientId }) => {
        if (clientId) setClientProfileId(clientId);
        if (driverId) setDriverProfileId(driverId);
        if (vehicleCategory) setDriverVehicleCategory(vehicleCategory);
        setInitialRoute(route);
        initialRouteRef.current = route;
      });
    });

    return () => {
      subscription.unsubscribe();
      setRouteRefreshHandler(null);
    };
  }, []);

  // Session 3.4 : equipement du telephone pour les notifications (inactif sur le web)
  useEffect(() => {
    if (
      initialRoute === "AuthStack" ||
      initialRoute === "ProfileSetupScreen" ||
      initialRoute === "AccountSuspendedScreen"
    ) {
      resetDevicePush();
      return;
    }
    setupDevicePush();
  }, [initialRoute]);

  if (isLoading) {
    return (
      <View style={styles.splash}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  const showAuth =
    initialRoute === "AuthStack" || initialRoute === "ProfileSetupScreen";
  const showClient = initialRoute === "ClientHomeStack";
  const showDriver = initialRoute === "DriverHomeStack";
  const showDriverOnboarding = initialRoute === "DriverOnboardingStack";
  const showDriverPending = initialRoute === "DriverPendingStack";
  const showAdmin = initialRoute === "AdminStack";

  // Session 2.21 : compte suspendu -> ecran dedie (auparavant ecran blanc)
  if (initialRoute === "AccountSuspendedScreen") {
    return <AccountSuspendedScreen />;
  }

  return (
    <NavigationContainer ref={navigationRef}>
      {showAuth && (
        <AuthStack.Navigator screenOptions={{ headerShown: false }}>
          <AuthStack.Screen name="PhoneInput" component={PhoneInputScreen} />
          <AuthStack.Screen
            name="OTPVerification"
            component={OTPVerificationScreen}
          />
          <AuthStack.Screen name="ProfileSetup">
            {(props) => (
              <ProfileSetupScreen
                {...props}
                onProfileCreated={(role: string, profileId: string) => {
                  setClientProfileId(profileId);
                  const newRoute = role === "client" ? "ClientHomeStack" :
                    role === "driver" ? "DriverOnboardingStack" : "AdminStack";
                  setInitialRoute(newRoute);
                  initialRouteRef.current = newRoute;
                }}
              />
            )}
          </AuthStack.Screen>
        </AuthStack.Navigator>
      )}
      {showClient && <ClientNavigator key={clientProfileId} clientProfileId={clientProfileId} />}
      {showDriver && <DriverNavigator key={driverProfileId} driverId={driverProfileId} vehicleCategory={driverVehicleCategory} />}
      {showDriverOnboarding && <DriverOnboardingNavigator />}
      {showDriverPending && <DriverPendingNavigator driverId={driverProfileId} />}
      {showAdmin && <AdminNavigator />}
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  splash: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.background,
  },
});
