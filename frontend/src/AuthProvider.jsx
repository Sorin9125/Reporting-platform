import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api.js";
import { AuthContext } from "./authContext.js";

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(() => !sessionStorage.getItem("reporting-token"));

  useEffect(() => {
    const expire = () => setUser(null);
    window.addEventListener("reporting-auth-expired", expire);
    const token = sessionStorage.getItem("reporting-token");
    if (token) {
      apiRequest("/auth/me")
        .then(setUser)
        .catch(() => setUser(null))
        .finally(() => setReady(true));
    }
    return () => window.removeEventListener("reporting-auth-expired", expire);
  }, []);

  const login = useCallback(async (email, password) => {
    const result = await apiRequest("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    sessionStorage.setItem("reporting-token", result.token);
    setUser(result.user);
  }, []);

  const register = useCallback((firstName, email, password) => apiRequest("/auth/register", {
    method: "POST",
    body: JSON.stringify({ firstName, email, password }),
  }), []);

  const logout = useCallback(() => {
    sessionStorage.removeItem("reporting-token");
    setUser(null);
  }, []);

  const value = useMemo(() => ({ user, ready, login, register, logout }), [user, ready, login, register, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
