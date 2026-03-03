const AUTH_TOKEN_STORAGE_KEY = "myinv.sync.token";

export function getAuthTokenStorageKey() {
  return AUTH_TOKEN_STORAGE_KEY;
}

export function readPersistedAuthToken() {
  if (typeof window === "undefined") {
    return null;
  }

  return window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
}

export function persistAuthToken(token: string | null) {
  if (typeof window === "undefined") {
    return;
  }

  if (token) {
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    return;
  }

  window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
}
