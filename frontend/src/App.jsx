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
        <Route path="/reports" element={<ReportsPage />} />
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

function ReportsPage() {
  const { user } = useAuth();
  const [filters, setFilters] = useState({ groupBy: "category", dateFrom: "", dateTo: "", category: "", currency: "", importJobId: "", userId: "" });
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const params = () => Object.fromEntries(Object.entries(filters).filter(([key, value]) => key !== "groupBy" && value && !(filters.groupBy === "status" && ["category", "currency"].includes(key))));

  async function load(event) {
    event?.preventDefault(); setBusy(true); setError("");
    try {
      const query = new URLSearchParams({ ...params(), groupBy: filters.groupBy });
      setReport(await apiRequest(`/reports/aggregates?${query}`));
    } catch (requestError) { setError(requestError.message); }
    finally { setBusy(false); }
  }

  async function download(format) {
    setError("");
    try {
      const query = new URLSearchParams({ ...params(), format });
      const blob = await apiDownload(`/reports/export?${query}`);
      const url = URL.createObjectURL(blob); const link = document.createElement("a");
      link.href = url; link.download = `report.${format}`; link.click(); URL.revokeObjectURL(url);
    } catch (requestError) { setError(requestError.message); }
  }

  return <section className="page"><div className="eyebrow">ANALYTICS</div><h1>Reports</h1><p className="page-description">Summaries and filtered exports from your completed imports.</p>
    <form className="report-filters" onSubmit={load}>
      <label>Group by<select value={filters.groupBy} onChange={(event) => setFilters({ ...filters, groupBy: event.target.value })}><option value="category">Category</option><option value="currency">Currency</option><option value="day">Day</option><option value="month">Month</option><option value="status">Import status</option></select></label>
      <label>From<input type="date" value={filters.dateFrom} onChange={(event) => setFilters({ ...filters, dateFrom: event.target.value })} /></label>
      <label>Through<input type="date" value={filters.dateTo} onChange={(event) => setFilters({ ...filters, dateTo: event.target.value })} /></label>
      <label>Import ID<input inputMode="numeric" pattern="[1-9][0-9]*" value={filters.importJobId} onChange={(event) => setFilters({ ...filters, importJobId: event.target.value })} /></label>
      <label>Category<input maxLength="255" disabled={filters.groupBy === "status"} value={filters.category} onChange={(event) => setFilters({ ...filters, category: event.target.value })} /></label>
      <label>Currency<input maxLength="255" disabled={filters.groupBy === "status"} value={filters.currency} onChange={(event) => setFilters({ ...filters, currency: event.target.value })} /></label>
      {user.role === "admin" && <label>User ID<input inputMode="numeric" pattern="[1-9][0-9]*" value={filters.userId} onChange={(event) => setFilters({ ...filters, userId: event.target.value })} /></label>}
      <button className="primary-button" disabled={busy}>{busy ? "Loading…" : "Apply filters"}</button>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="report-actions"><button className="text-button" onClick={() => download("csv")}>Download CSV</button><button className="text-button" onClick={() => download("json")}>Download JSON</button></div>
    {report ? <div className="report-table-wrap"><table className="report-table"><thead><tr><th>{report.groupBy}</th><th>Count</th>{report.groupBy !== "status" && <><th>Total EUR</th><th>Average EUR</th></>}</tr></thead><tbody>{report.data.map((row) => <tr key={row.key}><td>{row.key || "(empty)"}</td><td>{row.count}</td>{report.groupBy !== "status" && <><td>{Number(row.sumAmountEur).toFixed(2)}</td><td>{Number(row.avgAmountEur).toFixed(2)}</td></>}</tr>)}</tbody></table>{report.data.length === 0 && <p className="report-empty">No matching records.</p>}</div> : <div className="empty-panel"><div className="panel-icon">↗</div><h2>Run a report</h2><p>Choose grouping and filters to view the summary.</p></div>}
  </section>;
}

async function apiDownload(path) {
  const headers = new Headers(); const token = sessionStorage.getItem("reporting-token");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${import.meta.env.VITE_API_BASE_URL || "http://localhost:3000/api"}${path}`, { headers });
  if (response.status === 401 && token) { sessionStorage.removeItem("reporting-token"); window.dispatchEvent(new Event("reporting-auth-expired")); }
  if (!response.ok) { const body = await response.json().catch(() => null); throw new Error(body?.error?.message || "The export could not be completed."); }
  return response.blob();
}

function Page({ title, description }) {
  return <section className="page"><div className="eyebrow">OVERVIEW</div><h1>{title}</h1><p className="page-description">{description}</p><div className="empty-panel"><div className="panel-icon">↗</div><h2>Ready for your data</h2><p>This area is set up for the next project milestone.</p></div></section>;
}

export default App;
