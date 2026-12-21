import { NavLink, Navigate, Route, Routes } from 'react-router-dom'
import './App.css'

function App() {
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <NavLink className="brand" to="/imports"><span className="brand-mark">R</span><span>Reporting<span className="brand-light">Platform</span></span></NavLink>
        <p className="nav-caption">WORKSPACE</p>
        <nav aria-label="Main navigation">
          <NavLink className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`} to="/imports"><span className="nav-dot" />Imports</NavLink>
          <NavLink className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`} to="/reports"><span className="nav-dot" />Reports</NavLink>
        </nav>
        <div className="sidebar-footer"><span className="status-dot" />Workspace ready</div>
      </aside>
      <main className="main-content">
        <header className="topbar"><span>Reporting workspace</span><span className="avatar">SP</span></header>
        <Routes>
          <Route path="/" element={<Navigate to="/imports" replace />} />
          <Route path="/imports" element={<Page title="Imports" description="Upload and track your data imports." />} />
          <Route path="/reports" element={<Page title="Reports" description="Explore summaries from your processed data." />} />
          <Route path="*" element={<Page title="Page not found" description="The page you’re looking for doesn’t exist." />} />
        </Routes>
      </main>
    </div>
  )
}

function Page({ title, description }) {
  return <section className="page"><div className="eyebrow">OVERVIEW</div><h1>{title}</h1><p className="page-description">{description}</p><div className="empty-panel"><div className="panel-icon">↗</div><h2>Ready for your data</h2><p>This area is set up for the next project milestone.</p></div></section>
}

export default App
