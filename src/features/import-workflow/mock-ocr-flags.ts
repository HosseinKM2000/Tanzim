export function isMockOcrVisible() {
  return !import.meta.env.PROD && import.meta.env.VITE_MOCK_OCR_IMPORT_ENABLED !== "false";
}

export function isMockOcrCommitEnabled() {
  return !import.meta.env.PROD
    && import.meta.env.VITE_RUNTIME_ENVIRONMENT === "qa"
    && import.meta.env.VITE_MOCK_OCR_COMMIT_ENABLED === "true";
}
