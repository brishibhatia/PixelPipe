import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, BookOpen, ChevronRight, KeyRound, Layers, LayoutDashboard, LogOut, Menu, Plus, ShieldCheck, SlidersHorizontal, Wallet, X } from './icons.jsx';
import { request, subscribe } from './client.js';
import { Modal, prices, Toasts } from './elements.jsx';
import { Admin, Docs, Keys, Overview, Usage } from './screens.jsx';
import { Studio } from './studio.jsx';
import './style.css';

const sections = [
  ['overview', 'Overview', LayoutDashboard], ['keys', 'API keys', KeyRound],
  ['studio', 'Image processing', SlidersHorizontal], ['usage', 'Usage & billing', Wallet],
  ['docs', 'API documentation', BookOpen], ['admin', 'Administration', ShieldCheck],
];
const emptyHistory = { requests: [], transactions: [] };
const exampleDays = Array.from({ length: 30 }, (_, i) => ({
  date: new Date(Date.now() - (29 - i) * 86400000).toISOString().slice(0, 10),
  requests: i > 22 ? [16, 24, 20, 38, 31, 47, 42][i - 23] : 12 + (i * 19 % 27),
}));
const exampleUsage = { totalRequests: 786, completed: 742, failedRequests: 8, consumed: 1240, balance: 760, available: 760, days: exampleDays };
const exampleJobs = [
  ['1', 'alpine-lake.webp', 'resize', 'COMPLETED', 2],
  ['2', 'studio-portrait.jpg', 'convert', 'COMPLETED', 2],
  ['3', 'collection-cover.png', 'compress', 'PROCESSING', 1],
].map(([id, name, operation, status, cost], index) => ({ id, name, operation, status, cost, createdAt: Date.now() - (index + 1) * 1800000 }));

function currentPage() {
  const url = location.hash.slice(1);
  return sections.find(([id]) => id === url)?.[0] || 'overview';
}
function mergeJobs(previous, incoming) {
  const result = new Map(previous.map(job => [job.id, job]));
  for (const job of incoming) {
    if (job.revision >= (result.get(job.id)?.revision ?? 0)) result.set(job.id, job);
  }
  return [...result.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 120);
}

