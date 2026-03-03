import { ConfigErrorScreen } from "@/components/config-error-screen";
import { MeApp } from "@/components/me-app";
import { getMissingEnvVars, hasRequiredEnvVars } from "@/lib/env";
import webPackage from "../../package.json";

export default function MePage() {
  const appVersion = webPackage.version;

  if (!hasRequiredEnvVars()) {
    return <ConfigErrorScreen missingVars={getMissingEnvVars()} version={appVersion} />;
  }

  return <MeApp version={appVersion} />;
}
