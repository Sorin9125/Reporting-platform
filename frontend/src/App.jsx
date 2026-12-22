import { useEffect, useState } from "react";
import { NavLink, Navigate, Outlet, Route, Routes, useNavigate } from "react-router-dom";
import { apiRequest } from "./api.js";
import { useAuth } from "./useAuth.js";
import "./App.css";

function App() {
  const { user, ready } = useAuth();
  if (!ready) return <div className="auth-loading" role="status">Checking your session…</div>;

  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/imports" replace /> : <AuthPage mode="login" />} />
      <Route path="/register" element={user ? <Navigate to="/imports" replace /> : <AuthPage mode="register" />} />
      <Route element={user ? <Workspace /> : <Navigate to="/login" replace />}>
        <Route path="/" element={<Navigate to="/imports" replace />} />
        <Route path="/imports" element={<Page title="Imports" description="Upload and track your data imports." />} />
        <Route path="/reports" element={<Page title="Reports" description="Explore summaries from your processed data." />} />
        <Route path="/users" element={user?.role === "admin" ? <UsersPage /> : <Navigate to="/imports" replace />} />
        <Route path="*" element={<Page title="Page not found" description="The page you’re looking for doesn’t exist." />} />
      </Route>
    </Routes>
  );
}

function Workspace() {
  const { user, logout } = useAuth();
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <NavLink className="brand" to="/imports"><span className="brand-mark">R</span><span>Reporting<span className="brand-light">Platform</span></span></NavLink>
        <p className="nav-caption">WORKSPACE</p>
        <nav aria-label="Main navigation">
          <NavLink className={({ isActive }) => `nav-link${isActive ? " active" : ""}`} to="/imports"><span className="nav-dot" />Imports</NavLink>
          <NavLink className={({ isActive }) => `nav-link${isActive ? " active" : ""}`} to="/reports"><span className="nav-dot" />Reports</NavLink>
          {user.role === "admin" && <NavLink className={({ isActive }) => `nav-link${isActive ? " active" : ""}`} to="/users"><span className="nav-dot" />Users</NavLink>}
        </nav>
        <div className="sidebar-footer"><span className="status-dot" />Signed in as {user.role}</div>
      </aside>
      <main className="main-content">
        <header className="topbar"><span>{user.firstName}</span><button className="text-button" onClick={logout}>Sign out</button></header>
        <Outlet />
      </main>
    </div>
  );
}

function AuthPage({ mode }) {
  const isRegister = mode === "register";
  const { login, register } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ firstName: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (isRegister) await register(form.firstName, form.email, form.password);
      await login(form.email, form.password);
      void navigate("/imports", { replace: true });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card">
        <NavLink className="brand auth-brand" to="/login"><span className="brand-mark">R</span><span>Reporting<span className="brand-light">Platform</span></span></NavLink>
        <div className="eyebrow">YOUR WORKSPACE</div>
        <h1>{isRegister ? "Create your account" : "Welcome back"}</h1>
        <p className="page-description">{isRegister ? "Register to manage your reporting workspace." : "Sign in to continue to your reports."}</p>
        <form className="auth-form" onSubmit={submit}>
          {isRegister && <label>First name<input autoComplete="given-name" required maxLength={255} value={form.firstName} onChange={(event) => setForm({ ...form, firstName: event.target.value })} /></label>}
          <label>Email<input type="email" autoComplete="email" required maxLength={254} value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></label>
          <label>Password<input type="password" autoComplete={isRegister ? "new-password" : "current-password"} required minLength={isRegister ? 8 : undefined} value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} /></label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button type="submit" className="primary-button" disabled={busy}>{busy ? "Please wait…" : isRegister ? "Create account" : "Sign in"}</button>
        </form>
        <p className="auth-switch">{isRegister ? "Already have an account?" : "New to the platform?"} <NavLink to={isRegister ? "/login" : "/register"}>{isRegister ? "Sign in" : "Create an account"}</NavLink></p>
      </section>
    </main>
  );
}

function UsersPage() {
  const [users, setUsers] = useState([]);
  const [error, setError] = useState("");
  useEffect(() => {
    apiRequest("/users")
      .then((result) => setUsers(result.data))
      .catch((requestError) => setError(requestError.message));
  }, []);
  return (
    <section className="page">
      <div className="eyebrow">ADMINISTRATION</div><h1>Users</h1><p className="page-description">Read-only account directory.</p>
      {error ? <p className="form-error" role="alert">{error}</p> : <div className="user-list">{users.map((item) => <div className="user-row" key={item.id}><strong>{item.firstName}</strong><span>{item.email}</span><span className="role-pill">{item.role}</span></div>)}</div>}
    </section>
  );
}

function Page({ title, description }) {
  return <section className="page"><div className="eyebrow">OVERVIEW</div><h1>{title}</h1><p className="page-description">{description}</p><div className="empty-panel"><div className="panel-icon">↗</div><h2>Ready for your data</h2><p>This area is set up for the next project milestone.</p></div></section>;
}

export default App;