function Auth({ mode, setMode, close, accept, demoEnabled }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const isRegister = mode === 'register';
  async function submit(event, demo = false) {
    event.preventDefault();
    const body = demo ? undefined : Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true); setError('');
    try {
      const data = await request(`/api/auth/${demo ? 'demo' : mode}`, { method: 'POST', body });
      accept(data);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  return <Modal title={isRegister ? 'Create your workspace' : 'Sign in to Pixelpipe'} onClose={() => { if (!busy) close(); }}>
    <p>{isRegister ? 'Start with demo credits and generate your first API key.' : 'Access your API keys, image jobs, and credit balance.'}</p>
    <form className="form" onSubmit={submit}>
      {isRegister && <label>Name<input name="name" autoComplete="name" required maxLength="80" placeholder="Your name" /></label>}
      <label>Email<input name="email" type="email" autoComplete="email" required placeholder="you@example.com" /></label>
      <label>Password<input name="password" type="password" autoComplete={isRegister ? 'new-password' : 'current-password'} minLength="8" maxLength="128" required placeholder="At least 8 characters" /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="button primary full" disabled={busy}>{busy ? 'Please wait…' : isRegister ? 'Create account' : 'Sign in'}</button>
      {demoEnabled && <button type="button" className="button secondary full" disabled={busy} onClick={event => submit(event, true)}>Start demo workspace</button>}
    </form>
    <p className="auth-switch">{isRegister ? 'Already have an account?' : 'New to Pixelpipe?'} <button className="button text-button" disabled={busy} onClick={() => { setError(''); setMode(isRegister ? 'login' : 'register'); }}>{isRegister ? 'Sign in' : 'Create an account'}</button></p>
  </Modal>;
}

function App() {
  const [page, setPage] = useState(currentPage);
  const [sidebar, setSidebar] = useState(false);
  const [auth, setAuth] = useState(null);
  const [token, setToken] = useState(() => sessionStorage.getItem('pixelpipe-session'));
  const [user, setUser] = useState(null);
  const [usage, setUsage] = useState(null);
  const [history, setHistory] = useState(emptyHistory);
  const [keys, setKeys] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [config, setConfig] = useState({ demoEnabled: true, rateLimit: 100, costs: prices });
  const [online, setOnline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [syncError, setSyncError] = useState('');
  const account = useRef(null);
  account.current = token;
  const refreshVersion = useRef(0);
  const afterAuth = useRef(null);
  const latestJobs = useRef(new Map());

  function navigate(next) {
    location.hash = next;
    setPage(next);
    setSidebar(false);
    window.scrollTo(0, 0);
  }
  useEffect(() => {
    const change = () => { setPage(currentPage()); setSidebar(false); };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);

  const dismiss = useCallback(id => setToasts(items => items.filter(item => item.id !== id)), []);
  const toast = useCallback((message, type = 'success') => {
    const id = crypto.randomUUID();
    setToasts(items => [...items.slice(-3), { id, message, type }]);
    setTimeout(() => dismiss(id), 4600);
  }, [dismiss]);

  const reset = useCallback(() => {
    account.current = null;
    sessionStorage.removeItem('pixelpipe-session');
    latestJobs.current.clear();
    setToken(null); setUser(null); setUsage(null); setJobs([]); setKeys([]); setHistory(emptyHistory); setOnline(false); setSyncError('');
  }, []);

  const refresh = useCallback(async () => {
    if (!token) return;
    const version = ++refreshVersion.current;
    try {
      const [me, usage, history, keys, jobs] = await Promise.all(
        ['/api/auth/me', '/api/usage', '/api/usage/history', '/api/keys', '/api/jobs'].map(path => request(path, { token })),
      );
      if (account.current !== token || version !== refreshVersion.current) return;
      setUser(me.user); setUsage(usage); setHistory(history); setKeys(keys.keys);
      setConfig(value => ({ ...value, rateLimit: keys.limit }));
      for (const job of jobs.jobs) {
        if (job.revision >= (latestJobs.current.get(job.id)?.revision ?? 0)) latestJobs.current.set(job.id, job);
      }
      setJobs(previous => mergeJobs(previous, jobs.jobs));
      setSyncError('');
    } catch (error) {
      if (account.current !== token || version !== refreshVersion.current) return;
      if (error.status === 401) reset();
      else setSyncError(error.message);
    }
  }, [token, reset]);

  const acceptJob = useCallback((job, sessionToken) => {
    if (account.current !== sessionToken) return;
    const prior = latestJobs.current.get(job.id);
    if (prior && prior.revision >= job.revision) return;
    latestJobs.current.set(job.id, job);
    setJobs(previous => mergeJobs(previous, [job]));
    if (job.status === 'COMPLETED') toast('Transformation completed. Your image is ready.');
    if (job.status === 'FAILED') toast(job.error || 'Transformation failed.', 'error');
  }, [toast]);

  useEffect(() => { request('/api/config').then(setConfig).catch(() => {}); }, []);
  useEffect(() => {
    if (!token) return;
    refresh();
    const close = subscribe(token, {
      status(connected) { setOnline(connected); if (connected) refresh(); },
      update(job) {
        if (account.current !== token) return;
        acceptJob(job, token);
        if (job.status !== 'PROCESSING') refresh();
      },
    });
    const fallback = setInterval(refresh, 6000);
    return () => { clearInterval(fallback); close(); };
  }, [token, refresh, acceptJob]);

  function accept(data) {
    latestJobs.current.clear();
    account.current = data.token;
    sessionStorage.setItem('pixelpipe-session', data.token);
    setToken(data.token); setUser(data.user); setAuth(null); setSyncError('');
    if (afterAuth.current) { navigate(afterAuth.current); afterAuth.current = null; }
    toast(data.user.demo ? 'Demo workspace is ready.' : 'Welcome to your workspace.');
  }
  async function startDemo() {
    if (busy) return;
    setBusy(true);
    try { accept(await request('/api/auth/demo', { method: 'POST' })); }
    catch (error) { toast(error.message, 'error'); }
    finally { setBusy(false); }
  }
  async function logout() {
    try {
      await request('/api/auth/logout', { token, method: 'POST' });
    } catch (error) {
      if (error.status !== 401) { toast(error.message, 'error'); return; }
    }
    reset(); navigate('overview');
  }
  function requireAccess(destination) {
    if (token) return true;
    afterAuth.current = destination;
    setAuth('register');
    return false;
  }

  const allowedAdmin = user?.role === 'admin';
  const selected = page === 'admin' && !allowedAdmin ? 'overview' : page;
  const headerLabel = sections.find(([id]) => id === selected)?.[1];
  const displayUsage = token ? usage : exampleUsage;
  const initials = user?.name?.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase() || 'PP';
  const navigation = ([id, label, Icon]) => <a key={id} href={`#${id}`} className={selected === id ? 'active' : ''}
    aria-current={selected === id ? 'page' : undefined} onClick={event => { event.preventDefault(); navigate(id); }}><Icon size={19} /><span>{label}</span></a>;
  return <div className="app">
    {sidebar && <button className="mobile-overlay" aria-label="Close navigation" onClick={() => setSidebar(false)} />}
    <aside className={`sidebar ${sidebar ? 'open' : ''}`}>
      <a className="brand" href="#overview" onClick={event => { event.preventDefault(); navigate('overview'); }}><span className="brand-mark"><Layers size={25} /></span><span>Pixelpipe<small>Developer console</small></span></a>
      <button className="icon-button nav-close" aria-label="Close navigation" onClick={() => setSidebar(false)}><X size={20} /></button>
      <nav aria-label="Workspace"><p>WORKSPACE</p>{sections.slice(0, 4).map(navigation)}</nav>
      <nav aria-label="Resources"><p>RESOURCES</p>{sections.slice(4, allowedAdmin ? 6 : 5).map(navigation)}</nav>
      <div className="sidebar-footer">
        <div className="workspace-note"><span className="note-icon"><Activity size={17} /></span><div><strong>{user?.demo ? 'Demo workspace' : 'Developer workspace'}</strong><span>{token ? 'Image processing API' : 'Example data'}</span></div></div>
        {token && <button className="button text-button signout" onClick={logout}><LogOut size={17} /> Sign out</button>}
      </div>
    </aside>
    <div className="shell">
      <header className="topbar">
        <div className="breadcrumb"><button className="icon-button menu-toggle" aria-label="Open navigation" aria-expanded={sidebar} onClick={() => setSidebar(true)}><Menu size={22} /></button>
          <span>Workspace</span><ChevronRight size={13} /><strong>{headerLabel}</strong></div>
        <div className="toolbar">
          {token ? <><button className="button text-button top-doc" onClick={() => navigate('docs')}><BookOpen size={16} /> API docs</button><span className="divider" /><span className="avatar" title={user?.name}>{initials}</span></> :
            <><button className="button text-button" onClick={() => setAuth('login')}>Sign in</button>
              {config.demoEnabled ? <button className="button secondary demo-button" disabled={busy} onClick={startDemo}>{busy ? 'Opening…' : 'Try demo'}</button>
                : <button className="button secondary" onClick={() => setAuth('register')}><Plus size={15} /> Create account</button>}</>}
        </div>
      </header>
      <main key={selected} className="content">
        {syncError && <div className="sync-error" role="alert">{syncError}<button className="button text-button" onClick={refresh}>Retry</button></div>}
        {selected === 'overview' && <Overview usage={displayUsage} jobs={token ? jobs : exampleJobs} requests={history.requests} loading={Boolean(token && !usage)}
          navigate={navigate} start={() => { if (requireAccess('studio')) navigate('studio'); }} demo={!token} />}
        {selected === 'keys' && <Keys token={token} keys={keys} limit={config.rateLimit} refresh={refresh} toast={toast} requireAccess={() => requireAccess('keys')} />}
        {selected === 'studio' && <Studio key={token || 'guest'} token={token} keys={keys} jobs={jobs} online={online} costs={config.costs} toast={toast}
          requireAccess={() => requireAccess('studio')} acceptJob={job => acceptJob(job, token)} refresh={refresh} />}
        {selected === 'usage' && <Usage usage={displayUsage} history={history} />}
        {selected === 'docs' && <Docs navigate={navigate} costMap={config.costs} />}
        {selected === 'admin' && <Admin token={token} />}
      </main>
    </div>
    {auth && <Auth mode={auth} setMode={setAuth} close={() => { afterAuth.current = null; setAuth(null); }} accept={accept} demoEnabled={config.demoEnabled} />}
    <Toasts items={toasts} dismiss={dismiss} />
  </div>;
}

createRoot(document.getElementById('root')).render(<App />);
