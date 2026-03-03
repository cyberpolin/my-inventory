const requiredEnvVars = [
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
] as const;

export function getMissingEnvVars() {
  return requiredEnvVars.filter((key) => !process.env[key]);
}

export function hasRequiredEnvVars() {
  return getMissingEnvVars().length === 0;
}
