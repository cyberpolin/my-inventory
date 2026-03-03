import { ConfigErrorScreen } from "@/components/config-error-screen";
import { InventoryApp } from "@/components/inventory-app";
import { getMissingEnvVars, hasRequiredEnvVars } from "@/lib/env";
import webPackage from "../package.json";

export default function Page() {
  const appVersion = webPackage.version;

  if (!hasRequiredEnvVars()) {
    return <ConfigErrorScreen missingVars={getMissingEnvVars()} version={appVersion} />;
  }

  return <InventoryApp version={appVersion} />;
}
