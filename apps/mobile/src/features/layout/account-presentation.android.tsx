import { useNavigation } from "@react-navigation/native";

import { AccountView } from "../cloud/AccountView";
import { hasCloudPublicConfig } from "../cloud/publicConfig";

export function AccountSheetHost() {
  return null;
}

export function AccountRouteScreen() {
  const navigation = useNavigation();
  return hasCloudPublicConfig() ? <AccountView onClose={() => navigation.goBack()} /> : null;
}
